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
