# VIA ONE — Project Hub, contrat de raccordement v1
Statut : socle de métadonnées et révisions implémenté sur la branche dédiée; aucun endpoint public, migration ou transfert de fichiers activé.

## Responsabilités
- src/via-one/project-hub.js : validation stricte des métadonnées, port d'autorisation par appel, plan de reprise.
- src/via-one/d1-project-hub-store.js : stockage par clé composite tenant/espace/propriétaire/projet; révisions ajoutées sans écrasement par cet adaptateur; compare-and-append atomique et identifiant d'opération idempotent.
- tests/via-one-project-hub.test.mjs : suite Node/SQLite à exécuter en CI.
- Le stockage MEL existant (src/planning/d1-project-service.js) utilise une clé de projet globale, sans scope tenant/propriétaire dans les requêtes observées. Ne pas l'exposer directement à plusieurs clients; préparer une migration propriétaire explicite, vérifiée et réversible, sans inventer d'appartenance.

## Frontières de confiance
Le port authorize doit vérifier l'identité authentifiée, l'appareil, l'appartenance et les droits en vigueur avant chaque opération. Ne jamais dériver le scope d'un champ client; la fonction d'autorisation de test n'est pas une authentification réelle. Le stockage n'est accessible que côté serveur. Les vérifications de révocation en cours d'opération et la qualification interservices restent à faire.
Un checkpoint référence un objet opaque, un SHA-256, une taille, un format; ce n'est pas une preuve d'existence, d'intégrité ni d'accès à l'objet. Le stockage des contenus doit contrôler scope et autorisation avant upload/download, valider le digest des octets, et rendre l'objet durable avant d'enregistrer un checkpoint. Vérifier également l'association réelle module/capacité et la compatibilité des versions avant ouverture. Aucun chemin arbitraire, URL privée, jeton ou secret dans la fiche. Les métadonnées sont validées structurellement mais les champs texte peuvent contenir des données personnelles: définir minimisation, rétention, effacement et export avant production.

## Synchronisation à intégrer
1. Le client conserve la révision de base et signale les modifications locales non synchronisées.
2. Enregistrer les objets dans le stockage autorisé avec preuve d'intégrité; soumettre la mutation avec operation_id stable et expected_revision.
3. En cas de replay retourner la révision historique de l'opération; relire le HEAD avant toute reprise. En cas de conflit, conserver la copie locale et demander résolution; ne pas écraser automatiquement.
4. Sur nouvel appareil, relire la fiche, récupérer l'objet avec autorisation et vérifier les octets. Vérifier version du moteur, Permission Broker et session. Lancer seulement via le futur routeur d'exécution qualifié.
5. Le mode temporaire n'écrit pas de cache permanent sans accord; récupération hors ligne uniquement des objets préalablement présents.
6. Prévoir pagination de l'historique, export, restauration, purge et gestion de quotas; aucun financement additionnel.

## Qualification de cette étape
Contrôles ciblés : 11 vérifications de logique JavaScript sur code relu et 8 vérifications SQL reproduites sur SQLite réel (dont concurrence entre deux connexions). Suite Node d'intégration écrite mais non exécutée ici; pas de test D1 déployé, d'authentification réelle, de transfert de contenus, de test Windows ou de preuve de reprise multi-PC. Aucune donnée utilisateur importée.
