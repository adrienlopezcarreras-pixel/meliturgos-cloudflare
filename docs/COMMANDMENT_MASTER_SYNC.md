# Commandement maître — synchronisation

Registre commun initialisé le 1er décembre 2026. Chaque chantier actualise sa section après lecture du HEAD et du SHA du fichier. Ne pas écraser une modification concurrente; relire et réconcilier en cas de conflit. Les réservations doivent être explicites et temporaires. Aucun créneau Windows réservé actuellement par le chantier 2.

## Responsabilités

- 1 MEL : autonomie, heartbeat, transport, registre durable, reprise et réparation.
- 2 Companion normal : moteur Windows/PowerShell, MCP, opt-in, UI, packaging, qualification et tests réels.
- 3 Broker/LAB/VIA : grants persistants, révocation, identités, audit, enforcement et intégration.
- 4 Coordination : réconciliation, qualification transversale et recette finale.

## Chantier 2 — état vérifié

- Base observée : a8a0db975470a77be5c44e69930ba80218557800.
- PR #3369 : 18da138940738b4eb71909d23a8d654e8c96a0a1. Campagne observée : 13 succès, 19 non terminés, aucun échec retourné à cet instant. Release Windows run 46621970903 en cours.
- PR #3352 : 8d08536dd57c7c5ad942bfa6fcef2bec7c2c9a22, ouverte, qualification restante.
- PR #3360 et #3363 : composants moteur et opt-in; #3368 : Broker, responsabilité 3. Ne pas fusionner séparément sans réconciliation.
- Corrections déjà commitées : tests/companion-powershell-engine-contract.test.mjs (1bba2ef), tests/companion-exec-pipe-drain.test.mjs (18da138). Validation CI en attente.
- Restant : marqueur PowerShell UI, refus 403 (coordination 3), exceptions UI, tests runtime 54/54, révocation/expiration/persistance (3), confinement et annulation, heartbeat/reconnexion (1), MCP 0.4.0, packaging/installation/mise à jour/désinstallation, qualification #3352, tests PC réel et preuve de livraison.
- Blocages : aucun test PC réel effectué dans cette intervention; aucun droit local modifié. Pas de publication avant qualification.
- Prochaine action : lire les résultats exact-HEAD du workflow release et UI; corriger uniquement les défauts restant reproductibles.

## Chantiers 1 et 3

À compléter par leurs responsables à partir des preuves GitHub; état non certifié ici.

## Règles communes

Contrat unique de permissions, commandes/résultats, supervision et reprise; budget supplémentaire 0 EUR; préserver OAuth et secrets; aucune fusion ou publication non qualifiée. Les observations ne constituent pas une preuve d'exécution.

## Chantier 4 — coordination et réconciliation

- C4-001 (P0) : registre commun, mises à jour concurrentes protégées.
- C4-002 (P0) : réconciliation des PR #3352, #3369, #3360, #3363, #3368 ; préserver les commits uniques.
- C4-003 (P0) : package MEL-FOUNDER-06, quatre fichiers sur cinq identiques sur HEAD 18da138940738b4eb71909d23a8d654e8c96a0a1 ; préserver le test Broker exact-device. Preuve CI 46621969773, job 142553779359, commentaire #3369 id 7307672085. Reconstruction non validée.
- C4-004 (P0) : qualification interop et Windows physique sur package exact-HEAD, créneau exclusif préalable. Aucun test physique du candidat certifié.
- Budget supplémentaire : 0 EUR. Aucun changement de permission locale, aucune publication.
- C4-003 : correction d38b6b727d36e745d5214054691f0ba5ace20dac ; 5/5 snapshots identiques, anciennes lignes conservées, CI en qualification (17 succès, 15 en cours, 0 échec à la lecture).
- C4-003 : HEAD 60e96c794f5514056e6957b6b7088a4bb9141809, correctifs fixtures Taskmarket/Android/MINI flash/BLE, package 5/5 identique. Qualification CI non certifiée ; aucune permission réelle modifiée.
- C4-004 : moteur installé 1.5.31, MCP 0.3.0, transport HTTP de secours actif (transport_failure). Diagnostic à coordonner avec chantier 1 ; candidat non testé physiquement.
