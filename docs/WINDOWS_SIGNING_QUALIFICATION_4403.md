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
