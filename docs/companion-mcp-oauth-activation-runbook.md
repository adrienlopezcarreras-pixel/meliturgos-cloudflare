# MEL COMPANION MCP — OAuth activation runbook

**Not an activation record.** Keep `COMPANION_MCP_HTTP_ENABLED` disabled until every gate below passes. No Windows reinstall is part of this runbook.

## 1. Provision the Cloudflare authorization Worker

Use the dedicated `mel-companion-auth` Worker implemented with `@cloudflare/workers-oauth-provider` 1.2.4. Create a new Cloudflare KV namespace and replace the `OAUTH_KV` placeholder in `wrangler.companion-auth.jsonc`. Create a dedicated GitHub OAuth App with the callback URL exactly:

`https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback`

The upstream GitHub flow verifies the configured immutable numeric GitHub user ID and uses authorization-code exchange with PKCE S256. It must not request repository permissions for the `GET /user` identity check.

## 2. Configure the Workers and private binding

On the auth Worker, configure these public Wrangler variables with real values:

- `GITHUB_OAUTH_CLIENT_ID`
- `GITHUB_OWNER_USER_ID`
- `GITHUB_OAUTH_REDIRECT_URI`

Store only `GITHUB_OAUTH_CLIENT_SECRET` as a Cloudflare Worker secret. Never commit or log it.

On the MEL resource Worker, configure the private `AUTH_SERVER` Service Binding targeting `mel-companion-auth`, plus the exact `MCP_RESOURCE_URL`, `MCP_OAUTH_ISSUER`, `MCP_OAUTH_OWNER_SUB`, and `MCP_OAUTH_VALIDATION_MODE=service-binding`. The binding belongs on MEL, not on the authorization Worker. Token validation is performed with `AUTH_SERVER.validateToken(resource, token)`; do not configure the new flow using the legacy RFC 7662 introspection client ID, secret, or URL.

Keep `GITHUB_OAUTH_ENABLED` and `COMPANION_MCP_HTTP_ENABLED` disabled until staging acceptance has passed. Preserve the existing production native signed-proposal release setting; keep `COMPANION_SIGNED_PROPOSALS_ENABLED=false` in preview.

## 3. Non-destructive checks

1. Confirm HTTPS issuer discovery and its authorization/token endpoints using the actual issuer.
2. Confirm that `MCP_RESOURCE_URL` matches the deployed Worker origin and MCP path.
3. With a staging route and no token, expect HTTP 401 with a `WWW-Authenticate` header pointing to protected-resource metadata. If the route is not configured, expect HTTP 503 rather than a public MCP endpoint.
4. Fetch `/.well-known/oauth-protected-resource/mcp` and check the resource and issuer against the intended values.
5. Test a valid **status-only** token: status may be read, but `mel_companion_propose` must be refused.
6. Test a token with both scopes and matching subject, audience, issuer, expiry: the proposal tool may become available; this does **not** authorize immediate native input.
7. Confirm expired, future-dated, revoked, wrong-subject, wrong-audience, and wrong-issuer tokens are rejected.
8. Verify D1 queue bindings, signing keys, replay protection, owner consent, session presence, and the Windows COMPANION native confirmation path.

## 4. Controlled enablement

Only after these checks pass, enable `COMPANION_MCP_HTTP_ENABLED=true` in the intended environment. Enable signed proposals only after the native relay and owner consent are independently verified. Register the actual HTTPS MCP URL in ChatGPT's connector settings and complete OAuth consent there.

Start with status. Then submit one harmless, explicitly approved native action and independently observe the Windows result. A queued proposal or signed receipt alone is **not** proof of a real click.

## 5. Immediate rollback

Disable `COMPANION_MCP_HTTP_ENABLED` first. Disable `COMPANION_SIGNED_PROPOSALS_ENABLED` if the signed queue is suspect. Preserve existing `/api/computer/v1/*` and the installed VIA/COMPANION binaries.



## Updated Cloudflare split-Worker implementation — 23 November 2026

This section supersedes the RFC 7662 introspection setup in sections 1–2 above for PR #3267.

- Authorization Worker: `mel-companion-auth`, source `src/companion-auth/index.js`, with dedicated `OAUTH_KV`.
- MEL resource Worker: owns the private `AUTH_SERVER` Service Binding targeting `mel-companion-auth`.
- Token validation: MEL calls `AUTH_SERVER.validateToken(MCP_RESOURCE_URL, token)`. The configured mode is `MCP_OAUTH_VALIDATION_MODE=service-binding`; do not supply legacy introspection URL/client-secret settings for this path.
- Subject: `MCP_OAUTH_OWNER_SUB=github%3A325292704`, aligned with the auth Worker's immutable numeric GitHub owner identity.
- Public Wrangler variables on the auth Worker: `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OWNER_USER_ID`, and the exact `GITHUB_OAUTH_REDIRECT_URI`.
- Cloudflare secret: `GITHUB_OAUTH_CLIENT_SECRET` only.

Current blockers before any deployment: replace the KV namespace placeholder, provision the GitHub OAuth App Client ID and matching Cloudflare secret, pass OAuth bootstrap CI and Wrangler dry-run, then complete browser-bound staging OAuth and resource-token tests. Keep all activation flags off until those checks pass. No staging deployment or Windows click is currently confirmed.


The native signed-proposal flag is not the same as the new MCP HTTP route. The synchronized `main` configuration already enables the native proposal capability in production under local consent, fresh heartbeat, STOP/revocation, per-device signing and one-use authorization checks. Do not disable or rewrite that existing policy merely to keep this new OAuth/MCP route closed. The new external entrypoint remains gated by `COMPANION_MCP_HTTP_ENABLED=false` until staging approval.


## PowerShell scope 0.4.0 — staged discovery gate

The normal desktop MCP 0.3.0 remains operational independently of the PowerShell scope. The PowerShell code requires an independent consent, verified primary OAuth subject, exact Broker owner, exact PC grant and local PowerShell opt-in. The committed defaults remain disabled for PowerShell; do not infer runtime flags or secrets from checked-in placeholders.

Run the read-only discovery probe against production, before and after each independently approved configuration change:

```sh
node scripts/check-companion-powershell-discovery.mjs disabled
node scripts/check-companion-powershell-discovery.mjs auth-only
node scripts/check-companion-powershell-discovery.mjs enabled
```

These modes correspond respectively to neither Worker advertising the scope, only the authorization Worker advertising it, and both Workers advertising it. Run only the mode matching the intended stage. The probe checks exact resource, issuer and scope consistency, refuses redirects, bounds each request, and emits no credentials. It does not configure or deploy either Worker. A successful enabled discovery is **not** authenticated tool availability or command execution proof.

After enabled discovery, renew explicit OAuth consent for the distinct PowerShell scope. Verify authenticated MCP inventory 0.4.0, exact device grant, local opt-in, a harmless diagnostic command and its correlated result. Verify denial after grant revocation and no duplicate execution. For rollback, disable the resource PowerShell flag first, then the authorization Worker PowerShell flag; rerun the disabled probe, preserving existing desktop and status access. Do not edit the owner mapping, secrets or local permissions to force a successful probe.


## Code-only authorization Worker release (PowerShell still disabled)

Production preflight #1507 (46912765866) proved the existing settings, KV binding, secret presence, disabled discovery and dry-run compilation. This is not a publication receipt.

After the publication change itself passes CI, the repository owner may manually dispatch the canonical deploy-cloudflare-release workflow on main, with release_branch=main, expected_sha equal to the exact selected main commit, approval=AUTH_REFRESH_APPROVED, companion_auth_publish=true, and all other boolean inputs false (including companion_auth_refresh). Leave the owner release plan ID empty. Never reuse an earlier SHA or a generic MEL release approval.

This mode repeats the live preflight, uses Wrangler version upload with the existing KV and retained variables, validates the structured version-upload receipt for mel-companion-auth, checks the serving baseline again, then promotes only that exact version. It verifies active version, compatible bindings and disabled PowerShell discovery. If verification fails, it attempts rollback only when the serving version is the candidate just promoted; an unknown or concurrent version must be reviewed manually. Cancellation, runner termination or an unavailable Cloudflare API can prevent automatic recovery: inspect the deployment before retrying. No token, secret value or temporary configuration is published as an artifact.

A successful publication is not proof of an authenticated MCP session. Recheck existing status/control via Companion; keep the two independent PowerShell flags disabled until a separately reviewed activation and explicit consent. No generic MEL deployment is performed by this mode.


## Stage 1: advertise the separate PowerShell scope on the issuer only

Prerequisite: successful code-only authorization Worker release #1511 (46938511283), with both PowerShell flags disabled. After the stage change passes its own CI, the repository owner can dispatch the canonical workflow on main using the exact current main SHA, release_branch=main, approval=AUTH_POWERSHELL_SCOPE_APPROVED and companion_auth_scope_stage=true. Leave every other boolean input false and the owner release plan ID empty. This is a separate production approval, not approval of any Windows command or device grant.

The pipeline repeats the disabled-state preflight and requires the existing desktop control scope to remain advertised by both endpoints. It uploads an issuer version with the existing KV and OAuth bindings and the explicit PowerShell flag true; it promotes only the exact candidate after checking for drift. Success requires issuer-only discovery: PowerShell advertised at the issuer but absent at the MEL resource, with the original status/control scopes preserved. A failed verification attempts conditional rollback and verifies the previous disabled state; interruption or API outage still requires manual review. This workflow does not modify the resource Worker, its owner mapping, local opt-in, Broker grants, or existing OAuth tokens. Do not treat issuer metadata as proof of consent or execution.

Before a later, independently approved resource-side activation, verify the live subject and Broker owner mapping against the intended owner, the exact resource and service binding, the resource version, and local grant readiness. After both sides are enabled, require a new explicit PowerShell OAuth consent and correlated harmless execution evidence; do not broaden existing grants or synthesize tokens.


## Stage 2 prerequisite — read-only resource baseline

After stage 1 is verified in production, use scripts/check-companion-resource-stage.mjs in an authorized environment with Cloudflare read access. Supply EXPECTED_DEPLOYED_SHA (the actual intended serving MEL commit, not simply latest main), EXPECTED_OAUTH_SUBJECT, EXPECTED_MEL_ACTOR and EXPECTED_BROKER_OWNER from independently verified owner configuration. Do not copy secret values or derive approvals from observed variables. The script checks stable versions, the exact resource/issuer, the private service binding, current owner identities, existing desktop access, disabled resource PowerShell flag and issuer-only discovery. It refuses incompatible existing PowerShell mappings and reports changes detected during observation. The JSON result is limited to sanitized version/SHA evidence and explicit false activation/grant indicators. This is a read-only observation, not an atomic deployment lock, not a local device grant proof and not approval for any release. A separate authorized resource activation must repeat these checks immediately before mutation and independently verify the authenticated owner, consent, exact device grant and rollback strategy.


### Optional candidate inspection (still read-only)

The owner-only `companion-resource-stage-readonly.yml` workflow accepts the optional `expected_candidate_version` input. Leave it empty for the normal baseline observation; otherwise supply the exact inactive Cloudflare version UUID. The workflow retains its dedicated read-only credential and exact canonical main/serving SHA/identity gates. The script compares the candidate bindings to the serving baseline and rechecks both live versions. No deployment, secret replacement, grant or OAuth consent is performed. A matching binding delta does not prove code identity or unchanged secret values; those are independent prerequisites for a future approved promotion. Do not retry by weakening these checks.


## Maintenance when discovery is not disabled

A successful merge or OAuth CI run does not publish the separate authorization Worker. The ordinary main release may skip it intentionally. If the code-only refresh dry-run fails with `AUTH_POWERSHELL_SCOPE_MISMATCH`, the current discovery state is incompatible with the independently approved disabled-baseline release mode. Observe it using `node scripts/check-companion-powershell-discovery.mjs --observe` (public metadata only). This is not authorization, consent, or execution evidence.

Do not repeatedly dispatch the blocked release, change a secret to satisfy discovery, or treat an observed state as approval. A code-only maintenance release currently requires the documented rollback to the disabled baseline, separately authorized and performed by the owner, followed by the existing dry-run and exact-SHA publication procedure. If rollback is not acceptable, stop publication and obtain a separately reviewed maintenance design; do not weaken the existing release gate. Preserve the existing status/control connection and Windows binaries. No restoration or activation of additional scopes is implicit in a maintenance release.

For GitHub code-exchange failures, the redacted diagnostic in PR #3903 is present on main but cannot be assumed live until a new authorization Worker version is verified. Once published, consult the fixed diagnostic labels only, not callback URLs, authorization codes, token responses, or secrets. An OAuth callback HTTP redirect is not proof of successful authentication.

## Recette unique du propriétaire après revue indépendante

1. Vérifier la CI du SHA fusionné sur main, conserver les deux versions actives et tester le statut de la connexion existante. Utiliser une inscription OAuth de test distincte pour préserver les autorisations existantes du même client. Exécuter `node scripts/check-companion-powershell-discovery.mjs --observe`. Exiger `disabled` pour commencer.
2. Dans Actions, utiliser `deploy-cloudflare-release` sur main, `release_branch=main`, `expected_sha` égal au SHA complet approuvé, sans plan et avec une seule option active par lancement. Pour publier le code OAuth seul, sélectionner `companion_auth_publish` et `approval=AUTH_REFRESH_APPROVED`. Vérifier le reçu de version, la découverte disabled, une nouvelle connexion GitHub propriétaire et les cinq outils existants. Si Wrangler signale un conflit, interrompre et réconcilier la configuration distante avec la version approuvée. Garder le mode strict. En cas de refus GitHub, conserver uniquement le motif borné de companion_oauth_exchange.
3. Après ce succès, relancer avec seulement `companion_auth_scope_stage` et `approval=AUTH_POWERSHELL_SCOPE_APPROVED`. Exiger `auth-only`. Suivre Stage 2 ci-dessus pour la vérification indépendante de la ressource et du candidat. Le workflow de lecture ne promeut rien. Bloquer la promotion tant que le propriétaire n’a pas approuvé la version exacte, les identités, le retour arrière et la publication distincte de la ressource. Exiger ensuite `enabled` et le maintien du contrôle bureau.
4. Sur le PC de test, vérifier l’arrêt d’urgence, activer localement PowerShell et accorder via le Broker une durée courte pour ce seul appareil. Dans la connexion officielle de test, demander explicitement companion:status et companion:powershell. Vérifier d’abord le refus, puis ouvrir une nouvelle demande et choisir « Authorize PowerShell and continue to GitHub ». Si le client ne demande pas le scope, arrêter. Actualiser les outils et vérifier exec et wait avec tools/list. Conserver les confirmations ChatGPT.
5. Avec accord du propriétaire, soumettre une fois `Write-Output 'MEL-TEST'` par mel_companion_powershell_exec avec une clé unique. Consulter mel_companion_powershell_wait avec le même computer_id et cette clé comme request_key. Vérifier la corrélation de la commande, la sortie MEL-TEST et le code 0 côté PC. En cas de doute, consulter uniquement wait. Révoquer le grant, retirer le consentement de test, désactiver l’option locale et vérifier le refus. Si régression, suspendre les essais et restaurer les versions approuvées dans l’ordre ressource puis émetteur après contrôle de la version active. Ne jamais écraser une publication concurrente.

### Conflit Wrangler lors de la publication OAuth

Le run 49142550229 a arrêté la publication avant promotion. Pour une dernière modification depuis le Dashboard, la publication conserve les paramètres de prévisualisation et d’observabilité reconnus. Elle relit ces paramètres avant promotion et refuse toute dérive. Les autres paramètres restent soumis à la comparaison stricte de Wrangler. Le reçu de compilation seul ne valide pas cette comparaison distante.

En cas de `AUTH_SCRIPT_API_CONFLICT`, identifier l’auteur et la version du dernier envoi par API avant toute réconciliation. Pour `AUTH_WRANGLER_UPLOAD_DASHBOARD_CONFLICT`, comparer dans le compte Cloudflare les routes, les variables, les liaisons et les paramètres du Worker avec la configuration approuvée. Pour `AUTH_OBSERVABILITY_UNSUPPORTED`, faire examiner le schéma concerné sans exporter de valeurs. Ne pas désactiver le mode strict. Toute nouvelle révision requiert une nouvelle approbation du SHA.

Après le run 1599, le précontrôle lit les options du même environnement que Wrangler. Il reprend la limite CPU et le placement intelligent déjà actifs, ainsi que les valeurs booléennes existantes de COMPANION_MCP_HTTP_ENABLED et COMPANION_MCP_DESKTOP_ENABLED sur la version immuable. Il ne crée aucun de ces deux réglages si celui-ci est absent. Le suffixe de DASHBOARD_CONFLICT indique les rubriques reconnues dans le diff, qui peuvent inclure du contexte. Examiner ces rubriques dans le Dashboard sans exporter le diff ou les secrets. Ne jamais copier automatiquement de routes, de consommateurs de journaux ni de variables inconnues.

### Publication stricte après le run 1601

Le modèle de préparation reste limité aux variables connues. Pour la publication seule, la référence est la version immuable servant 100 % du trafic. Le script compare les noms et valeurs des variables de type plain_text de cette version avec les liaisons de l’environnement Dashboard avant envoi. Il préserve les chaînes à l’identique, y compris les indicateurs représentés par du texte. Il n’ajoute pas de variable PowerShell absente lors d’une publication de code seul. Aucune valeur secret_text n’entre dans le manifeste. La configuration complète et les journaux Wrangler restent dans un répertoire temporaire privé supprimé en fin de traitement.

En cas de AUTH_DASHBOARD_VARIABLE_DRIFT, vérifier si une version non promue ou une modification concurrente existe. En cas de AUTH_SENSITIVE_PLAINTEXT_REVIEW, examiner localement les variables pouvant contenir des identifiants. Ne pas exporter les valeurs. Seule une nouvelle approbation indépendante peut autoriser un changement de configuration. Le mode strict, les contrôles du candidat, la vérification après promotion et le retour arrière restent actifs.

Après le run 1602, comparer le même environnement avant et après envoi, y compris si la source passe du Dashboard à Wrangler. Un changement de source seul ne prouve aucune dérive de configuration. Un changement d’environnement, de prévisualisation, de journalisation, de placement ou de limite CPU bloque toujours la promotion. Une édition par API reste bloquante. Ne pas promouvoir manuellement le candidat non activé du run 1602.

### Vérification du transport GitHub dans Workers

Après npm ci, exécuter `node --test tests/companion-auth-github-workerd.test.mjs`. Le test utilise le fetch natif de workerd et un service sortant simulé. Workers rejette le mode de redirection error avant tout appel réseau. Pour les deux requêtes GitHub, conserver le mode manual et accepter uniquement HTTP 200 sans redirection. Vérifier le refus des redirections sur les deux endpoints.

Après publication, confirmer une nouvelle connexion dans le client officiel et une lecture authentifiée du statut. Pour le diagnostic, relever uniquement l’heure, la version du Worker et le motif fixe companion_oauth_exchange ou companion_oauth_callback. Ne pas partager les URL, les paramètres de requête ou les événements complets.

### Maintien du scope pendant les publications MEL ordinaires

Laisser la variable GitHub Actions EXPECTED_COMPANION_POWERSHELL absente ou à false pendant la phase où seul le serveur OAuth annonce le scope. Cette variable exprime un état attendu et ne crée aucun droit. Seul le propriétaire peut décider de passer à true après activation indépendante et vérification des deux serveurs. Suspendre les publications ordinaires pendant cette transition. En cas de retour arrière coordonné, rétablir false avant de reprendre les publications ordinaires.

En mode true, le workflow exige le contrôle du bureau et vérifie avant et après publication la découverte sur les deux serveurs et le refus HTTP 401 sans jeton. Pour valider la connexion, renouveler ensuite le consentement explicite dans le client officiel, vérifier la présence de mel_companion_powershell_exec et mel_companion_powershell_wait dans tools/list et confirmer que la connexion antérieure sans ce scope ne les reçoit pas. Si la découverte reste limitée à status et control, conserver la connexion existante et interrompre la validation.

### Connexion existante avec statut et contrôle, sans PowerShell

Après publication du Worker MEL, actualiser les outils sans supprimer la connexion. Sur une ressource configurée, le propriétaire disposant du contrôle peut demander explicitement le consentement avec mel_companion_request_powershell_consent. Cette action ne prend aucune commande. Elle renvoie une demande OAuth au client. Elle ne modifie aucun jeton et ne crée aucune permission locale.

Valider en environnement de test que le client ouvre une page mentionnant PowerShell et que le refus laisse la connexion initiale fonctionnelle. Si le client ignore la demande ou si la page omet PowerShell, arrêter le test. Ne jamais copier une URL OAuth ou un jeton. Après accord, vérifier le scope enregistré par le client et les deux noms d’outils renvoyés par le serveur. Vérifier séparément les permissions locales et le Broker. Une simple actualisation de la liste ne prouve aucun consentement.
