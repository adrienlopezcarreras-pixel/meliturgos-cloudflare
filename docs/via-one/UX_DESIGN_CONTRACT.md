# VIA ONE — contrat UX, ergonomie et accessibilité
2026-12-02 — spécification de réception, non certification.
## Références consultées
- Microsoft Fluent / Windows Design Guidelines : https://learn.microsoft.com/en-us/windows/apps/design/guidelines-overview
- NavigationView : https://learn.microsoft.com/en-us/windows/apps/design/controls/navigationview
- Responsive design : https://learn.microsoft.com/windows/apps/design/layout/responsive-design
- Nielsen Norman Group, heuristiques : https://www.nngroup.com/articles/ten-usability-heuristics/
- Applications complexes : https://www.nngroup.com/articles/usability-heuristics-complex-applications/
- Divulgation progressive : https://www.nngroup.com/articles/progressive-disclosure/
- Tests de tâches : https://www.nngroup.com/articles/task-scenarios-usability-testing/
- WCAG 2.2 : https://www.w3.org/TR/wcag/
- Application au logiciel non web : https://www.w3.org/TR/wcag2ict-20230815/
## Architecture de navigation
Accueil orienté actions (reprendre, créer, rechercher, voir missions) plutôt que marketing ou métriques techniques. Navigation principale visible, stable, maximum deux niveaux; catégories Projets, Intelligence, Création, Développement, Appareils et sécurité. Toutes les fonctions sont recherchables depuis n'importe quelle vue. Favoris et récents accessibles sans sous-menu. Retour et fil d'Ariane cohérents. Affichage progressif des détails techniques, filtres et réglages avancés. Aucun lien mort : une fonction indisponible ouvre une explication et non un faux lancement. Les routes et scopes internes sont présentés dans le diagnostic et non comme outils utilisateur.
## Design visuel
Identité claire, moderne, professionnelle; fond neutre clair, accent indigo/violet, surfaces sobres, typographie système, grille 8 px, coins 8–16 px, icônes cohérentes avec libellés, modes clair/sombre et contraste système. Densité adaptable; pas de grand bandeau marketing consommant l'espace de travail. Animations courtes facultatives et désactivées si réduction des mouvements demandée. Hiérarchie explicite, un appel principal par contexte.
## Interactions
Recherche globale Ctrl+K, accents et synonymes français, résultats classés par pertinence et type, favoris et accès direct si qualifié. Esc ferme la palette ou le dialogue, restauration du focus. Tab/Shift+Tab et Entrée fonctionnels, aucun piège clavier. Actions sensibles confirmées par le véritable Broker, jamais de contournement. Retours d'état : chargement, en cours, réussite prouvée, échec, annulation et reprise; erreurs en langage courant et remédiation. Aucune valeur fictive (état des appareils, projet récent, synchronisation). Session temporaire sans persistance des préférences ou données sensibles par défaut.
## Accessibilité et réactivité
Cible WCAG 2.2 AA pour surfaces web, principes transposés aux surfaces natives. Contraste texte normal >=4,5:1 et grands textes >=3:1; composants et focus >=3:1 lorsque applicable. Cibles >=24 CSS px selon WCAG, objectif produit 44 px pour commandes principales. Labels accessibles, états indépendants de la couleur, annonces non intrusives, focus visible non masqué, agrandissement 200%, vérification clavier et lecteur d'écran, fenêtre réduite et haute densité. Pas de certification sans audit.
## Tests d'usage et seuils internes proposés
Scénarios réalistes sans indication du chemin : retrouver un roman, ouvrir le module montage, chercher PowerShell, reprendre une mission, comprendre un moteur indisponible, ajouter un favori, retrouver un appareil, révoquer une autorisation, reprendre un projet sur PC tiers. Mesurer réussite, premier clic, temps, erreurs, satisfaction. Objectifs à valider : >=90% réussite sans aide sur tâches centrales, >=80% premier clic correct, ouverture directe d'une fonction prête depuis résultat/favori en un clic; aucune erreur critique d'autorisation. Mesurer sur utilisateurs réels, ne pas inventer les résultats. Tester au moins clavier seul, 1280x720 et 1920x1080, 200% zoom, thèmes clair/sombre, réseau absent et modules non disponibles. Tests automatiques de recherche, navigation, focus, états, contraste et absence de lancement non autorisé. L'interface de préparation ne constitue pas un exécutable final.
