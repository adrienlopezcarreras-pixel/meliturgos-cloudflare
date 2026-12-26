# Qualification intégrée et mise en service — MEL / MAX3 / VIA

Statut : plan de suivi, **aucune opération de production autorisée ou exécutée par cette PR**. Les tâches déplacées restent ouvertes. Les tests à réaliser sur un candidat assemblé ou en laboratoire isolé, l'isolation des identités, la signature/provenance, les autorisations et STOP restent des préconditions, non des contrôles à reporter après déploiement.

## Inventaire des dix PR au 26/12/2026

- #4401 — MAX3 — Reconstruction du moteur autonome de développement — HEAD observé `33c9c6169292f64e8f105e025fb87503422eef1f`
- #4402 — P0 — MEL CORE : réparer la compréhension et le routage conversationnel — HEAD observé `9b7cf7db466131f531b3d9a9120b39223459c4af`
- #4403 — ci(max3): proposer la signature isolée de qualification — HEAD observé `48ceb848a47a96700b5694b22e0e219449086b2a`
- #4404 — MAX3 Companion isolation — blocked — HEAD observé `0308c5e4289ef0da403eb21b44ea92e18fb59478`
- #4406 — refactor: retire MAX2 production runtime safely — HEAD observé `1feccaee3ae6edabfe296f9bdf707940fbe00bd6`
- #4410 — [WIP] refactor: suppression définitive de Council — HEAD observé `9f0d7929841c64e45a822358941046b01701527e`
- #4411 — Fix local Code chat: use installed MiMo instead of Qwen — HEAD observé `374174473108b340b5b4bec3f1c448a650521b08`
- #4412 — [MEL UI] Audit et nettoyage intégral de l’interface — contrôle MAX3 — HEAD observé `e375b2c28547a038a057020d4e5aa02e913550ac`
- #4413 — VIA ONE — MiMo direct, réintégration des chantiers et ergonomie finale — HEAD observé `bae1f3edd1a24fdb4a83334a03cbccd99b8d5199`
- #4414 — MEL LoRA — profil MiMo local épinglé, prévol et isolation de l’ancienne chaîne — HEAD observé `6f4f3d88973dc832eced6a856a00241464347c8d`

## Transfert de responsabilité

Les tâches uniquement dépendantes de la fusion ou d'une release effective sont suivies ici. Une case retirée d'une PR d'origine pour transfert n'est jamais déclarée réussie. Les preuves existantes restent dans les descriptions et journaux d'origine. Les cases qui combinent travail pré-release et post-release restent ouvertes pour la partie pré-release ; seul le volet post-release est transféré.

### Préconditions de la promotion

- Réconcilier les dix PR sur un arbre exact, vérifier les CI du SHA, la revue et les dépendances (notamment #4406, #4410, #4401, #4404 et #4412), sans réduire les exigences initiales.
- Achever les qualifications de laboratoire / réelles exigées avant mise en service : #4401 dix missions et runner, #4402 chat propriétaire, #4403 signature exacte et isolation du compte de signature, #4404 moteur et transport isolés, #4406 récupération et OAuth, #4410 service et Teacher, #4411 parcours Code, #4412 commandes/recette, #4413 VIA/MiMo, #4414 entraînement et benchmark.
- Ne pas réutiliser une preuve d'ancien SHA. Un certificat autosigné de laboratoire, une simulation ou un statut HALTED ne valent pas une preuve de release.
- Ordre de fusion à déterminer par les graphes de dépendances et la CI de l'arbre assemblé. La PR de suivi ne contourne ni protection de branche ni autorisation de release. Aucun STOP levé implicitement, aucune réactivation MAX2, aucune activation MAX3 / LoRA sans décision spécifique après qualification.

## Étapes de mise en service à suivre

1. #4401 : décision propriétaire distincte sur activation MAX3, fusion et déploiement ; ne pas assimiler mise en service à une levée de STOP.
2. #4402 : autorisation explicite de la fusion/release de MEL CORE ; vérification post-release du chat et des routes réelles, sans mission autonome inattendue.
3. #4403 : vérifier que les octets livrés et la provenance correspondent à la chaîne de signature préalablement qualifiée ; ne jamais utiliser une clé de laboratoire comme clé de production.
4. #4404 : après qualification isolée et signature/provenance, vérifier la version du Companion effectivement installée et sa coexistence avec la production ; aucune installation sans décision distincte.
5. #4406 : fusion puis promotion ordonnée après validation globale et autorisations ; sauvegarde, vérification production/D1/Companion, préservation de PAUSED/STOP, aucun redémarrage MAX2 et aucune activation MAX3 implicite.
6. #4410 : vérifier la preuve de release effective puis décider séparément de l'enregistrement/activation réelle du registre et de la vérité roadmap GEN2-16. Les tests de candidat, la sécurité, la provenance et le refus par défaut restent pré-release.
7. #4411 : valider le parcours Code complet dans l'application effectivement déployée après les fusions ordonnées (MiMo exact, pas de fallback Qwen).
8. #4412 : réaliser le retarget main après intégration du parent #4406 et contrôle des dépendances #4410/#4401 ; contrôle après release des statuts réels, commandes et STOP sans modification de production non autorisée ; recette pré-release maintenue.
9. #4413 : décision de release VIA, contrôle de la signature et version du paquet effectivement installé, recette après mise en service des projets/MiMo/Companion. La compilation, la signature et la recette côte à côte restent pré-release.
10. #4414 : décision distincte de fusion/déploiement et activation LoRA après qualification ; contrôle de la configuration de production et absence de réactivation de l'ancienne chaîne.

## Procédure de sécurité

Sauvegarder et vérifier l'identité des artefacts et de l'environnement avant promotion. En cas d'échec, STOP/PAUSED, conserver les journaux et preuves, appliquer seulement une procédure de récupération préqualifiée et autorisée. Pas de relance aveugle, pas de nouvelle mission en cas d'incertitude. Ne pas perturber le poste Windows du propriétaire : pas de redémarrage ni changement de configuration globale, pas de virtualisation, pas de modification Companion hors fenêtre et procédure approuvées.

La clôture de la présente PR exige la preuve des opérations effectives, pas seulement la CI du fichier documentaire.
