# VIA ONE — architecture cible universelle
Date : 2026-12-02. Statut : spécification proposée, non implémentée. Nom de travail VIA ONE, exécutable Windows VIA.exe. Aucun budget supplémentaire, aucune migration, aucun changement de permission ou de production dans cette étape.

## 1. Objectif propriétaire
Un téléchargement, un lancement, une authentification, puis un clic pour ouvrir n'importe quelle capacité autorisée, reprendre un projet ou consulter une mission. Un seul espace personnel et une seule fenêtre principale. Ne perdre aucune fonctionnalité depuis l'origine. Finaliser les chantiers existants avant leur intégration finale; ne pas les réécrire. Un fichier distribué peut extraire et mettre en cache des composants vérifiés : un seul exécutable d'entrée ne signifie pas un processus unique ni un binaire contenant tous les actifs.

## 2. Couches
- Bootstrap signé par plateforme/architecture, Windows x64 prioritaire; mode portable sans administrateur et mode installé facultatif. Détection OS, architecture, disque, réseau, GPU, droits; démarrage sans dépendance de développement. Sur OS non compatible : build distinct ou accès web limité, jamais prétendre qu'un .exe Windows est universel.
- VIA CORE : shell unique, registre des modules, navigation/recherche, sessions, IPC authentifié, journal, supervision des processus enfants, annulation et fermeture des seules ressources appartenant à VIA; pas de processus orphelins. Adaptateurs de moteurs existants, pas de duplication.
- Identity/Permission Broker : propriétaire, appareil, espace, capacités, scopes, expiration/révocation/audit; authentification forte, appairage explicite; même contrat MEL/Companion/LAB/VIA. Sur PC tiers, session temporaire par défaut, pas d'autorisation héritée implicitement, pas d'accès Windows arbitraire. Aucun secret dans le binaire ni dans Git; jetons courts, stockage OS sécurisé uniquement en mode approuvé; logout et purge du cache temporaire, sans promettre l'effacement forensique.
- Project Hub : catalogue des projets, documents, sources, médias, versions, jobs, paramètres, favoris et historique de navigation. Stockage local chiffré facultatif, synchronisation des métadonnées et objets autorisés; versions, checksums, journal de mutations, reprise, résolution explicite de conflits, sauvegarde/restauration testée. Les données uniquement locales doivent être signalées et répliquées avec accord avant un déplacement.
- Execution Router : local, distant (MEL et services existants), autre appareil explicitement appairé, hors ligne. Sélection selon capacités, ressources, autorisations, connectivité et coûts; aucun basculement payant implicite. PC principal éteint : seules les capacités et données disponibles ailleurs restent accessibles.
- Distribution : manifeste signé, hachage de chaque module, versions épinglées, compatibilité du contrat, installation atomique, rollback, migrations réversibles ou sauvegardées, canaux stable/LAB séparés; aucun téléchargement/exécution de code non vérifié. Réutiliser CI et hébergement existants dans les limites du budget nul additionnel.

## 3. Registre exhaustif des capacités
Inventaire initial (non exhaustif) : MEL, MAX, Companion normal Windows/PowerShell/MCP, Companion LAB, Permission Broker et Center, VIA Workbench, ÉDITEUR, MÉDIA, PROMOTION, CONTROL, STUDIO, musique, image, Blender, Godot, TARNEN, autres jeux, Vérité Interdite/WordPress, romans, magazines, médias, catalogues, GitHub/GitLab et déploiements, outils historiques. Les services tiers restent soumis à leur disponibilité, licences et authentifications; ne pas contourner ces contraintes. Ne pas importer de secrets ni d'archives privées sans autorisation.
Chaque fonctionnalité (pas seulement chaque application) a une fiche versionnée :
- capability_id stable, titre, description, alias historiques, catégorie, module, propriétaire/mainteneur, lien source et version;
- entrypoint vérifié, schéma entrée/sortie, contrat IPC/API, modes local/distant/offline, prérequis, autorisations, coût éventuel, compatibilité;
- project_types, état de qualification, preuve de test exact-HEAD, date, code d'erreur, remédiation, procédure de reprise et documentation.
Inventaire par croisement de dépôts et branches/releases historiques, interfaces et routes API, commandes MCP, manifests, tests, fichiers de projets. Dédupliquer les alias sans supprimer une capacité unique. Les fonctionnalités retirées doivent être listées avec motif et chemin de remplacement. Ne pas déclarer la couverture complète avant rapprochement et validation propriétaire.

## 4. Expérience un clic
Accueil : recherche universelle, catégories, favoris, projets récents, missions actives, appareils, état réel. Une fiche par capacité avec bouton Ouvrir ou Reprendre qui résout automatiquement le moteur et les paramètres de projet; lancement dans la fenêtre VIA si possible, sinon fenêtre native supervisée. Une action sensible ou un nouveau droit requiert toujours une autorisation explicite; aucun clic ne contourne Broker. États distincts : vérifié opérationnel, dégradé, à qualifier, indisponible, permission requise, non compatible, hors ligne. Pas de bouton silencieux, de simulation ni de faux statut vert. Les erreurs donnent la cause et l'action de récupération. Toute action accessible par recherche et menu; accessibilité clavier.
Mode voyage : téléchargement officiel, contrôle signature, connexion/appairage temporaire, récupération des métadonnées, chargement à la demande des modules/actifs. Reprise via identifiant projet + checkpoint + versions, pas seulement lien vers fichier. Synchroniser avant de quitter; afficher les données non synchronisées. Mode déconnecté : ouvrir les éléments déjà présents, mettre en file les mutations compatibles et synchroniser après reconnexion; aucune tâche distante fictivement démarrée.

## 5. Contrats et autonomie
Enveloppe commune : request_id, idempotency_key, owner_id, device_id, workspace_id, capability_id, contract_version, project_id, deadline, permission_reference, input; réponse status, result_ref, error_code, checkpoint_ref, audit_ref. Vérifier les permissions côté exécuteur, au démarrage et aux étapes sensibles; révoquer sans délai indû les opérations interruptibles. Missions durables, heartbeat, leases, reprise après crash, retry borné avec backoff, quarantaine des erreurs persistantes. Pas de dépendance à une conversation ChatGPT ouverte; utiliser uniquement des services IA autorisés et disponibles. Les moteurs gardent leur isolation, leur cycle de release et leurs tests.

## 6. Programme d'intégration
A. Aujourd'hui : spécification et inventaire à construire, aucun changement de runtime. Préserver les chantiers 1/2/3 et leur registre de coordination (docs/COMMANDMENT_MASTER_SYNC.md).
B. Après qualification des composants : contrats et registre; audit historique; shell et bootstrap; adaptateurs en priorité MEL/MAX, Companion, Broker, LAB, VIA Workbench.
C. Migrer les fonctions métier par lots avec tests bout en bout, catalogue de projets et synchronisation, mode voyage, packaging et rollback.
D. Qualification finale sur PC propre, PC principal éteint, PC tiers sans admin, réseau intermittent, hors ligne, GPU absent, deux propriétaires, appareil révoqué, mise à jour interrompue, reprise de projet et sauvegarde/restauration. Builds distincts macOS/Linux si retenus; ne pas présumer que les moteurs Windows y fonctionnent.
E. Publication d'un point de téléchargement officiel stable uniquement après preuves. Pas de date ni d'engagement de compatibilité non vérifiés.

## 7. Critères bloquants de livraison
- 100 % des capacités inventoriées sont identifiées, recherchables, documentées, et accessibles via une action; les capacités non compatibles ou non qualifiées restent visibles mais bloquent la déclaration de couverture fonctionnelle totale.
- 100 % des capacités annoncées opérationnelles ont un test réel passant sur la version distribuée; aucune simulation en production.
- Aucun secret dans le bundle; isolation propriétaires/appareils, révocation, accès refusés et audits testés.
- Démarrage et reprise sur un Windows propre compatible sans outils de développement ni admin pour le mode portable. Aucun accès non autorisé ni agent résiduel en session temporaire.
- Échec de module sans crash global; rollback vérifié; aucun écrasement silencieux de projet; contrôle d'intégrité des sauvegardes.
- Aucune dépense supplémentaire ni service payant activé sans accord. Si capacité/hébergement insuffisant, rendre le blocage explicite.
- L'intégration finale ne démarre pas en concurrence avec les chantiers existants sans coordination et preuve de qualification.

## 8. Décisions ouvertes
Technologie du shell à sélectionner après audit de VIA Workbench existant; source d'identité et stockage exacts à confirmer selon les services déjà disponibles; choix des licences et signatures de distribution; périmètre macOS/Linux; politique de rétention et données synchronisables. Vérifier les dépôts accessibles et archives manquantes avant de figer le registre. Aucun exécutable produit par cette spécification.
