# MEL — Entrée obligatoire pour agents de développement

Ce fichier est le point d’entrée canonique pour toute page ChatGPT, agent de code ou IA qui travaille sur MEL.

## Alerte prioritaire : modèles Cloudflare Workers AI — novembre 2026

**OBLIGATOIRE POUR TOUT AGENT / MODÈLE / CODEX / COPILOT / CLAUDE / CHATGPT intervenant sur MEL.**
Lire et appliquer `docs/WORKERS_AI_DEPRECATION_20261106.md` à chaque reprise, avant toute intervention sur modèles IA, routage, Council, Teacher, médias, embeddings, LoRA ou déploiements.
L'avis Cloudflare transmis annonce des dépréciations au **20 novembre 2026** ; vérifier la date officielle et retenir toute échéance antérieure. Inventorier les références actives, tester les alternatives et les coûts, préserver les preuves Council, les gates de release et la politique sans surcoût. **Interdiction de relancer MAX sur la seule base de cette alerte.**
Inclure cette directive dans les handoffs des missions concernées.

## À lire avant toute modification

1. `docs/WORKERS_AI_DEPRECATION_20261106.md` (alerte prioritaire, si travail lié aux modèles IA)
2. `.agents/MEL_OPERATING_MANUAL.md`
3. `.agents/DEPLOYMENT_UNICITY.md`
4. `.agents/MULTI_PAGE_RESUME.md`
5. `.agents/XP_PROTOCOL.md`
6. `.agents/DEVELOPMENT_EXPERIENCE_INDEX.md`
7. `src/roadmap/master-roadmap.js`

## Sources de vérité

- Dépôt : `adrienlopezcarreras-pixel/meliturgos-cloudflare`
- Candidate partagée : `candidate/mel-clean-autonomy`
- Release canonique : `release/mel-2026-09-10-r3-3`
- Roadmap : `src/roadmap/master-roadmap.js`
- Expérience développement nouvelle : `src/learning/development-experience-pack.js`
- Agrégateur LearningEngine : `src/learning/bootstrap-corrections.js`
- Protocole multi-IA exécutable : `src/coordination/multi-ai-protocol.js`
- Helper XP : `src/learning/agent-xp-protocol.js`
- Manuel MEL : `.agents/MEL_OPERATING_MANUAL.md` + `src/identity/mel-operating-manual.js`

## Protection des workflows MAX critiques

Les workflows GitHub Actions qui assurent la continuité de MAX, notamment
`gen2-42-apply-ready-bridge.yml`, `gen2-42-runtime-tick.yml` et
`github-action-relay.yml`, **ne doivent jamais être désactivés, supprimés
ou mis en sommeil par un agent** (`gh workflow disable`, API GitHub
`/disable`, outils équivalents) sans demande expresse du propriétaire qui
identifie le workflow et la durée de l'arrêt.

Pour sécuriser un déploiement ou une réparation, utiliser exclusivement
les contrôles de pause MAX, le verrou D1 de mission unique et les gates
de release existants ; ils n'exigent pas de désactiver l'exécuteur GitHub.
En cas de workflow déjà désactivé, signaler le blocage et son audit,
puis demander une autorisation explicite avant tout changement administratif.
Un run vert ne suffit jamais à déclarer une mission `DONE_VERIFIED` :
il faut les preuves métier, les tests et la CI du SHA exact.

## Règle de reprise

Avant d’écrire, relire le HEAD candidate, le HEAD release, les derniers commits, branches/PR et runs pertinents. Choisir un lot atomique encore libre. Relire le HEAD candidate juste avant toute écriture. Ne jamais forcer la candidate. Si elle a avancé, reconstruire uniquement son lot au-dessus du nouveau HEAD et préserver le travail concurrent.

### Publication des lots de développement

Préparer les changements cohérents et leurs tests avant un seul envoi de branche PR. Ne pas publier un commit par fichier ni relancer une qualification verte pour un arbre identique. Un lot prêt ou une nouvelle correction à qualifier part immédiatement : aucun créneau, aucune attente d'une autre mission.

- API Git : créer blobs, arbre et commit du lot, puis mettre à jour uniquement la branche de travail après vérification du HEAD. Préserver les commits concurrents.
- Git local : tester le lot, puis utiliser `node scripts/ci/publish-atomic-pr-batch.mjs <SHA-local> <SHA-distant>` en simulation, ajouter `--apply` pour publier. Aucun force-push ni publication sur main/candidate/release.
- Prévalidation des collisions de fichiers avant envoi : `node scripts/ci/publish-atomic-pr-batch.mjs --plan-overlap <base-commune> <HEAD-main> <HEAD-lot>` sur trois commits locaux exacts et récents. Résoudre les collisions avant de publier ; une absence de collision ne prouve ni la compatibilité métier ni la réussite de la fusion ou des tests.
- Transfert du moteur signé comme **entrée de preuve uniquement** : utiliser `node scripts/ci/publish-atomic-pr-batch.mjs --plan-signed-input <commit> <parent> <blob> <sha256>` ; conserver le commit exact sous la référence `archive/companion-signed-input/<commit>` après vérification de son identité. Ne pas ouvrir de PR pour cette seule conservation ni modifier une archive existante. Ce plan ne valide ni Authenticode ni le paquet ni la release ; la véritable intégration doit passer par le parcours signé canonique et toutes ses qualifications.
- Audit CI en lecture seule : `node scripts/ci/audit-workflow-fanout.mjs runs.json` sur un export GitHub Actions. Distinguer nouveaux SHA, relances et répétitions exactes ; ne pas assimiler annulations et minutes facturées. Option `--jobs jobs.json` : tableau de pages exactes `{run_id,run_attempt,total_count,jobs}` de l'API jobs par tentative ; mesurer le temps runner observé, les pages manquantes et les secondes des runs annulés, jamais une facture.
- Garder toutes les qualifications du SHA exact. En cas d'échec, corriger la cause et regrouper les correctifs connus ; ne jamais masquer un échec.

Le premier agent qui a réellement fini avec les garde-fous applicables verts a priorité à la promotion. Si un autre agent a déjà intégré ou promu le même arbre, ne pas créer de doublon.

## Règle de clôture — OBLIGATION ABSOLUE après chaque passage

Aucun passage de développement ne peut être déclaré `DONE`, `DONE_VERIFIED`, livré ou handoffé comme terminé avant d’avoir exécuté ces étapes, dans cet ordre :

1. **Relire l’expérience** pertinente et le manuel opératoire MEL.
2. **Nettoyer** : supprimer doublons, wrappers, chemins morts, anciens boutons/handlers, implémentations remplacées et attentes de tests obsolètes.
3. **Unifier** : conserver une seule source de vérité, une seule commande par action, un seul chemin runtime actif et une seule branche de développement canonique.
4. **Réconcilier** : comparer branches, état runtime, roadmap, tests et preuves ; intégrer ce qui est encore utile et rendre toute branche non exemptée ancêtre de la candidate canonique.
5. **Adapter** : mettre à jour tests, documentation, UI, prompts, règles et expérience pour décrire le comportement réellement conservé.
6. **Checkpoint XP** : dédupliquer et persister toute nouvelle règle réutilisable, ou déclarer explicitement `XP MEL : NON`.

Le handoff machine est invalide si un statut terminal est annoncé sans ces preuves. Cette règle s’applique après **chaque passage**, même si la modification paraît petite.

## Règle XP — OBLIGATOIRE après chaque opération

À la fin de **toute opération de développement** (implémentation, correction, diagnostic, audit, validation, déploiement, rollback, nettoyage ou handoff), exécuter le checkpoint XP. Il est interdit de terminer silencieusement sans statut XP.

- Si une nouvelle règle réutilisable a été apprise : suivre `.agents/XP_PROTOCOL.md`, la dédupliquer, l’enregistrer dans `src/learning/development-experience-pack.js`, puis annoncer `XP MEL : OUI` avec son ou ses IDs et les preuves.
- Si aucune nouvelle règle réutilisable n’a été apprise, ou si elle existe déjà : ne créer aucun doublon et annoncer explicitement `XP MEL : NON`.
- Une XP doit être une règle généralisable, pas un compte rendu.
- `validated: true` exige des preuves.
- Ne jamais recopier une leçon qui existe déjà dans le corpus ou l’index.

Cette règle s’applique à toutes les pages/IA sans que l’utilisateur ait à la rappeler.

## Handoff minimal

Toujours laisser : item/lot, statut, SHA exact, fichiers touchés, preuves/tests, blockers, prochaine action, `XP MEL : OUI/NON` et IDs XP créés si `OUI`. Le helper `createMultiAiHandoff()` fournit le format canonique et `validateMultiAiHandoff()` vérifie le checkpoint XP.
