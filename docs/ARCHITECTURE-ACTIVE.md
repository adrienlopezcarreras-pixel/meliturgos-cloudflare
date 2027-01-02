# Gen2 — architecture active (source of truth)

Entrypoint configured in `wrangler.jsonc`: `src/visual-final-entry.js`. The earlier `src/index.js` chain is not the configured deploy entrypoint. Verify actual imports and routes separately before describing their runtime status.
`/` and `/mvp` are served by `src/pages/mvp-interface-v3.js`; validated contract: 401 without auth, 200 HTML with auth. `worker.js` is a compatibility dependency for APIs still being extracted, never an entrypoint or primary UI. `src/pages/index.html` and old routers are `LEGACY_DO_NOT_USE`.

Ports use `src/core/contracts.js`: `method(input, context)`, fail-closed `NOT_IMPLEMENTED` without an injected adapter. D1 is `DB`; binaries are R2 `MEDIA_BUCKET`; AI is injected and mockable. Existing tables are reused; `migrations/0004_gen2_foundations.sql` is ADD-ONLY and was not applied to production.

| System | Canonical file / contract | Implementation and test | State |
|---|---|---|---|
| Core | `src/core/contracts.js`, `src/core/http.js`, `src/core/errors.js`, `src/core/orchestrator/context-builder.js`, `gen2-runtime.js` | `tests/integration/gen2-flow.test.mjs`, contracts | PARTIAL |
| Identity/Auth | `src/identity/identity.js`, `src/core/security.js` | identity + MVP tests | WORKING (Basic auth) |
| Conversation/Archive/Sync | `src/conversations/conversation-service.js`, message/archive/sync facades | route + MVP + MEL tests | WORKING_INTEGRATED (chat path) |
| Memory | `src/memory/memory-service.js`, `worker.js:toolContext` | MEL + phase3 tests | WORKING_INTEGRATED (legacy persistence adapter) |
| Knowledge Graph/Timeline | `src/memory/knowledge-graph.js`, `timeline.js` | contract test | SCAFFOLDED |
| RAG | `src/search/rag-service.js`, `src/core/orchestrator/conversation-context.js` | MEL + phase6 tests | WORKING_INTEGRATED (lexical) |
| Model Registry/Router/Fallback | `src/models/ModelRegistry.js`, `ModelRouter.js`, `fallback.js`; `worker.js:askAI` | MEL + phase4/5 + contracts | WORKING_INTEGRATED (mock AI) |
| Capability Bus | `src/capabilities/capability-bus.js`, `src/capabilities/default-bus.js` | MEL + contract tests | WORKING_INTEGRATED (echo only) |
| Plugins | `src/plugins/sdk.js`, validator/registry/loader facades, lifecycle | contract test | SCAFFOLDED |
| Modules/Module Lab | `src/modules/`, `src/core/orchestrator/gen2-runtime.js`, lifecycle | MEL + module/contract tests | WORKING_MOCK_ONLY; `moduleLab.prove` requiert un chargeur serveur de preuves exactes (tests, sandbox, sécurité et activation), non configuré par défaut |
| Connectors | `src/connectors/sdk.js`, registry, connection runner, provider adapters | `scripts/test-connections.mjs`, connector tests | SCAFFOLDED; OAuth BLOCKED_EXTERNAL |
| Media | `src/media/media-service.js`, `media-generation-service.js` | existing media tests | PARTIAL; R2/auth dependent |
| Professor/Teachers | `src/professor/`, `src/teachers/teacher-interface.js` | professor + contract tests | PARTIAL |
| Agents/Automations | `src/agents/`, `src/automations/`; runtime proof in `gen2-runtime.js` | MEL + contract tests | PARTIAL (agent mock; automation isolated) |
| Devices | `src/devices/device-service.js`, conversation sync | phase3/sync tests | PARTIAL |
| Dev Agent/Self Healing | `src/dev/dev-agent.js`, `src/core/lifecycle/self-healing.js` | contract test | SCAFFOLDED; activation human-gated |
| Evaluation | `src/evaluation/`, model evaluation ports | contract test | SCAFFOLDED |
| Security | `src/security/permissions.js`, `validation.js`, core security | contract/security tests | PARTIAL |
| Audit/Backup | `src/audit/`, `src/backup/` | existing audit + contract tests | SCAFFOLDED |
| API | `src/api/routes/conversations.js`, `src/router.js`, legacy delegation | route/MVP tests | PARTIAL |
| UI/PWA | `src/pages/mvp-interface-v3.js`; manifest route in worker | MVP/UI/PWA tests | PARTIAL |

Connector status is never `CONNECTED` without a successful real probe. Secrets are environment names only. No secret values are documented or committed.

## Configuration et responsabilités

- `wrangler.jsonc` déclare le point d'entrée, les bindings, les variables non secrètes et les noms de secrets requis du Worker. Les secrets eux-mêmes sont provisionnés hors du dépôt. Les workflows de release portent leurs propres paramètres et secrets ; cette déclaration ne prouve pas l'état effectivement servi en production.
- `src/core/config.js` contient des valeurs par défaut et la version de schéma, pas un registre exhaustif. Les connecteurs et capacités peuvent avoir leur propre configuration persistée ou leurs propres variables. Avant une modification, inventorier les consommateurs, les environnements et les précédences concernés : la configuration n'est pas entièrement centralisée aujourd'hui.
- Le propriétaire décide des changements d'accès et de leur révocation. L'opérateur de release vérifie les bindings et secrets attendus, la qualification du SHA exact et les preuves après déploiement. Chaque route ou capacité valide ses propres entrées et permissions ; le validateur `src/security/validation.js` n'est qu'un sous-ensemble de schéma, pas une protection universelle.

### Cycle de rotation

1. Identifier le secret, ses consommateurs, son fournisseur et les données déjà chiffrées ; ne jamais relever sa valeur dans un ticket, un journal ou un test.
2. Préparer avec le propriétaire un plan propre au fournisseur, avec contrôle d'accès, continuité, retour arrière et révocation. Vérifier en environnement isolé les lectures et écritures concernées avant toute modification de production.
3. Vérifier le service et les accès autorisés après changement, révoquer l'ancien accès seulement lorsque les dépendances et la récupération sont confirmées, puis consigner l'identifiant de version et les preuves sans valeur secrète.

La rotation de la clé de sauvegarde nécessite un plan de récupération spécifique : `src/backup/encrypted-backup-storage.js` refuse une enveloppe dont l'identifiant de clé diffère. `src/connectors/d1-oauth-vault.js` peut aussi dériver la clé OAuth de cette racine et refuse un identifiant incompatible. Ne pas supposer qu'un remplacement de secret migre automatiquement les sauvegardes ou les connexions existantes ; conserver une récupération vérifiée avant toute révocation.

Pour les modèles et les déploiements, appliquer aussi `docs/WORKERS_AI_DEPRECATION_20261106.md` et les gates de `.agents/DEPLOYMENT_UNICITY.md`. Cette documentation n'autorise ni mutation de production ni changement de l'état MAX.

`teacher.escalation.verify` vérifie uniquement un contrat isolé. Le reçu d'aller-retour externe Teacher reste requis et non raccordé à la preuve courante ; les reçus Council historiques ne le remplacent pas.

La chaîne de développement autonome (MAX) est décrite dans `docs/MEL-AUTONOMY-PIPELINE.md`.
