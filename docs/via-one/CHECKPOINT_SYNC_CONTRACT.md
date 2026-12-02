# VIA ONE — Synchronisation de checkpoints v1
Développé par Adrien Lopez. Statut : code de service et adaptateur créés, non déployés.
 
## Flux
1. Le client fournit une mutation Project Hub, sans checkpoint choisi par lui, et des octets (8 Mio maximum dans cette version).
2. Le service vérifie le scope renvoyé par le port d'autorisation du serveur et l'admission des coûts/quotas.
3. Calcul SHA-256 des octets. L'objet est isolé par tenant/espace/propriétaire/projet et identifié par son digest.
4. Écriture R2 conditionnelle If-None-Match: * avec contrôle SHA-256. Relire les octets et vérifier taille et digest avant publication de la révision.
5. Le Project Hub ajoute la révision par compare-and-append; rejouer une opération idempotente conserve sa révision. En conflit, le HEAD n'est pas écrasé.
6. Restauration : lire le HEAD autorisé, contrôler le checkpoint et les droits, récupérer les octets et vérifier de nouveau leur intégrité. Ce résultat n'autorise pas le lancement du moteur.
 
## Frontières et limites
Les ports authorize et admitTransfer sont obligatoires et doivent être implémentés par l'hôte réel. Pour checkpoint.write vérifier les droits projet et contenu, et pour checkpoint.read les droits correspondants. Les quotas doivent tenir compte des écritures, lectures de vérification, tentatives et stockage, pas seulement des octets transférés. Aucun binding ni bucket activé, aucun endpoint ajouté. Ne pas exposer directement le store ni le Project Hub générique avec un checkpoint fourni par un client : la publication des références de contenu doit passer par ce service ou une preuve équivalente. Les vérifications répétées réduisent les fenêtres de révocation, mais une atomicité interservices avec le Broker n'est pas démontrée. Un objet non référencé peut rester après conflit, panne ou révocation; prévoir une collecte prudente fondée sur toutes les révisions et les opérations en cours, jamais une suppression aveugle.
 
La limite de 8 Mio est un choix de développement provisoire pour borner les allocations en mémoire, non une limite commerciale. Le transfert multipart, la reprise après interruption, les sauvegardes multi-fichiers, les téléchargements progressifs, la gestion du cache temporaire, la restauration historique, le chiffrement selon le modèle de menace, les quotas réels et la récupération après incident sont à qualifier. Les sauvegardes dans le même service ne sont pas une preuve de reprise après perte de ce service.
 
## Qualification
Neuf scénarios ciblés exécutés sur les fonctions relues depuis GitHub, avec ports simulés de stockage, révisions et digest déterministe de test : sauvegarde/restauration/replay, isolation de scope, corruption, quotas, rejet de taille et de référence injectée, révocation avant publication et avant retour, conflit, contrat d'adaptateur R2. Les tests Node utilisant SHA-256 réel, SQLite et un double R2 sont écrits mais non exécutés dans cette étape. Pas de preuve D1/R2 en production, d'authentification réelle ou de transfert entre PC.
 
Référence API R2 : https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
Aucune dépense additionnelle, aucune donnée utilisateur transférée, aucun dépôt administratif.
