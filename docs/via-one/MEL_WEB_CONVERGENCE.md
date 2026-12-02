# MEL Web × VIA ONE — convergence des interfaces

Statut : contrat d'intégration, aucune mise en production. Une identité visuelle commune; MEL conserve son nom, son avatar, son rôle d'intelligence et ses modes. VIA ONE est l'espace de travail universel.

## Une seule source de vérité
Le fichier design-tokens.json définit les couleurs, la typographie, les espacements, les rayons, les états, les thèmes et le focus. Générer les variables CSS pour le web et les ressources natives pour le shell Windows à partir de cette source, ne pas maintenir deux palettes manuelles. Versionner le contrat et tester les contrastes. Les composants partagés sont : navigation, recherche globale, cartes, listes, formulaires, boutons, dialogues, états de mission, erreurs, notifications, permissions et sélecteur d'appareil.

## Surfaces existantes identifiées
Le routeur src/router.js importe notamment src/pages/mvp-interface-v3.js (mode normal), src/pages/full-interface-v2.js (mode complet), src/pages/workshop-landing.js (Workshop), src/pages/watch-interface.js (surveillance), src/pages/revenue-interface.js (revenus), src/pages/public-mel-home.js (accueil public). L'actuel Workshop dispose déjà d'un catalogue passif via src/workshop/workshop-skills.js. Préserver son comportement fail-closed. Les pages publiques et les interfaces propriétaires doivent conserver leurs frontières d'authentification distinctes.

## Expérience cible
- Même navigation, libellés, recherche, favoris, préférences et états de disponibilité lorsque le contexte propriétaire le permet.
- Dans VIA ONE : MEL est accessible directement depuis le rail Intelligence, avec chat, missions et modes existants. Dans MEL web : accès cohérent aux projets et modules VIA autorisés. Aucune redirection fictive ou route inventée.
- Un clic pour ouvrir une capacité qualifiée depuis un résultat ou un favori. Les actions sensibles restent soumises au Broker. Les modules uniquement locaux restent explicitement indisponibles si aucun appareil autorisé ne peut les exécuter.
- Même référentiel projet et mission, identifiants stables et synchronisation via contrats existants ou qualifiés. Pas de transmission de secrets, de jetons desktop dans URL, ni de duplication de mémoire propriétaire.
- Présentation adaptée au navigateur, au téléphone et à l'écran PC. Le mode normal ne doit pas devenir un tableau de bord surchargé; les outils avancés restent accessibles progressivement. Conserver les fonctions actuelles, notamment les modes Normal/Professeur/Workshop.

## Migration après qualification
1. Cartographier les routes, interactions, CSS et tests existants; enregistrer les captures de référence et le catalogue des capacités avant modification.
2. Générer les ressources de thème communes à partir des tokens; valider clair/sombre et accessibilité.
3. Intégrer le shell de navigation partagé sans modifier les contrats d'authentification et d'exécution.
4. Migrer les pages par lots isolés : Workshop, Normal, Professeur, puis autres surfaces avec tests de non-régression. Ordre ajustable selon les chantiers concurrents.
5. Raccorder le registre et les états runtime réels; tester les parcours web vers desktop et inversement, PC principal éteint, appareil non autorisé et révocation.
6. Publication uniquement après qualification et mécanisme de rollback.

## Réception
Aucune fonctionnalité perdue par rapport à l'inventaire avant migration; navigation équivalente par identifiant de capacité; même langage d'état et composants visuels cohérents; recherche et navigation clavier testées; aucun accès privé via les pages publiques; aucun changement d'autorisation implicite; captures comparatives sur versions exactes. Vérifier les performances, le zoom, le lecteur d'écran et les contrastes. Aucun coût supplémentaire sans autorisation.
