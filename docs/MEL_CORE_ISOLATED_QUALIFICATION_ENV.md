# MEL CORE — environnement de qualification isolé (#4402)

**NO_GO : procédure non qualifiée, ne pas démarrer l'environnement preview pour ces essais.**

Sur le candidat `7b6b02c3934d04efd1e7804a20c9b6c08118d1a1`, `wrangler.jsonc` configure
`MEL_AUTONOMY_ENGINE=MAX2_ONLY`, `MEL_MAX2_RUNTIME_ENABLED=true` et
`MEL_MAX2_LOCAL_RUNTIME_ENABLED=true` dans `env.preview`. Il active aussi des
fonctions autonomes et LoRA, déclare un binding Workers AI distant et référence
des services externes. Le fait que D1 et R2 soient locaux et que les crons soient
vides ne prouve ni l'absence d'appels distants, ni l'absence de coût, ni
l'impossibilité d'activer MAX2. Ne pas utiliser non plus le formulaire
`/__preview/login`, qui vérifie les identifiants auprès de la production.

La procédure précédente de démarrage local est retirée car ces conditions ne
respectent pas les interdictions de la mission. La qualification physique du
SHA candidat reste ouverte ; les vérifications historiques de démarrage et de
migration locale ne prouvent pas la sécurité de l'environnement ni le chat.

## Prérequis avant de préparer une nouvelle commande d'essai

- Une configuration isolée testée refuse MAX2 et MAX3, les opérations autonomes
  et toute mutation ou authentification de production, y compris via Companion.
- Les bindings, réseaux et fournisseurs utilisés sont inventoriés ; aucune
  inférence distante ou autre opération susceptible d'ajouter un coût n'est
  lancée sans respecter la politique zéro surcoût et l'autorisation applicable.
- La D1 et les autres données de test sont locales et séparées, avec des
  identifiants jetables distincts des secrets de production.
- Le SHA exact, les CI et les protections STOP/pause sont vérifiés ; la
  procédure est testée sans démarrer d'exécution interdite.

Les six scénarios et les preuves attendues restent décrits dans
`docs/MEL_CORE_OWNER_CHAT_QUALIFICATION.md`. Aucune commande de démarrage
physique sûre n'est actuellement qualifiée ; ne pas assimiler cette préparation
à une qualification ou à une autorisation de déploiement.

## Précontrôle local, sans démarrage

Sur un checkout propre du SHA à examiner, `node scripts/check-mel-core-isolation.mjs`
lit uniquement `wrangler.jsonc` et liste certains risques statiques connus. Il
retourne toujours `NO_GO` et un code non nul, même si cette liste est vide :
il ne vérifie ni les appels réseau effectifs, ni les données et identifiants
locaux, ni Companion, ni les CI ou l'autorisation du propriétaire. Ne pas
utiliser son résultat pour démarrer la preview ou qualifier l'environnement.

## Préqualification hors ligne Linux (no-go preview conservé)

`node scripts/run-mel-core-offline-preflight.mjs` est une commande de test,
pas un serveur ni une commande de démarrage. Sur Linux uniquement, elle exige
`unshare` et `bubblewrap` et n'a aucun mode dégradé. Le processus enfant
vérifie un espace réseau noyau distinct, une interface loopback seule, aucune
route IPv4 et aucune route IPv6 hors loopback, des capacités effectives nulles,
un environnement expurgé et l'absence des répertoires hôte usuels. Seuls les
dix fichiers explicitement listés sont montés en lecture seule, avec le
binaire Node, les bibliothèques nécessaires et des pseudo-systèmes et un
répertoire temporaire isolés. Le fichier versionné wrangler.jsonc est lu comme donnée et jamais chargé par
Wrangler ; pas de montage du répertoire personnel, de données de production,
de socket hôte ou de secrets ambiants. Le
script ne permet pas de substituer une commande au lot de tests fixé.

Les tests vérifient le refus de la preview actuelle, les contrats
purs du routage conversationnel et les douze tests du service de consultation
ChatGPT sur SQLite en mémoire jetable : identité exacte, cloisonnement des
conversations, expurgation, expiration, concurrence, archivage atomique,
reprise après interruption et refus par défaut. Ils ne contactent ni ChatGPT
ni les services de production. Le programme parent vérifie indépendamment
les dix empreintes SHA-256, le résultat complet sans test ignoré ou annulé,
les trois suites et les indicateurs négatifs de qualification avant
d’accepter le reçu. Aucun DB persisté ou secret n’est monté. Le reçu JSON contient les empreintes des
fichiers effectivement lus, le nombre de tests, le résultat de la vérification
du cloisonnement et les trois autorisations explicitement fausses. La comparaison
des empreintes à un SHA Git exact reste une opération extérieure. Une absence
de permissions noyau, un échec du bac à sable ou une preuve incomplète
produit NO_GO sans repli. Aucun init de Worker, modèle, appel de production,
authentification, DB, navigateur ou Companion n'est lancé.

Un reçu OFFLINE_PREFLIGHT_PASSED prouve seulement ce précontrôle Linux,
pas la sécurité d'une preview, ni le coût d'un modèle, ni une session Windows
réelle. La qualification de l'environnement complet (Worker, D1 isolée,
identifiants de test, réseau et Companion, MAX2/MAX3 désactivés) et les six
scénarios physiques restent obligatoires. Ne pas utiliser la sandbox de test
comme un second chemin de déploiement.
