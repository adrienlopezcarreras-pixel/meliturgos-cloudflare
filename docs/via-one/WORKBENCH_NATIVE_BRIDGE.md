# VIA ONE — raccordement à VIA Workbench Windows
Développé par Adrien Lopez. Aucun exécutable concurrent.

## Sources et décisions
Dépôt Workbench réel : https://gitlab.com/mel-group6705044/MEL-project (projet 88099773). Branche de référence observée feature/via-unified-workbench-20261118, HEAD 3b13da3844b1d6482a43e19577e912143808ddd4. Le build utilise un BuildKit ZIP, Python 3.12.10, PyInstaller et le patcher ci/run_r4_correction_patcher.py qui appelle ci/unified_console_overlay.py. Conserver cette chaîne de build et l'unique point d'entrée VIA.exe; ne pas créer un second shell natif. Le bootstrap existant ci/workbench_bootstrap.py et les contrôles ci/workbench_launch_readiness.py constituent les interfaces à réconcilier avec le superviseur VIA ONE, sans exécuter des commandes ou démarrer un processus par un catalogue.
## Livraison
Branche de raccordement GitLab architecture/via-one-native-bridge, commits 0bd90f1a34d1f34557bda84690e682fa6d67477a et e87d4a996505f5581232f7fd42569cc2eeff463a, sans merge ni lancement volontaire de CI ([skip ci]).
- ci/workbench_via_one_catalog.py : overlay dans le dashboard existant, onglet VIA ONE, recherche et filtre, état explicite des fonctions et crédit. Aucune route supplémentaire ni permission. Les fonctions sont non qualifiées et non lançables dans ce catalogue; les autres panneaux existants restent inchangés.
- ci/unified_console_overlay.py : appel ajouté après l'installation du panneau MÉDIA, dans le patcher de build existant.
- ci/via-one/capabilities.json et modules.json : copies exactes des blobs GitHub db74ecd4fa11d4c53bd8af86e8b7d4fef814c6cc et 64a57f819509fe0e0ecad2e86fe4d54053e1b5b4. 92 entrées, 17 modules, affectations exactes contrôlées par JS; inventaire initial incomplet. Les pins Git servent à identifier la version des sources, pas à certifier l'éditeur ni à autoriser une exécution.
## Preuves
Python 3.13.5 Linux : python -m unittest ci.test_workbench_via_one_catalog -v, 5/5 tests réussis sur une structure de dashboard temporaire (pas le BuildKit réel). Vérification exact blob des fichiers testés dans GitLab :
- ci/workbench_via_one_catalog.py ed671b86febe633ab0834866606df551bb036a09
- ci/test_workbench_via_one_catalog.py 0bc0e9726dd97551207e94e3f1b5f8b59443c0a9
Node v22.16.0 : contrôle de syntaxe du JS produit et quatre assertions de rendu/recherche sans accent/filtre/absence de résultat avec un double du DOM; aucun navigateur réel. Les deux blobs catalogues ont été vérifiés après copie dans GitLab.
## Limites et suite
Aucun VIA.exe reconstruit dans cette intervention; le raccordement des 92 entrées à des moteurs qualifiés, l'authentification, les sessions portables, l'intégration du gestionnaire de versions et du superviseur au runtime Python/Windows, la séparation effective des distributions Founder/Commercial, les tests du BuildKit complet et l'essai sur PC propre restent nécessaires. Le catalogue est statique, non exhaustif, et ne déclenche aucune action. Prévoir un processus de génération et mise à jour des pins contrôlé. La branche de raccordement doit être réconciliée avec la branche active Workbench avant qualification; ne pas fusionner à l'aveugle. Aucune modification des droits ni des installations existantes; aucun coût supplémentaire engagé.
