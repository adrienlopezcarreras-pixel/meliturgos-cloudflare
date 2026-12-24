# Copilot Cloud — authentification Companion MCP

**Statut : code à qualifier et déployer après revue ; aucune connexion Copilot réelle
n'est établie par cette PR.** ChatGPT conserve son OAuth et ses identifiants.
Copilot reçoit un jeton distinct, limité côté serveur à `mel_companion_status`.
Une lecture heartbeat `mel_observe` peut être activée séparément avec un flag et
des grants D1 exact-PC/SHA ; elle est désactivée par défaut. L'accès de base est
désactivé tant que la configuration dédiée n'est pas installée et activée. Le
jeton expire, est lié à l'URL exacte et peut être révoqué ; seul son
empreinte SHA-256 est stockée côté Worker. Le journal d'authentification contient
uniquement l'événement et `accepted`/`denied`, jamais le jeton.

GitHub indique que Copilot Cloud ne prend pas en charge l'OAuth des serveurs MCP
distants et que les secrets `COPILOT_MCP_` doivent être des secrets **Agents** :
[configuration MCP](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers),
[secrets Agents](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/configure-secrets-and-variables).

## Préparation et autorisations

- Qualifier la PR, faire relire les changements et obtenir une CI verte sur le
  SHA exact avant toute installation en production. Respecter les gates Council,
  release et la directive `docs/WORKERS_AI_DEPRECATION_20261106.md` ; aucune
  autorisation de relancer MAX ne découle de cette procédure.
- Adrien doit être administrateur du dépôt, pouvoir modifier les secrets Actions
  et Agents et autoriser la release Cloudflare canonique. Sur une machine de
  confiance, installer Node.js et `gh`, s'authentifier avec `gh auth login`,
  puis vérifier `gh auth status`. Vérifier les permissions effectives sans
  afficher les secrets. Utiliser le checkout du SHA de la PR approuvé.
- Ne pas exécuter cette procédure dans un terminal partagé, un job non fiable,
  un journal enregistré, une conversation ou un commentaire. Ne pas activer
  de trace HTTP ou de débogage susceptible d'enregistrer les en-têtes.

## Création et installation

Sur la machine de confiance, à la racine du checkout approuvé :

```sh
node scripts/provision-copilot-mcp.mjs create --owner-approved 24
```

Le nombre est la durée en heures, entre 1 et 168, comptée **dès la création**.
Le script génère 32 octets aléatoires, ne montre pas le jeton et transmet par
stdin : le secret Agents **`COPILOT_MCP_AUTHORIZATION`** (valeur complète
`Bearer …`) et le secret Actions **`COPILOT_MCP_CREDENTIAL`** (empreinte,
audience, expiration, état et scope). Il ne crée aucun fichier de jeton. Si
une étape échoue, l'état peut être partiel : relancer la commande entière
génère un nouveau jeton ; ne jamais reprendre une seule moitié.

Emplacements GitHub : dépôt → **Settings → Secrets and variables → Agents →
Secrets** pour `COPILOT_MCP_AUTHORIZATION`, et **Settings → Secrets and
variables → Actions → Secrets** pour `COPILOT_MCP_CREDENTIAL`. Le nom du secret
du Worker Cloudflare est également **`COPILOT_MCP_CREDENTIAL`**.

Le secret Actions n'active rien à lui seul. Après validation et autorisation
explicite, la release Cloudflare canonique, déclenchée manuellement par le
propriétaire avec `DEPLOY_APPROVED`, installe ce secret dans le Worker avec le
SHA exact qualifié. Les autres releases préservent la valeur existante ; une
valeur absente ne la supprime pas. Ne pas utiliser une mutation Cloudflare
parallèle ni désactiver les protections existantes. La procédure ne modifie
aucun secret ou identifiant OAuth ChatGPT.

Dans **Settings → Copilot → MCP servers**, ajouter le serveur suivant à l'objet
`mcpServers` existant, sans écraser les autres serveurs :

```json
{
  "mcpServers": {
    "mel-companion-production": {
      "type": "http",
      "url": "https://meliturgos.adrien-lopezcarreras.workers.dev/mcp",
      "headers": {
        "Authorization": "$COPILOT_MCP_AUTHORIZATION"
      },
      "tools": ["mel_companion_status"]
    }
  }
}
```

Enregistrer, puis démarrer une **nouvelle session** Copilot. La liste GitHub est
une défense supplémentaire ; le Worker refuse lui-même les autres outils.
Les secrets Actions et Agents sont de types distincts : un secret Actions seul
ne fournit pas l'en-tête à Copilot.

## Qualification réelle

1. Confirmer la release et la CI du SHA exact, ainsi que l'installation du
   binding côté Worker, sans lire sa valeur.
2. Dans une nouvelle session Copilot Cloud, vérifier que
   `mel-companion-production` est connecté, puis appeler réellement
   `mel_companion_status`. Conserver uniquement le résultat non sensible et les
   identifiants de run/SHA ; une configuration enregistrée ne prouve pas l'appel.
3. Vérifier qu'un jeton absent, invalide ou expiré est refusé et que les appels
   directs aux outils desktop, PowerShell et CapabilityBus sont refusés. Vérifier
   séparément que ChatGPT OAuth fonctionne toujours. Ne pas exposer d'en-têtes.
4. Si l'authentification échoue, examiner les diagnostics MCP et l'événement
   `companion_mcp_copilot_auth` sans enregistrer de jeton. Aucun succès live
   ne doit être déduit des seuls tests locaux.

## Révocation et renouvellement

```sh
node scripts/provision-copilot-mcp.mjs revoke --owner-approved
```

Cette commande remplace le secret Agents par une valeur inutilisable et prépare
un enregistrement révoqué dans le secret Actions. **La révocation côté Worker
ne prend effet qu'après une nouvelle release canonique manuelle approuvée** :
les sessions existantes peuvent conserver l'ancien jeton jusque-là. À défaut,
attendre son expiration ; ne pas prétendre à une révocation immédiate. Vérifier
ensuite le refus du jeton révoqué et la continuité OAuth ChatGPT. En cas de
compromission, traiter l'incident selon les contrôles de production existants.

Pour renouveler, relancer la commande `create` avec la durée souhaitée, puis
qualifier et publier une nouvelle release approuvée. Le remplacement de
l'empreinte révoque l'ancien jeton une fois cette release effective ; rouvrir
une session et refaire le test réel. Une rotation peut interrompre les sessions
existantes.

### Rotation D1 sans release

Après une release approuvée qui active
`COPILOT_MCP_D1_CREDENTIALS_ENABLED=true`, le propriétaire primaire peut
renouveler l'identifiant D1 du statut sans nouvelle release. Sur une machine de
confiance, injecter l'en-tête Basic du Broker dans
`MEL_PERMISSION_BROKER_AUTHORIZATION` depuis le gestionnaire de secrets local,
puis exécuter :

```sh
node scripts/renew-copilot-agents-secret.mjs --owner-approved 24
```

Le script pré-vérifie l'accès `gh` aux secrets Agents, appelle le endpoint D1
fixe en HTTPS avec redirections refusées, puis transmet le jeton directement
sur stdin à `gh secret set`. Il n'affiche jamais le jeton, ne le met pas en
fichier et ne transmet pas les identifiants du Broker au processus `gh`. La
durée est de 1 à 720 heures. La réponse D1 est `no-store`; le Worker conserve
uniquement l'empreinte et révoque transactionnellement l'ancien identifiant D1
du propriétaire.

La rotation D1 n'affecte ni OAuth ChatGPT ni l'identifiant statique historique
`COPILOT_MCP_CREDENTIAL`. Si l'écriture GitHub échoue après la rotation, l'ancien
identifiant D1 est déjà révoqué ; corriger l'accès Agents et relancer une
rotation complète. Le script ne tente pas de restaurer un jeton révoqué et ne
révèle pas le jeton en cas d'erreur. Un identifiant D1 renouvelé reste limité à
`mel_companion_status` et aux sondes explicitement activées et autorisées par
des grants distincts.

## Extension future — non autorisée par cette PR

Après qualification réelle du statut, préparer une PR séparée avec autorisation
explicite du propriétaire et scopes distincts, bornés et révocables pour
`mel_companion_powershell_exec`, `mel_companion_powershell_wait`, `mel_observe`
et `mel_act`. Chaque appel devra être autorisé côté serveur, pas seulement caché
dans `tools/list` : préserver les contrôles Broker, consentement local par
appareil, STOP, propositions signées, anti-rejeu et audit. Qualifier séparément
les refus, l'expiration, la révocation, l'isolation OAuth et le comportement sur
un appareil réel avant tout élargissement de la liste GitHub.

Une première tranche de `mel_observe` peut être qualifiée indépendamment :
quand `COPILOT_MCP_GUARDED_OBSERVE_ENABLED=true`, le serveur peut exposer
uniquement les événements foreground/focus déjà reçus dans le heartbeat
Express. L'autorisation est un grant distinct
`companion:copilot:observe:<SHA_COMPILE>`, lié au PC exact, expirant au plus
tard dans 30 jours et révocable. Elle exige aussi le grant D1 actif
`companion:copilot:credential` lié au `credential_id` Copilot. La révocation
des grants est relue lors de chaque appel et dans la requête D1 qui lit le
heartbeat ; STOP et l'accès distant désactivé refusent la lecture. Le SHA vient
du pin compilé `MEL_DEPLOYED_GIT_SHA`, jamais d'un paramètre ou d'une variable
de requête.

Cette tranche ne met pas en file d'observation et ne renvoie ni contenu de
fenêtre/UIA, ni titre, ni capture d'écran. Elle ne donne aucun droit `mel_act`,
PowerShell ou `mel_await`; le jeton Copilot ne peut pas emprunter `companion:control`
ni le scope OAuth PowerShell. Le flag reste absent/désactivé par défaut. Les
tests locaux ne qualifient pas le PC physique : seule cette recette indépendante
peut établir sa qualification. Les autres capacités de la liste cible restent
non implémentées ou non autorisées.
