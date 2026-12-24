# MEL CORE — environnement de qualification isolé (#4402)

Exécute exactement le SHA candidat en local (`wrangler dev --env preview --local`) : D1 locale jetable (le binding `DB` de l'env `preview` n'a pas de `database_id`, donc aucune D1 de production), aucun déploiement, aucun secret de production.

## Prérequis
Windows ou Linux, Node 20+, git, `npm ci --ignore-scripts`. Choisir soi-même un mot de passe jetable (jamais celui de production).
Avertissement : le binding `AI` de Wrangler accède toujours aux ressources distantes Workers AI (usage potentiellement facturé) ; limiter les essais aux six protocoles.

## Démarrage (PowerShell)
```powershell
# SHA à qualifier : le HEAD distant de fix/mel-core-conversation-routing-p0 (522b56438… ; code identique à 196b6f083, docs en plus)
$sha = '<SHA candidat 40 caractères>'
git fetch origin fix/mel-core-conversation-routing-p0
git worktree add "$env:TEMP\mel-qual-$sha" $sha
Set-Location "$env:TEMP\mel-qual-$sha"
npm ci --ignore-scripts
$pw = [Convert]::ToBase64String((1..24 | ForEach-Object { Get-Random -Maximum 256 }))
Set-Content -NoNewline .dev.vars "MELITURGOS_PASSWORD=$pw"   # fichier non suivi
npx wrangler d1 migrations apply DB --env preview --local --persist-to "$env:TEMP\mel-qual-state"
npx wrangler dev --env preview --local --ip 127.0.0.1 --port 8787 --persist-to "$env:TEMP\mel-qual-state"
```

## Variable d'authentification (vérifiée dans le code)
`MELITURGOS_PASSWORD` (lue par `authorized()` dans `src/core/security.js` : « Bearer <MELITURGOS_PASSWORD> » ; et par `src/preview-auth-entry.js`). `MELITURGOS_USER=adrien` et `MEL_RUNTIME_ENV=preview` viennent de `wrangler.jsonc` (env `preview`). La valeur est créée par l'opérateur dans `.dev.vars` (non suivi, jamais commité) ; elle ne doit pas être le secret de production.

## Adresse du chat de test
`http://127.0.0.1:8787/` ; authentification : en-tête `Authorization: Bearer $pw` (le formulaire `/__preview/login` vérifie les identifiants auprès de la production : ne pas l'utiliser).

## Vérification du SHA exécuté
Avant et après les essais :
```powershell
git rev-parse HEAD                 # doit égaler $sha
git status --porcelain             # seul .dev.vars non suivi est toléré
git diff --quiet $sha              # code 0 = arbre identique au SHA
```
Le Worker n'expose pas le SHA (`MEL_DEPLOYED_GIT_SHA` n'est pas défini en local) : la preuve est le répertoire de travail propre exécuté par le processus `wrangler` (`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select CommandLine` doit pointer vers ce répertoire).

## Arrêt et nettoyage
Ctrl+C ; supprimer `$env:TEMP\mel-qual-state` (D1 locale) et le worktree. Aucune écriture distante n'est effectuée par ce procédé, hors appels Workers AI.

Les six essais sont dans `docs/MEL_CORE_OWNER_CHAT_QUALIFICATION.md`. Statut : procédure **non encore exécutée physiquement** ; la migration D1 locale et le démarrage `wrangler dev` ont été vérifiés par l'agent sur le SHA `196b6f083` (migrations appliquées, serveur prêt, redirection de login). Le chat authentifié n'a pas été exercé (création d'un identifiant refusée par le runtime).
