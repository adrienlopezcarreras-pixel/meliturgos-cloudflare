# VIA ONE — Cahier des charges maître
**Développé par Adrien Lopez** — créateur, fondateur et propriétaire déclaré.
Révision 2 — 2 décembre 2026. Document de pilotage vivant, pas une certification.

## 1. Objet et sources de vérité
VIA ONE : interface universelle pour tout faire, propulsée par l'IA. Un espace de travail portable qui fédère les moteurs existants, les services connectés et les intégrations futures. La définition fonctionnelle est le [manifeste fondateur](MANIFESTE_FONDATEUR.md). La réception est structurée par [31 scénarios utilisateurs](scenario-manifest.json), tous non qualifiés à ce stade. Le [registre initial](capabilities.json) contient 92 entrées et le [registre des modules](modules.json) 17 regroupements; aucun de ces nombres n'établit l'exhaustivité historique ou la maturité opérationnelle.
Conserver les contrats existants : [architecture](../VIA_ONE_ARCHITECTURE.md), [UX](UX_DESIGN_CONTRACT.md), [convergence MEL](MEL_WEB_CONVERGENCE.md), [identité](IDENTITY_ROADMAP.md), [projets](PROJECT_HUB_CONTRACT.md), [synchronisation](CHECKPOINT_SYNC_CONTRACT.md), [commerce](PRODUCT_COMMERCIAL_DIRECTION.md), [propriété](PRODUCT_OWNERSHIP.md). Chaque décision nouvelle doit être versionnée sans écraser les travaux concurrents.

## 2. Scénarios de réception
Le tableau ci-dessous est le résumé du registre JSON; ce dernier contient l'acteur, le parcours, le résultat observable et les composants concernés. Les scénarios doivent être exécutés réellement, avec des données de test, sur des versions identifiées.
| ID | Parcours | Résultat attendu |
|---|---|---|
| S01 | Voyage, PC principal éteint | Télécharger, se connecter, retrouver les données et moteurs disponibles |
| S02–S03 | Identification et recherche | Passkey/biométrie ou mot de passe + TOTP; ouvrir une fonction qualifiée en un clic |
| S04–S07 | Production et développement | Roman, revue, médias, jeux, site, publication, code, tests et artefacts réels |
| S08–S10 | Automatisation, intégration et autonomie | Piloter les outils autorisés, créer un connecteur testé, déléguer une mission durable |
| S11–S12 | Synchronisation et panne | Reprise après coupure, conflit explicite, restauration vérifiée |
| S13–S16 | Communication, commerce et vie personnelle | Connecter, préparer, communiquer, organiser, acheter/vendre avec autorisations |
| S17–S18 | Sécurité et maintenance | Révocation réelle, mise à jour signée, rollback |
| S19–S20 | Client indépendant et offres | Isolation, inscription, limites, résiliation, récupération des données |
| S21–S24 | Accessibilité, paternité, attaques et conservation | Cohérence web/desktop, attribution, refus des entrées hostiles, inventaire historique |

## 3. Exigences d'infrastructure
### INF-01 — Shell portable
Un exécutable d'entrée Windows x64 prioritaire, une fenêtre principale; architecture modulaire, extraction vérifiée au besoin. Détection plateforme, architecture, RAM/disque, réseau, GPU et droits. Mode sans admin lorsque possible, mode installé optionnel. Ne jamais supposer qu'un EXE Windows fonctionne sur tout OS. Canal officiel, version exacte et signature vérifiable; choix du shell natif après audit du Workbench. L'accès web complète les fonctions disponibles.
### INF-02 — Registre et superviseur
Identifiants stables, alias, schémas entrée/sortie, dépendances, versions, compatibilité, permissions, coût, état, adaptateur, tests et preuve de réception par capacité. Découverte sans exécution automatique, modules stables/LAB distincts; processus supervisés et isolés, IPC authentifié, arrêt, délais, sortie et reprise. Ne lancer que les composants qualifiés et autorisés.
### INF-03 — Projets, fichiers et continuité
Métadonnées et révisions isolées par tenant/espace/propriétaire/projet; comparaison de version atomique, opérations idempotentes, historique et conflits préservés. Checkpoints avec taille et empreinte. Transferts par blocs, reprise après interruption, lots multi-fichiers, vérification des octets, stockage autorisé, quotas, cache temporaire, synchronisation à la reconnexion. Sauvegardes indépendantes et restauration sur PC propre. Migration des anciens projets seulement après preuve d'appartenance; ne jamais exposer directement les données historiques à d'autres clients. La limite actuelle de 8 Mio par checkpoint est provisoire.
### INF-04 — Mises à jour
Manifeste signé et vérification cryptographique (clé de confiance externe au manifeste), digest de l'artefact, versions et contrat épinglés, prévention des rétrogradations non approuvées, extraction sûre, activation atomique, migration réversible, rollback. Aucun téléchargement de code non vérifié. Réutiliser CI et infrastructure existante dans les limites du budget.
### INF-05 — Orchestration
MEL/MAX : registre durable des missions, timers, heartbeat, leases, reprise, idempotence, retries bornés, journal, résultat et diagnostic. Pas de dépendance à un chat ouvert. Router une action vers le moteur local, distant ou appareil appairé selon droits, disponibilité, compatibilité, coût et ressources; jamais de basculement payant implicite. Ne pas déclarer une mission terminée sans preuve.

## 4. Identité, permissions et sécurité
SEC-01 : identité unique MEL Web/VIA; passkeys WebAuthn/FIDO2 et vérification utilisateur par appareil compatible (empreinte, visage, téléphone); mot de passe + TOTP, récupération et anti-rejeu. Pas de collecte biométrique. Priorité à l'infrastructure actuelle avant intégration du fournisseur d'identité.
SEC-02 : authentification via navigateur système pour session native, échange de code lié au client, durée courte sur PC tiers, révocation, stockage sécurisé facultatif sur appareil de confiance. Appareil emprunté non fiable par défaut; prévenir sur un poste compromis.
SEC-03 : Broker unique; contrôle au serveur et moteur, appartenance et portée par compte/appareil/espace/fonction/ressource; contrôle aux étapes sensibles, arrêt et révocation, audit. Droits commerciaux et droits d'accès distincts. Aucune permission implicite du fondateur sur les clients.
SEC-04 : isolation des secrets, entrées externes non privilégiées, défense contre injection d'instructions, extensions non fiables, traversée de chemins, rejeu, accès croisés; limitation des tentatives et ressources. Tests adversariaux. Données minimisées, politique de conservation et export/suppression, incidents et restauration. Pas de privilèges globaux de secours.

## 5. Automatisation et extensibilité
AUT-01 : contrôle Windows par interfaces documentées, accessibilité, API, PowerShell ou opérations graphiques autorisées; fichiers, applications, fenêtres, clavier, souris, formulaires, navigation, processus, presse-papiers selon consentement. Pas de contournement des protections.
AUT-02 : décrire ou enregistrer une procédure, paramétrer, tester en mode sûr, réutiliser, combiner et déclencher selon horaire/événement; état durable, arrêt et rapport vérifié.
AUT-03 : SDK d'adaptateurs (API, OAuth, MCP, plugins, scripts, navigateur, outils locaux) avec manifeste, schémas, scopes, quotas, versions, provenance, isolation et tests. Création assistée par IA en LAB; revue, signature, installation et révocation contrôlées. Toute intégration techniquement et légalement possible peut être étudiée, jamais garantie par défaut.
AUT-04 : l'IA comprend les objectifs, choisit les outils, planifie, agit et vérifie; propose des alternatives si blocage. Modes manuel, assisté, délégué; l'utilisateur conserve le pouvoir de décision. Aucun résultat inventé.

## 6. Intégration métier
Préserver MEL, MAX, Companion normal Windows/PowerShell/MCP, Companion LAB, Broker/Center, VIA Workbench, ÉDITEUR/STUDIO, MÉDIA audio/vidéo/image/3D, PROMOTION, CONTROL, Blender, Godot, FFmpeg, TARNEN et autres jeux, musique, publication WordPress/Vérité Interdite, romans et magazines, GitHub/GitLab et déploiements, connecteurs de communication et d'organisation. Chaque composant garde son cycle de qualification et son adaptateur; pas de réécriture arbitraire. Identifier les autres capacités historiques lors de l'audit.
Les nouvelles familles couvrent documents, médias, développement, communication, agenda, recherche, gestion personnelle, administration, commerce et paiements. Pour les transactions: prestataire autorisé, affichage du montant/bénéficiaire/devise/frais, consentement et authentification applicables, idempotence, reçu, rapprochement, gestion des échecs et remboursement, limites et audit. Pas de transaction réelle ni de lancement payant à cette étape.

## 7. Expérience et qualité
Design commun lumineux/sombre, jeune, moderne et accessible, MEL Normal/Professeur/Workshop cohérents avec VIA ONE; recherche globale, favoris, récents, missions, statuts exacts et remèdes. Une action directe ouvre une capacité qualifiée depuis son résultat ou favori; confirmations sensibles maintenues. Tests clavier, lecteur d'écran, contrastes, zoom, petite/grande fenêtre, erreurs et réseau dégradé. Objectifs UX proposés: réussite des tâches centrales >=90% sans aide, premier clic correct >=80%, à mesurer sur utilisateurs réels; pas de résultat inventé. Qualifier performances, temps de démarrage, mémoire, latence, volumes et endurance sur PC de référence; fixer des seuils mesurables après baseline.

## 8. Produit commercial et attribution
Compte client indépendant, isolation, onboarding, export et suppression, limites, consommation, support et diagnostic expurgé. Internationalisation préparée; français prioritaire. Free/Pro/Ultimate restent des hypothèses commerciales; aucun prix contractuel ni paiement activé. Audit licences et provenance (code, modèles, assets, polices, fournisseurs), SBOM, droits de redistribution, conformité et obligations de protection des données applicables avant mise en vente. Nom/marque à vérifier. Mention « Développé par Adrien Lopez » dans interfaces, site, documentation, métadonnées et exécutables, sans effacer les droits des tiers; preuve d'antériorité conservée, dépôt officiel reporté. Préparer vidéo de présentation après preuve des parcours, pas de promesse commerciale trompeuse.

## 9. Ordre de réalisation et dépendances
P0 socle : transferts par blocs et reprise, journal de synchronisation, sauvegardes, module manager, distribution/mises à jour, shell portable, contrôles et tests. Continuer l'infrastructure sans attendre la vidéo ou le dépôt.
P1 raccordement : Broker et identité qualifiés, MEL/MAX, Companion, LAB et Workbench à versions exactes, routeur de capacités, convergence MEL Web. Ne pas perturber les chantiers concurrents; respecter le registre de coordination commun.
P2 métier : reprendre toutes les capacités historiques, adaptateurs et workflows, tests réels de bout en bout, sauvegarde et reprise multi-PC, SDK d'intégrations.
P3 extension : nouveaux connecteurs et workflows, commerce/paiements uniquement après qualification des autorisations, prestataires et obligations.
P4 produit : preuves de sécurité, performance, licences, droits, support; bêta privée volontaire (objectif proposé 20 utilisateurs), validation de la demande et économie unitaire avant vente (objectif initial 100 clients). Aucun budget supplémentaire sans décision du propriétaire.

## 10. Définition de terminé
Pour chaque exigence/scénario : code réel, source et HEAD, version distribuée, test automatisé pertinent, résultat observé de bout en bout, preuve datée, procédure de diagnostic et rollback, sécurité et non-régression. Un prototype, un test avec double ou une CI seule ne démontre pas une exécution réelle sur Windows. Aucun scénario déclaré qualifié sans preuve suffisante. Test final sur ordinateur propre compatible, PC principal éteint, PC tiers sans admin, réseau intermittent, gros fichiers, deux comptes isolés, révocation, module incompatible et update interrompue; conserver les données et reprendre sans simulation.
L'objectif de couverture totale exige d'abord un inventaire exhaustif et rapproché de tous les travaux. Ne pas annoncer 100% sur le seul registre initial. La livraison commerciale reste bloquée tant que les exigences critiques ne sont pas démontrées.

## 11. Deux éditions et réception commerciale
Appliquer [DUAL_EDITION_CONTRACT.md](DUAL_EDITION_CONTRACT.md) : autorisations internes existantes préservées, politique commerciale distincte et restrictive par défaut, mêmes composants métier. Les deux éditions avancent en parallèle. Aucune modification de droits par ce document.
Les scénarios S25–S31 complètent la réception : assistance intégrée, console de support, incident/correctif, aide, cycle de facturation, actions sensibles Windows et présentation aux éditeurs. Le [contrat de préparation commerciale](COMMERCIAL_READINESS_CONTRACT.md) et les [25 critères bloquants](commercial-readiness.json) sont obligatoires pour la décision de mise en vente. Un registre documentaire ne vaut ni verrou de déploiement technique ni certification. Les contrôles commerciaux doivent être raccordés aux exécuteurs, sans dégrader le chantier interne. Développement à 0 EUR additionnel; dépôt officiel et services payants reportés.
