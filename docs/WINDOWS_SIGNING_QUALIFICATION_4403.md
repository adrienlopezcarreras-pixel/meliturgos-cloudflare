# Qualification de la chaîne de signature Windows (#4403)

Statut : **implémenté et testé (Node)** ; **non qualifié physiquement** pour l'approbation locale par opération et l'isolation du compte ; **non déployé**.

Signataire unique : `scripts/sign-windows-release.ps1` (Authenticode PowerShell, SignTool non requis). Aucun second signeur.

- `scripts/windows-signing-qualify.ps1` : lecture seule du certificat existant (aucune signature, export, création ni modification). Produit un reçu `mel.windows-signing-qualification.v1` lié au SHA source.
- `scripts/ci/windows-signing-receipt.mjs` : valide le reçu et classe l'artefact. Un certificat autosigné n'est jamais « distribuable comme signé » (`SIGNED_LOCAL_TRUST_ONLY` au mieux).
- `tests/windows-signing-receipt.test.mjs` : tests.

## Faits qualifiés physiquement (par ChatGPT/Companion)

`CN=VIA Local Code Signing`, autosigné, expire 09/12/2027, RSA CNG, Microsoft Software Key Storage Provider, ExportPolicy None, chaîne locale valide sans contrôle de révocation, PowerShell 5.1 FullLanguage sous Adrien, non élevé. SignTool absent.

## Non qualifié

- Approbation locale effective par opération (à coordonner avec #4409).
- Isolation : le même compte détient le certificat ; la clé non exportable empêche le vol, pas l'usage. Un PowerShell général sous ce compte pourrait signer. Exigence #4409 : identité Windows dédiée sans accès à la clé de signature.

## Commande de qualification physique (lecture seule)

Prérequis : SHA du commit #4403 à qualifier, dépôt extrait à ce SHA, empreinte (`Get-ChildItem Cert:\CurrentUser\My | ? Subject -eq 'CN=VIA Local Code Signing'`).

```powershell
git rev-parse HEAD   # doit être le SHA exact
.\scripts\windows-signing-qualify.ps1 -ExpectedSignerThumbprint '<EMPREINTE_MAJUSCULES>' -SourceSha '<SHA40>' -OutFile "$env:TEMP\mel-signing-receipt.json"
```

Résultat attendu : `export_policy = None`, `provider = Microsoft Software Key Storage Provider`, `chain_valid_local = true`, `elevated = false`, `code_signing_eku = true`, `local_operation_approval/account_isolation = NOT_QUALIFIED`.
Risques : aucun (lecture seule, la clé n'est pas utilisée). Preuves : reçu JSON, SHA, sortie complète. Succès : reçu accepté par `validateSigningReceipt`.

## Preuve physique intégrée (signature réelle)

Via ChatGPT/Companion, reçu `676c3207-06b2-4b12-aca4-790ec05b5745` (déclaré par l'appareil, non attesté indépendamment) : un script PowerShell temporaire signé avec `CN=VIA Local Code Signing`, `Set-AuthenticodeSignature` SHA256, relecture `Get-AuthenticodeSignature` : Valid / Valid, signataire conforme, sans horodatage, fichier supprimé. SHA-256 avant `7CCF00D6…E049AF`, après `81100AC5…46C675`.
Cela ne qualifie ni un EXE, ni la chaîne release exacte, ni l'approbation locale, ni l'isolation. Le compte Companion actuel peut signer : PowerShell Copilot général reste fermé (#4409) jusqu'à isolation qualifiée.

## Approbation par opération

`scripts/ci/windows-signing-approval.mjs` : approbation HMAC liée au SHA-256 de l'artefact, à l'empreinte du signataire et au SHA source, durée ≤ 10 min, usage unique (nonce). La clé HMAC doit résider hors du compte de signature (canal d'approbation propriétaire, à fournir avec #4409). Tant que ce canal n'est pas qualifié physiquement, `local_operation_approval` reste `NOT_QUALIFIED`.

## Prochaine qualification via ChatGPT

Exécuter `windows-signing-qualify.ps1` (commande ci-dessus) au SHA exact du commit de la branche ; joindre le reçu JSON à la PR. Vérifier ensuite qu'un compte Windows dédié sans accès à la clé ne peut pas signer (`Get-AuthenticodeSignature` non concerné ; tester `Set-AuthenticodeSignature` sur un fichier temporaire sous ce compte : échec attendu).

## Registre persistant des approbations (`windows-signing-ledger.mjs`)

Implémenté et testé (Node uniquement) : consommation atomique par fichier créé en exclusivité (`wx`), persistante après redémarrage, révocation (`revokeApproval`), rejet de l'expiration, du rejeu et de toute discordance artefact/signataire/SHA source ; une validation en échec ne consomme pas le nonce ; une consommation interrompue (fichier vide) reste consommée (échec fermé) ; `verifyLedger` rapporte les enregistrements interrompus ou corrompus sans les libérer. Tests entre processus (redémarrage et course de 8 processus : un seul gagnant). Le dossier du registre et la clé HMAC doivent être inaccessibles au compte de signature (à qualifier avec #4409).

## Raccordement au signataire : BLOQUÉ (non réalisé)

**Contrat cible** : `scripts/sign-windows-release.ps1` en mode `-UseCurrentUserCertificate` doit exiger, sans exception implicite (ni variable d'environnement, ni mode laboratoire), une approbation à usage unique consommée par `node scripts/ci/windows-signing-gate.mjs` (appelant `consumeApprovalPersistent`) **avant** toute utilisation de la clé, liée à `ExpectedStageProofSha256`, `ExpectedSignerThumbprint` et au SHA source. Paramètres prévus : `-OperationApprovalFile`, `-OperationApprovalKeyFile`, `-OperationApprovalLedgerDir`, `-OperationSourceSha`. Absence ou refus → `WINDOWS_SIGN_OPERATION_APPROVAL_REQUIRED` / `_REFUSED`, avant `Set-AuthenticodeSignature`.

**Pourquoi bloqué** : le runtime de l'agent a refusé toute modification de `sign-windows-release.ps1` (contrôle de signature). Il faut l'autorisation explicite du propriétaire de modifier ce signataire unique.

**Inventaire des appelants à adapter (mode clé locale)**
- `tests/windows/local-store-signing.ps1` : 10 appels ; les 3 appels qui doivent réussir (paquet fixture, moteur seul, moteur préservé de la chaîne) devront fournir une approbation fixture jetable ; les autres échouent avant l'usage de la clé. Les scripts copiés dans la chaîne (`build`/`verify`) ne signent pas.
- `.github/workflows/windows-release-build.yml` (≈l.861–871) : cas de rejet via `$params` (aucune signature attendue), à vérifier après le changement ; les appels des l.941 et 950 utilisent le mode PFX, hors périmètre.
- `.github/workflows/max3-qualification-signing.yml` : compare seulement les scripts au SHA, n'appelle pas le signataire.
- `tests/windows/test_via_initial_signing_contract.py` : contrat textuel du signataire, à mettre à jour avec le nouveau paramétrage.

**Qualification restante** : signature d'un EXE de test avec approbation réelle (via ChatGPT/Companion, après autorisation), isolation du compte (#4409), chaîne release complète. Rien de cela n'est fait.
