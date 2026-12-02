# VIA ONE — Contrat de mise à jour sécurisée v1
Développé par Adrien Lopez. Parcours S18 et S22. Socle de vérification implémenté, aucune distribution activée.

## Contrat cryptographique
Le manifeste via.one.update.v1 contient produit, module, canal, plateforme, contrat, version numérique majeure/mineure/correctif, séquence strictement croissante, dates d'émission et expiration en millisecondes, identifiant de clé et artefact (identifiant opaque, SHA-256, taille, commit Git). Maximum provisoire 1 Gio. Durée de validité maximale 7 jours. Aucun URL, chemin, clé publique ou script arbitraire dans le manifeste.
Signature Ed25519 sur les octets ASCII du préfixe VIA-ONE-UPDATE-V1 suivi de LF, puis JSON normalisé selon l'ordre exact défini dans canonicalUpdateBytes. Signature et clé publique brute encodées en hexadécimal minuscule. Utiliser les primitives cryptographiques natives, pas une implémentation maison. Clés stables et LAB distinctes, issues d'un ancrage de confiance hors manifeste. Le code n'inclut ni clé privée ni clé publique de production.
Le vérificateur contrôle la cible et la politique locale de version et de séquence, la fraîcheur, la signature, puis la taille et SHA-256 des octets du fichier temporaire privé. Un ticket en mémoire ne constitue pas un droit d'installation. Le port Node réutilise le lecteur local par blocs de 4 Mio et contrôle les changements de métadonnées pendant la lecture. Il ne prouve pas l'immutabilité face à un processus hostile partageant le compte.

## Obligations de l'hôte restant à réaliser
- Établir le modèle de confiance, les clés de production, la rotation et la révocation, la protection de la clé privée, la récupération après compromission. Le protocole est spécifique au produit, non un audit ni une certification de sécurité. Examiner un cadre de distribution éprouvé avant mise en vente.
- Persister le plus haut numéro de séquence accepté par produit/module/canal/plateforme, indépendamment de la version active. Vérifier de nouveau sous verrou au moment de l'activation; le contrôle actuel dépend d'une politique fournie par l'hôte, pas d'un état anti-rejeu persistant. Une restauration locale approuvée ne réduit jamais ce seuil.
- Transport authentifié, canal officiel, contrôle des coûts, bornes de téléchargement, staging privé, ACL et prévention des substitutions entre vérification et activation. Sélection des artefacts depuis un catalogue de confiance; aucune URL fournie par l'artefact.
- Extraction sûre (traversée, liens, volumes et archives malveillantes), dépendances compatibles et qualifiées, activation atomique, sauvegarde des données et restauration de la dernière version validée. Journal durable, détection des interruptions, tests réels et récupération sans lancement d'un composant non vérifié.
- Vérification d'identité Windows/Authenticode distincte de la signature Ed25519 du manifeste. Aucun certificat Windows acheté ou signature de production générée ici.
- Version numérique v1 sans suffixes, y compris LAB. La convention LAB/préversions et les limites devront être harmonisées avec le registre existant avant publication.

## Preuves de qualification ciblée
Node 22.16.0 sur Linux, commande node --test tests/via-one-update-verifier.test.mjs : 6 tests, 6 réussites, 0 échec. Clés Ed25519 éphémères de test, SHA-256 réel, fichier local. Contrôle de correspondance des blobs Git avant exécution :
- src/via-one/update-verifier.js : 2f9a42466f379e0e2e9c0ea66f8499a105f2969f
- src/via-one/node-update-artifact.js : 1967d8a713ac2e01613e207d2f54bc3b13f5184e
- src/via-one/node-checkpoint-files.js : 574c541a702e2f50b6bdb9da221c64d4175e6401
- tests/via-one-update-verifier.test.mjs : e635f663084f507baeb7483083822279328422b2
Pas de CI déclenchée volontairement, pas de test Windows, aucun téléchargement ou installation réelle, aucune dépense supplémentaire. S18 demeure non qualifié de bout en bout.
