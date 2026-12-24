# Transmission technique — PR #4409

## État de reprise

- Branche : `feat/copilot-companion-permissions-continuation`
- SHA de la dernière implémentation publiée : `ae19ac0ae2329a19e552c1a1d7dc6753e9567e70`
- PR : #4409, toujours en brouillon ; aucune fusion ni release.
- Windows CI du SHA : run `51569686369`, succès. Les tests package/maintenance sont verts ; les jobs de stress du package Companion et de publication signée sont ignorés par le workflow.
- Linux Contracts CI du SHA : run `51569686419`, encore en cours lors de la rédaction.
- Validation locale de l’implémentation : 132 tests Companion MCP/Broker/workerd, `npm run check` (2 348 modules), `git diff --check`.
- Aucun test physique, secret réel, grant de production ou activation de flag n’a été utilisé.

## Capacités et niveau de preuve

| Capacité | État exact |
|---|---|
| Authentification Copilot | Implémentée comme identité distincte, audience exacte, expiration et révocation D1 ; OAuth ChatGPT reste séparé. |
| Sondes PowerShell | Les sondes existantes restent bornées aux commandes de qualification et aux résultats sans sortie brute. Elles ne prouvent pas une exécution générale. |
| `mel_observe` Copilot | **Partielle** : lit seulement les événements foreground/focus déjà signalés par le heartbeat Express. Aucun contenu UIA, titre ou screenshot ; aucun travail n’est mis en file. |
| Grants de heartbeat | Broker/D1, scope et SHA compilé exacts, appareil exact, identité Copilot distincte, durée maximale de 30 jours, révocation/expiration/STOP/remote-access vérifiés lors de la lecture. Flag `COPILOT_MCP_GUARDED_OBSERVE_ENABLED` absent/désactivé par défaut. |
| Observation générale / capture | **Bloquée dans ce passage** : aucun droit Copilot pour fenêtres, contenu UIA ou images. Les contrôles OAuth existants ne sont pas remplacés. |
| `mel_act` Copilot | **Bloquée** : aucun droit de pilotage Copilot n’est activé. L’interface OAuth existante à propositions signées est préservée. |
| PowerShell opérationnel général | **Bloqué** : l’exécuteur actuel partage l’identité Windows Companion et accepte des commandes générales ; la séparation effective des processus descendants et l’inaccessibilité des clés/contrôles locaux ne sont pas prouvées. |
| Signature contrôlée | **Bloquée** : le flux doit rester distinct de PowerShell général, approuvé localement et coordonné avec #4403. Aucune clé privée n’est exportée ou ajoutée au dépôt. |
| Renouvellement Agents | **Partiel** : `scripts/renew-copilot-agents-secret.mjs` renouvelle une identité D1 bornée et met à jour le secret Agents sans afficher le jeton. Il ne révoque pas l’ancien secret statique `COPILOT_MCP_CREDENTIAL`. |
| Autorisations durables | Les grants D1 existants restent bornés et révocables. Il n’existe pas de grant opérationnel Copilot général pour `mel_act`, l’observation complète ou PowerShell général. |

## Fichiers de référence

### Déjà modifiés et publiés

- `src/security/permission-broker.js` — scopes Copilot SHA-liés et exact-device ; le scope observe reste opt-in et non permanent.
- `src/devices/companion-mcp-integration.js` — identité Copilot reliée au Broker pour l’observation bornée ; un jeton Copilot ne reçoit pas les scopes OAuth `companion:control` ou PowerShell.
- `src/devices/companion-mcp-readonly.js` — schéma MCP limité et validation d’appel directe pour le heartbeat, sans élargir l’interface OAuth.
- `src/devices/companion-mcp-control.js` — lecteur heartbeat D1 avec fences de grant, identité, appareil, état STOP et accès distant.
- `tests/companion-mcp-copilot-auth.test.mjs` — tests de fermeture par défaut, exact device/SHA, refus screenshot, STOP et révocation.
- `docs/COPILOT_COMPANION_MCP_AUTH.md` et `docs/COPILOT_COMPANION_GUARDED_QUALIFICATION.md` — limites et procédure.
- `scripts/renew-copilot-agents-secret.mjs` et `tests/renew-copilot-agents-secret.test.mjs` — rotation D1 du secret Agents ; le secret statique historique demeure séparé.

### Points d’entrée pour les chantiers bloqués

- Exécution Windows, admission, claims et résultats : `src/devices/computer-companion-api.js`, `src/devices/computer-agent.js`, `assets/MEL-Computer-Companion.ps1`.
- Pilotage, validation d’applications et chemins UI indirects : `src/devices/companion-mcp-control.js`, `src/devices/companion-universal-pilotage.js`, `src/devices/companion-app-name.js`.
- Signature et vérification existantes : `scripts/sign-windows-release.ps1`, `scripts/verify-windows-release.ps1`, en coordination obligatoire avec #4403.
- Contrats et tests pertinents : `tests/computer-companion-api.test.mjs`, `tests/companion-mcp-readonly.test.mjs`, `tests/companion-mcp-control-session.test.mjs`, `tests/companion-mcp-integration.test.mjs`, `tests/companion-mcp-copilot-workerd.test.mjs`, `tests/security/permission-broker.test.mjs`.

## Blocages et prérequis de reprise

1. **Isolation PowerShell** — ne pas activer les commandes générales avant d’avoir un exécuteur sous une identité Windows dédiée non administrateur, sans accès aux clés de signature, profils/contrôles Companion ou IPC privilégiée. Prouver l’identité restreinte des enfants/petits-enfants et la révocation/STOP à l’admission, avant démarrage et avant restitution. Toute modification du runner natif exige une qualification physique sur PC approuvé.
2. **Pilotage indirect** — avant tout droit `mel_act` Copilot, interdire côté serveur les consoles/interpréteurs et les chemins graphiques équivalents ; les restrictions ne peuvent dépendre uniquement de `tools/list` ou d’une liste d’applications fournie par le client. Préserver les propositions signées, les contrôles locaux, l’anti-rejeu et STOP.
3. **Observation complète** — intégrer une permission distincte, exacte appareil/SHA et révocable aux frontières d’admission et de restitution. La capture doit rester soumise aux contrôles de contenu sensible, à la liaison appareil/commande/R2 et à l’approbation locale. Les tests actuels ne qualifient pas les captures.
4. **Signature** — approbation locale effective pour chaque artefact, certificat autorisé avec clé non exportable, processus de signature distinct et vérification Authenticode/SHA-256. Ne jamais transmettre PFX, mot de passe ou clé privée. La qualification de #4403 ne remplace pas ces preuves.
5. **Renouvellement complet** — décider et approuver séparément le retrait du secret statique legacy. Ne pas supprimer/modifier des secrets GitHub ou Cloudflare depuis cette transmission ; vérifier auparavant le déploiement, les consommateurs et le drainage des versions Worker anciennes.
6. **Qualification et publication** — les nouveaux droits doivent rester désactivés tant que tests exact-SHA, revue, CI, essais non destructifs appareil par appareil et approbation propriétaire ne sont pas acquis. Fusion et déploiement exigent une instruction explicite distincte.

## Reprise vérifiable

```sh
git checkout feat/copilot-companion-permissions-continuation
git rev-parse HEAD
node --test tests/companion-mcp-copilot-auth.test.mjs tests/companion-mcp-readonly.test.mjs tests/companion-mcp-control-session.test.mjs tests/companion-mcp-integration.test.mjs tests/companion-mcp-copilot-workerd.test.mjs tests/security/permission-broker.test.mjs
npm run check
gh run view 51569686419 --json status,conclusion,headSha,jobs
gh run view 51569686369 --json status,conclusion,headSha,jobs
```

Le SHA courant doit être contrôlé avant de réutiliser les résultats CI ci-dessus. Après toute modification de code, refaire les tests concernés et attendre les validations du nouveau SHA ; les résultats de `ae19ac0` ne certifient pas un commit ultérieur.
