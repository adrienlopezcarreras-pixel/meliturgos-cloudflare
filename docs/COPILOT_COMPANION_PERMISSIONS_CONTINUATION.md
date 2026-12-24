## État : IN_PROGRESS — ne pas fusionner

Suite de #4408 fusionnée accidentellement au commit d97e2ba0bd3e4479cb9a8b73c1e06b2adf9c1a61. Conserver le filtrage existant, vérifier la fermeture par défaut et reprendre les chantiers non cochés. Aucun revert automatique, aucune release. Les preuves ci-dessous sont historiques et doivent être renouvelées sur le candidat final.

Le transport possède un filtrage interne par nom pour la découverte et les appels directs, mais ce filtre n’est pas encore relié aux autorisations Copilot. Aucun nouveau droit n’est activé.

## Checklist unique

- [x] Filtrage interne des outils MCP : découverte et appels directs, refus d’observation indirecte non autorisée ; tests ciblés.
- [ ] Autorisations serveur distinctes pour `mel_companion_powershell_exec`, `mel_companion_powershell_wait`, `mel_observe` et `mel_act`.
- [ ] Raccordement réel de l’identité Copilot aux contrôles Broker existants, sans affaiblir les contrôles OAuth.
- [ ] Autorisations persistantes, bornées et révocables par outil, appareil et SHA, avec preuve de qualification et approbation propriétaire.
- [ ] Commandes ordinaires autonomes dans le périmètre autorisé, sans confirmation systématique ; maintenir consentement local, STOP et contrôles de sécurité.
- [ ] Expiration et renouvellement sécurisé des identifiants Copilot.
- [ ] Non-régression complète OAuth ChatGPT.
- [ ] Qualification physique non destructive séparée des quatre outils, avant opérations sensibles.
- [ ] Détection locale des certificats autorisés sans export de clé privée.
- [ ] Signature contrôlée avec approbation locale, coordination #4403 ; vérifications Authenticode et SHA-256.
- [ ] Tests de sécurité, isolation, révocation, anti-rejeu et non-régression sur tous les nouveaux chemins.
- [ ] JSON MCP définitif et procédure d’installation et de qualification physique.
- [ ] CI et revue indépendantes sur le SHA exact ; gates de release et directive `docs/WORKERS_AI_DEPRECATION_20261106.md`.
- [ ] PR prête pour revue finale ; fusion et déploiement soumis à autorisation explicite du propriétaire.

## Preuves et limites

SHA `29f8481ff2a9d0d8d7d5aba5e973ffb8774ba967` : 59 tests ciblés réussis (transport MCP, isolation Copilot et intégration OAuth). La CI distante `contracts` a réussi sur ce SHA ; les jobs `evidence-r2`, `evidence-binder`, `evidence-roadmap`, `exact-bridge-windows` et `oauth` ont été ignorés, sans preuve correspondante. Les vérifications automatisées coordonnées et le secret scanning ne sont pas disponibles dans cette session. Aucun test physique, signature, reconstruction Companion, déploiement ou modification de secrets. XP MEL : NON.


## Vérification complémentaire du SHA `29f8481ff2a9d0d8d7d5aba5e973ffb8774ba967`

Le routeur `scripts/ci/linux-contracts-plan.mjs`, rejoué sur le diff exact avec la base `caa24092e3cf658459d4f169e4b211532889849b`, sélectionne uniquement `companion-device-contracts-ci`. Il renvoie `oauth:false`, aucune campagne de preuve et `bridge_windows:false`. Ainsi les trois jobs `evidence-*` ne concernent pas les chemins modifiés ; `exact-bridge-windows` porte sur le Dev Bridge exact, non modifié ; et `oauth` n’est pas sélectionné par les chemins de ce diff. Ces exclusions ne prouvent pas les fonctionnalités Windows de cette PR.

En complément : 136 tests Broker/Companion/MCP, 139 tests des contrats OAuth et 2 tests workerd réussis localement sous Node 26. Ce ne sont ni le job OAuth complet Node 24, ni la CI Windows ou une preuve physique. Les nouveaux droits Copilot restent non implémentés et désactivés.

## Appels physiques préparés — ne pas exécuter avant implémentation, release et approbations

Remplacer `PC_EXACT` par l’identifiant approuvé et `CLE_UNIQUE_STABLE` par une clé unique pour cette tentative, conservée pour la recherche de son reçu. Chaque objet est l’argument de l’outil MCP nommé ; ce ne sont pas des commandes à envoyer directement à PowerShell.

- `mel_observe` : `{"computer_id":"PC_EXACT","include_screenshot":false}`
- `mel_companion_powershell_exec` : `{"computer_id":"PC_EXACT","idempotency_key":"CLE_UNIQUE_STABLE","command":"Write-Output '\''MEL_COPILOT_PROBE'\''","require_success_exit":true}`
- `mel_companion_powershell_wait` : `{"computer_id":"PC_EXACT","request_key":"CLE_UNIQUE_STABLE"}`
- Après observation fraîche d’une fenêtre de test sans contenu sensible, `mel_act` : `{"computer_id":"PC_EXACT","idempotency_key":"CLE_ACTION_UNIQUE","action":"windows.window.activate","expected_process":"PROCESSUS_OBSERVE","payload":{"window_handle":"HANDLE_OBSERVE"},"wait_ms":8000}`. Vérifier ensuite séparément le reçu et l’observation ; ne pas répéter une action incertaine.

Sur le PC, depuis une copie vérifiée du dépôt et après avoir renseigné le chemin de l’exécutable installé : `powershell.exe -NoProfile -File .\scripts\inspect-windows-release-signing.ps1 -InstalledExe "C:\CHEMIN\MEL-Companion.exe"`. Cette inspection ne signe rien, ne démontre pas la non-exportabilité et ne confère aucune approbation.


Priorité : Broker et autorisations persistantes, puis outils, renouvellement, signature coordonnée avec #4403 et qualification physique avec ChatGPT. Ne pas élargir les droits avant preuve et approbation. Préserver OAuth et STOP.
