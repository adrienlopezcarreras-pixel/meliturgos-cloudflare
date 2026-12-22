# MAX2 owner-fenced first mission — candidate integration

This candidate connects the existing single-flight runtime to MAX2 only when a specific clean Teacher-approved mission is selected by an explicit authenticated owner grant. Default: disabled; MAX1 is unchanged. No new scheduler, endpoint, lease, quota, table or credential. This is not a production approval or evidence of live qualification.

- Deployment must explicitly enable `MEL_MAX2_RUNTIME_ENABLED=true`. No value has been set in production by this change.
- The existing authenticated POST /api/gen2/autonomy/max accepts an optional `max2_cutover` request, schema `mel.max2.cutover-request/v1`. Explicit confirm, exact jobId, candidateSha, workerSha, teacherRequestId, owner-reviewed safetyReviewDigest, METERED_CLOUD, two distinct modelSpecs, implementationSpec, ttlMinutes 5–120 are required. The three reservation estimates together must not exceed the existing 5400 background share. Existing launch readiness and the already-active owner control must be valid; a paused control cannot be resumed by this request. A CAS refuses issuance while the existing heartbeat lease is held or the job snapshot changes.
- The persisted `mel.max2.owner-cutover/v1` record is in the existing owner control row. Every candidate tick revalidates the control version, exact worker SHA, grant, lease, maintenance, job and Teacher approval. The safety review digest is an owner's explicit attestation, not automatic incident verification. No grant has been issued here.
- The pilot uses only the existing tracked meter and existing zero-euro gate. A selected/available local PC refuses metered execution. Independent local model provenance, real zero-neuron inference, verification-only decisions and repair transitions are not yet qualified. They wait, never fall back to MAX1.
- Dispatch and atomic claim check the owner grant and canonical planning/package byte digests. Precommit checks authorization again. Owner stop/release pause invalidates the grant. Expiration, changed job or revoked approval never permits implicit retries. An expired or revoked marked job is preserved for reconciliation rather than silently converted to MAX1.
- Actual deployment and pilot activation remain gated on explicit owner authorization and the live safety diagnosis; all current tests are isolated and synthetic.

## LOCAL_ONLY manifest-digest transport (candidate server contract)
The strict local receipt step now optionally pins a 64-hex Ollama manifest digest in its operation identity, request digest, signed DAG node, command payload and observed receipt. A pinned command is refused unless the paired engine advertises `local_only_model_digest_contract: "v1"`; an altered or absent returned digest is not a valid receipt and cannot trigger replay. Existing unpinned legacy laboratory paths are unchanged. This is a server-side contract only, not a claim that the currently installed Companion implements it. Companion must derive the digest from the exact installed local model, verify it before and after the localhost inference, reject aliases or changed manifests, and honor the profile, owner model restrictions and no-bootstrap policy. Two model names alone are not proof of two distinct model artifacts. The owner grant and planner still refuse LOCAL_ONLY until that end-to-end contract and bounded prompt/code generation have been qualified. No production activation is authorized.

The completed, signed two-model planning DAG can now expose a separate read-only `MAX2_LOCAL_PLANNING_EVIDENCE_OBSERVED` result when the two exact local model manifests, names, command IDs and receipt IDs differ on the same paired device. It reports no remote provider attempts, no release authorization and no verified production neuron delta. Alias names sharing one manifest do not qualify. This evidence is deliberately not yet accepted as a cloud planning proposal or owner cutover.

## Bounded LOCAL_ONLY planner candidate
The approved planner now accepts two exact local model manifests on one paired device, prepares the canonical signed receipt DAG, and reuses the existing quality validator on the returned local evidence. It uses a compact UTF-8 bounded prompt (1900 bytes) and refuses oversize contexts instead of truncating mission/Teacher evidence. This is a conservative input bound, not a measured tokenizer guarantee. Local evidence remains explicitly read-only with no fabricated cloud provider identities or proposal publication. Owner runtime activation, complete local code/Bridge publication, real model availability and measured zero-neuron qualification remain gated.

## LOCAL_ONLY candidate package lab
The optional candidate-only publication authority now joins two pinned local planning receipts to a bounded exact-edit coder and a third pinned local receipt. Prepared and generated package paths retain the existing code scope and regression validation. Local provider-attempt lists remain empty, and a cached result is observed rather than reinferred. Production runtime still selects only the evidence-only local pilot and the Bridge claim gate denies LOCAL_ONLY until independent end-to-end live qualification and explicit owner approval. Larger code contexts wait for bounded decomposition, never cloud fallback.

## Owner-fenced local candidate publication
A LOCAL_ONLY grant may explicitly select `localPublication: true`, in addition to the local runtime and local publication feature flags. Default remains evidence-only. The canonical runtime can prepare a candidate package using the existing three-receipt local workflow, but the Bridge claim gate continues to deny LOCAL_ONLY. Both queue claim and active-command revalidation check the publication flag; implementation commands require the exact publication grant. No live flag or approval was set.

## Independent local publication proof
Before a future claim can even be considered, the read-only verifier joins the terminal integrity-checked DAG and published candidate to all exact stored local commands. It checks hashes, pinned model identities, operation IDs, deadlines, owner grant, selected plan text and package publication digest. A changed receipt fails closed. Even verified simulated or live stored bytes do not themselves authorize claim, application, or release, and do not prove a measured production neuron delta. The Bridge claim remains disabled for LOCAL_ONLY.

## Receipt-preserving repair boundary
The legacy repair lane, exhausted-repair sweep and stale-candidate CI recovery no longer remove MAX2 receipt-backed plans or packages. A failed MAX2 mission reports `MAX2_REPAIR_REAUTHORIZATION_REQUIRED`; a Bridge failure pauses and revokes the existing grant using its normal CAS rather than silently switching engines. The original job and receipts remain available for a separately reviewed repair revision. This is a containment boundary, not a claim that automatic MAX2 repair generation is complete.

## Read-only repair revision evidence
A failed receipt-backed package can produce a bounded deterministic repair handoff containing the prior DAG and package digests, exact stored failure identity, prior journal digest, proposed review SHA and remaining repair budget. No model is invoked and no prior receipt is removed. CI/Council evidence is explicitly labeled as stored rather than freshly verified. A new review and owner grant are mandatory; creation/execution of a new repair revision is not yet enabled.

The publication proof retains the original bounded requested test list because Bridge replaces `tests_json` with executed test outcomes. Repair evidence rechecks the original publication digest against unchanged source bytes and the original request, rather than confusing test outcomes with the requested test manifest. Legacy packets lacking the manifest fail closed if their request can no longer be reconstructed from the current row.

An explicit read-only CI repair qualification now retrieves the exact canonical GitHub Actions run, verifies repository, branch, failed SHA and failure conclusion, checks protected-path equivalence for a descendant if required, and pins the current candidate head. The evidence is bound to the prior repair digest; no authority or model call is issued. Council and executed-test failure external adapters remain separate.

The CI qualification now also binds a complete bounded job/step failure list (not raw logs). A new read-only Teacher draft can be constructed using fresh Council evidence bound to the exact failure digest and SHA, actual pinned reads of the previous package paths, and the existing Teacher review contract. LOCAL_ONLY accepts only a supplied degraded, no-provider Council state and never invokes the legacy remote Council. The draft is not queued and does not create a new repair grant; that atomic transition remains separate.

A repeated repair review draft now produces the same request ID and integrity-checked portable Teacher handoff for the same failed job snapshot, fresh CI evidence, source scope and Council record. The repair scope is checked against the exact roadmap contract revision. Read-only answer inspection reconstructs the draft, matches packet digest, request and target SHA, and refuses rejected or altered answers. It deliberately does not authenticate the Teacher or authorize/queue a repair: those remain separate live gates.

## Legacy Teacher route containment
Receipt-backed MAX2 missions are no longer exported through the legacy public work-package route that directs an external Teacher to apply candidate code. The legacy Teacher outbox/reply mutators refuse such missions, and the legacy pending list excludes them. This preserves the prior review and receipt archive while the dedicated repair review path is qualified. Normal pre-cutover Teacher and MAX1 workflows remain unchanged.

## Explicit local focus for longer files
An approved Teacher request may carry `spec.local_focus` with schema `mel.max2.local-focus/v1`, exact candidateSha and two to four unique ranges `{path,startLine,endLine,excerptSha256}`. Each path must be in the inspected roadmap contract; both source and regression are required. The exact contiguous line bytes (joined by LF without an appended newline) must match the SHA-256. Planner and coder reconstruct these ranges at the pinned candidate SHA; the complete source is kept for exact edit validation, but only approved ranges enter the light prompt. Empty-search append is prohibited in focus mode. No automatic broadening, truncation or cloud fallback; oversized goal/plan still waits for decomposition.

## CI rerun isolation
Repair qualification reads jobs from the exact failed run attempt, validates every job's attempt, then rereads the workflow run to reject a concurrent rerun or changed conclusion. The attempt number is included in the repair proof digest. No raw logs, new grant or execution are involved.

## Optional cryptographic Teacher authentication
A separate read-only verifier accepts ES256/P-256 P1363 attestations of the exact reconstructed repair-answer digest, using only the explicitly configured server public JWK (`MEL_MAX2_REPAIR_TEACHER_PUBLIC_KEY_JWK`). Unknown/missing keys, malformed signatures, edited feedback and mismatched proofs fail closed. No trust key or signer is provisioned in production. This is a proposed authentication contract, not a deployment or authorization; no new repair queue or owner grant is issued.

## Candidate-only repair revision staging
A deterministic, signed repair revision can now archive the full prior job payload and build a clean candidate revision with an explicit repair marker. The internal staging function requires a separate disabled-by-default flag, exact owner control version, confirmed revision digest, paused MAX, no runtime lease or maintenance, and the canonical job CAS. It never grants execution. A bounded archive hash chain preserves all prior attempts; exceeding its storage bound fails closed. No owner endpoint or new repair grant is enabled yet.

## Authenticated repair staging route
The existing owner-authenticated autonomy API exposes a disabled-by-default POST `/api/gen2/autonomy/max2-repair` with `draft`, `preview` and `stage` actions. The preview returns only a revision marker and observed STOP/version, not the full archive. Stage requires exact explicit confirmation. No launch check or tick is invoked; the old grant remains revoked. The staging flag is not set in live configuration.

## Explicit local repair grant
The owner launch gate can accept a new LOCAL_ONLY repair cutover bound to `repairRevisionDigest` directly from explicit owner STOP in one control CAS. It rehashes the staged marker, signed feedback, request and bounded archive chain before issuing a grant and at subsequent runtime/command authorization checks. Initial grants cannot authorize a repair, and a repair cannot switch to METERED_CLOUD. A separate disabled-by-default `MEL_MAX2_REPAIR_RUNTIME_ENABLED` flag gates the API, runtime and Companion claim/revalidation. No live flag, launch, key, or repair execution has been enabled.

## Rejected code replay prevention
A staged repair is excluded from all legacy planner/Bridge entry points even before its new DAG exists. The repair candidate path does not reuse a prebuilt packet. It compares exact contract code bytes (ignoring order, test-only changes, and reason text) against all archived rejected revisions before publication or generated package reuse. The archive is verified again and identical failed code is refused.

## Signed repair source scope
Staged repairs bypass broad source discovery and re-read only the exact Teacher-reviewed existing files. Both planning and coder verify full SHA-256 and UTF-8 byte lengths. The request's bounded CI failure diagnostics enter the local planning prompt, VERIFY_EXISTING is forbidden for an observed failure, and old prepared packages are not selected for a repair. Overlarge repair sources remain fail-closed pending a separately signed focused repair contract.

## Repair staging compatibility
Staging requires a real owner STOP, not only a technical pause; the preview reports the same predicate. It refuses to archive metered missions into a local-only execution lane. Review drafts reject scopes above five files or source bytes beyond the current execution contract rather than producing an unusable signed repair.

## Focused repair review contract
The owner draft can optionally supply `localFocus` at the exact failed candidate SHA. Full signed inspection bytes remain bound to the repair revision; only the explicitly hashed excerpts enter planning and coding, and the same focus is reconstructed when verifying the Teacher's signed answer. Altering scope after signing is refused. No automatic focus selection, broadening or cloud fallback is introduced.

## Production LOCAL_ONLY capability enablement (2026-12-10)
The canonical top-level Wrangler vars now explicitly enable the MAX2 runtime and its local lane under the existing MAX2_ONLY selector. Preview is unchanged. This is capability enablement, not an owner launch or a per-mission cutover: existing owner STOP, exact launch SHA, Teacher review, runtime lease, model digest, consent and resource gates remain mandatory. No automatic release restart is authorized. The local publication and repair flags remain disabled pending physical qualification. MAX2_ONLY also vetoes direct MAX2 metered admission even without a request-scoped green-PC marker. The release proof's mode_selected field still describes the request marker only. Production qualification requires an exact deployed SHA and real Companion/Ollama receipts with zero remote inference, not configuration alone.

## Initial owner cutover draft
After the explicit owner launch and the exact LOCAL_ONLY Teacher approval, authenticated GET `/api/gen2/autonomy/max?job_id=<exact-job-id>` returns a read-only draft with the reviewed job, candidate and Worker SHA, Teacher request and observed eligible Windows device. It returns explicit WAIT codes if the launch, local Teacher review or strict light-profile admission is missing. It never writes D1 or schedules a tick. The incomplete draft deliberately has `confirm:false` and no fabricated safety digest or model manifests. The owner must independently review the safety evidence and exact Ollama model names/digests, supply the two distinct planning manifests and coder manifest plus the TTL, and explicitly confirm via the existing POST max endpoint. POST retains the canonical owner/lease/job CAS and all live execution fences. This is the API preparation step, not UI integration or physical qualification.

## Planning from a reviewed pair

Only new initial local requests with a reviewed code and test pair use planning version 6. It keeps the objective after the two inspected excerpts and groups the decision with the live checks in the instruction. When no check is available, it shows an explicit empty string before the roadmap and revision metadata. The validator still requires all nine fields. An implementation must leave live checks empty and every listed file must be inspected. A decision to verify existing behavior still needs evidence specific to the objective. The original version stays on previously issued requests and the repair format remains separate.

Run `node --test tests/gen2/max2-focused-planning.test.mjs tests/max2-local-plan-json.test.mjs`. A plan can satisfy its format and still be wrong. Compare the behavior against the original goal and run the regression against both versions.

## Initial local code and regression selection

For paired local edits, MAX2 compares the parsed implementations to reject formatting, comment and empty-statement changes. It checks statically declared callable exports, aliases, defaults and class methods for altered calling conventions. The new assertion must exercise a value. Self-comparisons, constant examples and a call visible only in a message are rejected. Run `node --test tests/gen2/max2-substantive-edits.test.mjs`. These checks cannot establish the behavior of dynamic exports or prove that an assertion detects the bug. Run the regression on the faulty and corrected revisions before claiming a fix.

New local roadmap requests can record `local_coder_prompt_version: 2`. Before Teacher review the runtime selects one existing code excerpt and one existing test excerpt on the same candidate. Both paths must belong to the current contract. The request binds the reviewed line ranges and their SHA-256 hashes. Historical and signed repair requests keep their original input. The planner and coder enforce the UTF-8 budget separately and retain the complete goal and selected plan. A stored receipt never authorizes another command.

In version 6 a generic boundary plan can draw a small example from a matching operation and goal. After a rejected example for a nonnegative difference, the next reviewed request can ask for an assertion about the sign. Literal comparison checks cover the inequality as well as strict equality. Check exact results independently, since the sign alone cannot establish the amount. For small standalone functions with a direct named import and strict literal assertions, MAX2 checks a limited set of arithmetic, comparison and string operations without loading the proposed code. A new assertion already true on the original or false on the replacement is rejected even when the other version cannot be evaluated. MAX2 still checks for a previously passing example broken by the change. For `||`, `&&` and `??`, a known `null`, zero, false and the empty string retain their JavaScript meaning. An unknown expression never selects a fallback by itself. Dynamic calls, unknown imports and unsupported expressions still require isolated execution. Run `node --test tests/gen2/max2-literal-*.test.mjs`.

For JavaScript, the selector prefers complete statements in a single block. It favors named functions and direct calls in assertions, including multiline calls. A small declaration can fit in full. A larger one may yield only statements from its body. Line selection remains available when no complete unique pair fits. Recheck the current contracts with `node --test tests/gen2/max2-structural-focus.test.mjs`. A parseable pair does not prove that the requested behavior was implemented.

For a direct two-argument fallback such as `value || defaultValue`, version 6 can suggest a different input when the goal explicitly preserves zero, false or an empty string and limits the default to null or undefined. It uses a matching literal example and a reviewed boundary plan. The coder still supplies the replacement and the assertion. Test both missing and present values independently.

The coder returns one exact replacement and one new assertion. The validator preserves the original tests, checks JavaScript syntax and rejects repeated assertions, including message-only differences. These checks establish proposal structure. Regression execution, independent review, exact-commit CI, live qualification and owner authorization remain separate requirements.

## Learning from a rejected local proposal

The runtime records at most one `MAX2_CODER_OBSERVATION` per observed local operation in Mentor memory. It rechecks the command result digest and runtime authorization. The record carries the contract revision, operation and model hashes, and a fixed validator category. It contains no model response or source. Its validation flag stays false even after a proposal parses successfully.

A later job with the same contract revision can include the category in its Teacher request. For a syntax or search failure an unambiguous return statement from the newly reviewed excerpt can guide the next exact edit. The instruction is fixed for that request. A changed memory row cannot alter an issued command. A missing memory read provides no suggestion. No inference is repeated, no weights are trained, and no new grant is issued by memory.

If a search or regression was rejected and the task concerns a missing key, a later review can suggest an empty table and a new key. The declaration, lookup and direct assertion must agree. The example comes from the current excerpts. It supplies neither the replacement nor the expected value. If the hint does not fit, the normal request retains the reviewed text. Reusing a rejected assertion still fails validation. Run `node --test tests/gen2/max2-retry-return.test.mjs`.

Run the focused checks with `node --test tests/gen2/max2-roadmap-coder.test.mjs tests/autonomy-implementation-planner.test.mjs`. Check [the model compatibility directive](WORKERS_AI_DEPRECATION_20261106.md) before changing model or routing configuration.

## Local one-click admission

Production uses the two exact local model names and digests from `MEL_MAX2_ONE_CLICK_LOCAL_MODELS` and the private Worker binding `MEL_MAX2_ONE_CLICK_DEVICE_ID`. The registered device must match exactly. A hostname, the first available PC, a browser field or an arbitrary environment key cannot change that selection. Older deployments with an explicit inline pin keep their own pin. Mixing both formats is invalid.

For initial provisioning the owner verifies the active registration and both local model digests, then supplies the exact registration through the dedicated Actions secret. The protected release installs the value only if the Worker has no such binding. An existing Worker pin survives a routine publication. Replacing it requires a separate owner-approved operation. Never paste device IDs into issues, scripts, commits or diagnostics.

A missing or invalid binding returns `MAX2_ONE_CLICK_POLICY_UNAVAILABLE` on a healthy PC. A different registration returns `MAX2_REVIEW_DEVICE_CHANGED`. Check the association and repeat the owner review. A previous delegation cannot authorize a new registration. Readiness proves metadata only. Deployment grants no mandate, inference, publication permission or MAX restart. Keep the owner stop in place if qualification fails and use the protected release rollback if necessary.

## Supervision par MEL CORE

Le Worker utilise les cycles déjà programmés à la minute, à l’heure et chaque jour. Le gestionnaire observe les retours des tâches, les résultats terminaux des outils et les décisions de MAX2. La dernière observation de chaque fréquence reste dans D1. Un retour reçu ne certifie ni le comportement du module ni la livraison d’une modification. Les outils absents du journal ne deviennent jamais sains par défaut.

Le premier relevé couvre les 256 événements d’outils les plus récents. Les suivants reprennent au dernier identifiant confirmé et traitent au plus 256 événements par minute. Les refus restent distincts des échecs. Le relevé conserve des compteurs et des familles prédéfinies. Le rapport horaire complète ces données avec le nombre de tests récents et les derniers échecs de l’inventaire. L’audit complet conserve son calendrier existant.

Dans le chat authentifié, demander « Où en est MAX ? » ou « Quels outils de MEL sont en erreur ? ». Les alertes apparaissent aussi au rafraîchissement de la page ouverte, sans envoyer une instruction au modèle. Le bouton « Marquer comme lu » mémorise uniquement la clé de l’alerte dans le navigateur. La lecture ne lance aucune correction. Un relevé minute de plus de trois minutes est périmé.

Les incidents logiciels reconnus passent dans le registre des corrections. À chaque cycle admissible, le détenteur du bail essaie de rattacher au plus une réparation à une mission durable. Une réparation interne de MAX2 peut passer avant la suite de la feuille de route uniquement si elle correspond au reçu réel, à la génération, à la clé et à l’objectif d’origine. La réservation atomique, la politique LOCAL_ONLY, la revue Teacher, le mandat propriétaire, le contrôle de la branche candidate et la qualification indépendante restent en vigueur. Un changement de version, un manque de mémoire ou une preuve manquante ne justifient aucun rejeu. La préparation de code reste distincte de la planification.

Pour vérifier la chaîne, exécuter les tests de supervision, du garde-fou MAX et de Teacher local. Tester aussi un arrêt, un reçu modifié et deux demandes concurrentes. En cas de retour arrière, rétablir le Worker précédent par la procédure de publication contrôlée. Conserver les reçus, le registre des erreurs et les lignes de supervision. Les versions antérieures ignorent ces dernières.

### Décision explicite après publication

Quand la mise en production est terminée, le contrôle public distingue une pause de publication et un arrêt du propriétaire. Le bouton MAX2 reste utilisable dans la session propriétaire. Le workflow manuel `max2-owner-local-launch.yml` offre au propriétaire du dépôt la même planification locale, exclusivement après une publication réussie. Il demande le SHA déployé, le numéro de la publication, les deux versions lues sur `/api/gen2/autonomy/control` et la confirmation `START_LOCAL_MAX2`. Il refuse une divergence entre main, la candidate et la publication. Aucun déclencheur périodique, modèle ou message de chat ne peut signer cette action.

Le Worker contrôle la signature GitHub, le propriétaire, la branche, le workflow, la version déployée, les deux versions du contrôle et la cause de la pause. Il prépare la même vérification de lancement que le bouton MAX2 puis relit la décision persistée. Seule une pause technique après publication est admissible. La compatibilité avec les anciens Workers utilise aussi un verrou lors de la révocation du mandat précédent. Une pause manuelle, un retour arrière et une réparation restent protégés. Une réponse perdue impose de relire le contrôle. Le succès ne prouve ni calcul ni livraison. La commande ne lance pas de deuxième planificateur et ne permet aucune publication locale. Pour interrompre, utiliser la commande d’arrêt du propriétaire. Pour vérifier l’avancement, comparer les reçus de mission et l’activité des cycles suivants.

Dans le chat, « Quels sont tes droits sur MEL ? » et « Où en est le Council ? » lisent le dernier état connu. « Relance la file MAX2 » demande un cycle borné sans lever un arrêt. Le panneau des revues présente les confirmations du PC et les exceptions ponctuelles admissibles. Seul le propriétaire authentifié peut confirmer la version affichée. Après épuisement du quorum, une exception vise une promotion non sensible avec un diff complet et aucun vote négatif. Une vérification sans modification, une revue par lots, un contenu trop volumineux ou un refus ne permettent aucune dérogation. La décision conserve les votes, le résultat initial et la source de la confirmation. Une revue modifiée oblige à la relire. Les autres contrôles de promotion restent en place.

### Demande d’aide et retour d’expérience

Après un échec technique reconnu, le chat peut présenter une question technique prête à relire sous « Question pour GPT ». La question est construite à partir du type de défaut. Elle ne contient ni objectif privé, ni code, ni journal. Aucun envoi à un modèle distant ne se produit sous LOCAL_ONLY. Une réponse proposée n’a aucune autorité d’exécution.

Quand une observation de Mentor est déjà intégrée dans le contrat du codeur local soumis à Teacher, le chat indique le point à revérifier. Il conserve la distinction entre une piste et une correction démontrée. Un paquet de code, une preuve locale, l’application sur la candidate et la publication en production sont quatre étapes distinctes. L’absence de qualification indépendante du pont reste bloquante pour l’application.

## Reprise avant la première commande et suivi par CORE

Un changement de Worker et de mandat peut intervenir entre la création du plan et la première commande. Le moteur relit le reçu Teacher, le graphe signé, les deux modèles, le journal, la réservation IA et les commandes du poste. Un graphe intact ou le seul démarrage du premier nœud peut être archivé si aucune soumission n’est possible. Toute ambiguïté bloque la reprise. Le nouveau mandat impose une nouvelle revue. L’archive ne confère aucun droit de publication. Le diagnostic D1 expose uniquement des états et des compteurs pour cette étape.

Un second refus identique du reçu sur la même mission ouvre une investigation de régression dédupliquée. CORE suit ensuite les événements de reprise de cette mission. Une inspection, une proposition et une livraison restent distinctes. L’arrêt du propriétaire, la file unique, Teacher, le Council et les vérifications du pont restent applicables.

Le chat authentifié présente les changements d’étape, les incidents et les dernières consignes de correction. Les avis sont rétablis après le chargement de l’historique. Une réponse incertaine sélectionne une consigne prédéfinie réutilisable au prochain tour, sans copier la réponse ni transformer son texte en code. Un échec technique observé peut entrer dans le registre des réparations. Les questions pour GPT restent des brouillons locaux, sans appel distant.

Le cycle minute vérifie au plus toutes les dix minutes la référence principale et les cinq dernières PR modifiées sur le dépôt GitHub public canonique. Deux lectures publiques bornées ne transmettent aucun contenu de conversation. Le relevé retient au plus trois propositions du même dépôt et une éventuelle fusion correspondant exactement au Worker. Une lecture impossible laisse la version du dépôt inconnue. La limite de fraîcheur du heartbeat s’applique aussi à cette projection. Aucun fichier non publié n’est observable.

Directive applicable aux agents et aux déploiements dans [WORKERS_AI_DEPRECATION_20261106.md](WORKERS_AI_DEPRECATION_20261106.md). Aucun nouveau modèle ni fournisseur payant.

## Plan et proposition locale

Le lancement habituel et la commande signée `START_LOCAL_MAX2` restent limités au plan. La valeur de configuration `OWNER_SIGNED_CANDIDATE` autorise le traitement d’une demande distincte `PREPARE_LOCAL_MAX2_CANDIDATE` du propriétaire via le workflow de lancement après publication. Elle ne donne aucun mandat par elle-même. Les deux audiences OIDC sont distinctes. L’arrêt manuel reste prioritaire.

La proposition porte sur une mission locale, dans la durée du mandat initial, avec vérification de la révision du Worker, de la candidate, du plan, de Teacher et des modèles. Un changement d’autorité ou une échéance dépassée interrompt le traitement. Aucun déploiement ni application sur la branche ne découle de cette proposition. Les reçus, la qualification du pont, les tests et le Council restent nécessaires pour les changements produits par MEL.

## Suivi des incidents des outils

### Vérification locale du garde-fou de coût

Pour MEL-AUG-02, le diagnostic isolé relit la preuve de coût publiée dans D1. La ligne doit être vérifiée et l’autorisation doit rester valide pour au moins un modèle de code actif du registre. Toute preuve expirée, révoquée ou liée à un autre modèle entraîne un refus. Le diagnostic utilise les mêmes identités et le même garde-fou que le moteur d’exécution. Il vérifie une acceptation et sept motifs de refus, puis exige un reçu d’audit lié à la mission. Il ne crée aucun fournisseur et n’effectue aucune inférence.

Ce contrôle porte uniquement sur la politique de coût. MEL-AUG-01 exige toujours sa propre preuve d’exécution. En mode `LOCAL_ONLY`, les outils multimédias Workers AI restent indisponibles, y compris si un composant en a conservé une référence avant le changement de mode. Les outils locaux gardent leur fonctionnement.

### Registre des corrections

Quand deux commandes aboutissent avec des plans inutilisables, CORE conserve le motif de refus. Le chat et le panneau d’objectif reprennent la même décision. Le registre conserve la consigne de test détaillée sans recopier la réponse des modèles. Les cycles répétés d’un même incident ne créent aucune nouvelle commande.

À chaque cycle minute, CORE lit une page du journal. Les statuts FAILED alimentent le registre par famille et par opération Work connue. Un refus ne devient pas une autorisation. L’écriture du registre et la progression du curseur partagent une transaction D1. Une erreur de sauvegarde laisse la page à reprendre. La lecture initiale ne transforme pas les incidents anciens en nouvelles demandes.

Une panne de liste Work déclenche une lecture réduite en base. CORE ne rejoue jamais la commande d’origine. Une lecture réussie ne démontre pas la résolution. Le chat et Activité rapprochent la fiche et la mission, y compris après redémarrage. « Corrige le » en réponse à la fiche relit le registre. Le traitement passe par la file existante et dépend de son mandat. Un avis du Council, une mission terminée ou un cycle sans erreur ne certifient pas une correction en production.

## Instrumentation V7 dans la limite locale

Le contrat V7 conserve intégralement le but et le plan. Il vérifie les lignes d’insertion uniques du bus et du registre des profils et l’absence du fichier de test. Une source de vérité existante reste en lecture seule. La première inscription d’un parent défini uniquement par un contrat de code utilise aussi la zone dédiée décrite plus bas.

La version compacte intervient uniquement si les formats existants dépassent la limite locale. Elle sépare les instructions fixes, le but et le plan en trois messages. Chaque message doit tenir dans 1 900 octets et l’ensemble dans 2 400 octets. Les suffixes utilisés pour les insertions doivent être uniques dans leurs fichiers et correspondre aux lignes complètes inspectées. Ces deux formats doivent produire les mêmes fichiers. Un dépassement résiduel, une ambiguïté ou une absence de test non confirmée bloquent la préparation.

Le codeur peut rendre un objet JSON brut ou un seul bloc Markdown étiqueté JSON. Le décodeur conserve le reçu original. Un commentaire extérieur, plusieurs blocs ou des clés dupliquées invalident la proposition.

La sortie locale est une proposition de code non fiable. Le serveur reconstruit les modifications additives et analyse les imports JavaScript, en excluant les exemples de code dans les chaînes de caractères. Les contrôles de structure ne prouvent ni l’innocuité ni la valeur du test. La revue du Council et l’exécution isolée des régressions sont nécessaires. Seule une vérification ultérieure du parent sur la version déployée peut le certifier.

## Démarrage d’une tâche Work depuis le chat

Une lecture interne peut constater qu’une tâche n’existe pas encore avant sa création atomique. En cas de deux demandes simultanées, Work vérifie la signature, les identifiants, la conversation et l’objectif de la tâche déjà créée. Seul le créateur peut démarrer la première étape en arrière-plan. Une demande publique de lecture d’une tâche inconnue, une création publique en double, un refus ou une lecture incohérente restent visibles dans l’audit. Les incidents déjà consignés sont conservés.

Les tests de reprise et de concurrence s’exécutent avec la commande suivante.

    node --test tests/mel-general-durable-work.test.mjs tests/gen2/guarded-agent-work-runner.test.mjs

## Commande antérieure et archivage du plan

Pour archiver un plan obsolète sans soumission, le moteur distingue le début du plan de l’envoi au modèle. Une commande RUNNING doit précéder strictement le plan signé, avoir au moins dix minutes et comporter uniquement des étapes lisibles sans appel local au modèle, empreinte de modèle ni échéance d’inférence. Le moteur conserve cette commande telle quelle. Il ne libère aucun bail.

Une commande récente, ambiguë, en attente, prise en charge ou liée au modèle maintient le blocage. La présence d’une opération non résolue donne le motif MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED. Le contrôle se répète avant l’écriture conditionnelle. Une nouvelle revue Teacher et les protections du poste, du propriétaire et du Council restent nécessaires.

Le diagnostic des missions expose des indicateurs booléens ou inconnus. Ils décrivent la file et le plan sans exporter leurs contenus. Ces indicateurs sont insuffisants pour valider une signature ou autoriser une exécution.

### Suivi des corrections Work dans CORE

Le cycle minute suit séparément les quinze opérations Work enregistrées. Il mémorise les heures des succès pendant sept jours au maximum. Le signal publié exige un observateur récent, un journal rattrapé et une réussite de la même opération strictement postérieure à la fin de la mission liée. Un nouvel échec après la mission reste visible même si un autre appel réussit.

Sans nouveau trafic, CORE peut contrôler les deux lectures de listes pendant les 24 heures suivant la fin de la mission. Le contrôle lit au plus une ligne par liste, sans passer par le bus de commandes. Il espace les lectures d’une heure après un succès et de cinq minutes si le stockage manque ou ne répond pas. Un stockage absent ne confirme aucune réparation.

Les deux panneaux et le chat distinguent le résultat de la mission, la lecture vérifiée, le nouvel appel réussi et la récidive. Un avis ouvert avant le changement de phase retrouve le même incident grâce au type et à l’heure de première observation. Ces vérifications ne réexécutent aucune action initiale et ne ferment pas le dossier sans preuve du résultat demandé.

### Reçu partagé resté en attente après une commande terminée

Lors du réexamen d’un ancien plan jamais envoyé au modèle, MAX2 distingue le reçu du registre local et celui de Teacher. Le cycle autorisé peut rapprocher un envoi IA déjà terminé si le poste, la commande, la session et l’empreinte du plan correspondent. La mise à jour conditionnelle échoue si le registre change entre la lecture et l’écriture.

Cette observation ne lance aucune requête d’inférence. Elle laisse les commandes actives, les réservations et les expirations à la procédure existante. Un échec reste un échec. Le cycle suivant revérifie le contrôle propriétaire, le bail, l’historique, le plan et les autorisations avant tout archivage. Le cycle général de rapprochement reste prévu chaque quart d’heure.

### Du diagnostic CORE à la demande de code locale

Une correction du registre possède sa propre identité. MAX2 vérifie le lien durable entre le signalement, sa génération, le but et la mission. Le plan peut chercher une solution existante dans les fichiers examinés sur la révision approuvée sans emprunter l’identifiant d’un objectif de la feuille de route. La priorité reste réservée aux incidents reconnus par CORE.

La demande de code exige la sélection signée du plan local et ne couvre que des sources et des tests connus. Une proposition hors de cette sélection ou sans régression est rejetée. La demande préparée ne prouve ni la présence d’une réponse du modèle ni l’application d’un correctif. La revue, le contrôle du pont, les tests et la vérification après réparation restent nécessaires.

Lors d’une rotation de version et de mandat, une réparation prioritaire déjà active conserve son seul créneau de planification après l’archivage vérifié de l’ancien avis. Elle doit repasser par l’inspection et Teacher. Une autre mission en attente ne peut pas occuper ce créneau, et une étiquette de priorité ne suffit pas à le conserver.

### Réponses de planification d’un incident

Quand le registre exige une correction, les nouvelles demandes locales appariées portent la contrainte `local_incident_plan=implement-v1` dans le dossier de Teacher. Les deux modèles reçoivent le format structuré du moteur local. Le validateur vérifie aussi le chemin source revu et les bornes des champs. Il conserve les règles de qualité, le budget du codeur et les reçus d’origine. Les anciennes demandes restent relisibles avec leur format initial.

Si le premier plan est irrecevable, MAX2 examine le second. Si aucun ne convient, CORE distingue le format, le fichier, la décision, le contenu ou la taille du contexte. Le chat donne une piste et le registre rattache l’investigation au planificateur et à son test. Une demande de revue est distincte d’une résolution prouvée. Aucun texte libre du modèle ne rejoint le diagnostic et aucun modèle externe ne reçoit le dossier.

### Compatibilité des plans locaux

Avant une nouvelle demande V6 de correction ou V7 de preuve, MEL lit les capacités du seul poste associé au mandat. Quand un poste Windows actif atteste le calcul local avec empreintes et garde CPU mais ne déclare aucun format structuré, Teacher reçoit le choix `bounded-text-v1`. MEL donne aux deux modèles un gabarit JSON à compléter avec le chemin exact. Le validateur refuse un gabarit recopié, un champ invalide et une réponse hors périmètre. Le format natif reste la référence pour les postes compatibles. Une erreur de lecture, un poste arrêté ou des mesures périmées ne permettent jamais de choisir le mode de compatibilité.

Si le format disparaît après approbation, le diagnostic distingue le format indisponible des ressources insuffisantes. MEL conserve la demande signée et ne change aucun paramètre en vol. Après changement de version et de mandat, un incident prioritaire déjà titulaire du créneau peut faire réexaminer un démarrage sans commande après une seule paire archivée. Le lien au registre, les autorisations, les reçus, les deux historiques et l’absence de commande doivent être revérifiés. La reprise exige un nouvel avis Teacher. Une preuve altérée suspend cette transition.

### Plans trop longs ou incomplets

Pour une nouvelle correction locale avec transport texte, Teacher valide aussi le format `compact-v2`. Les six champs éditables reçoivent chacun une consigne courte. Le codeur exige encore un plan entier d’un seul modèle avec neuf champs, le chemin approuvé et une décision de correction. MEL rejette une indication recopiée. Elle ne complète aucune réponse à la place du modèle et ne coupe aucun champ à 48 caractères.

Après deux refus, CORE distingue un champ trop long, un champ vide ou la présence des deux défauts. Le diagnostic D1 projette au plus une catégorie par réponse, sans les valeurs. Ces indications servent à corriger la demande, sans autoriser de commande. La lecture du diagnostic ne change aucun reçu.

Une correction prioritaire vérifiée qui a conservé son créneau peut faire réexaminer les plans obsolètes après rotation du mandat et du Worker. La reprise vérifie jusqu’à trois archives antérieures à partir de la première paire terminée. Elle vérifie l’ordre des révisions, les mandats, les identités des commandes et les preuves de chaque étape. Elle conserve les anciennes demandes et impose une nouvelle inspection et une nouvelle revue. Aucun plan refusé ou avis précédent n’est transféré. La limite du journal Teacher, la pause propriétaire et les contrôles du pont restent en vigueur.

### Taille des consignes de correction locale

Teacher reçoit les questions issues des reçus antérieurs. Si répéter ces questions dans le plan dépasse la limite de 2 400 caractères de l’opération locale, MAX2 conserve leurs catégories vérifiées et les conseils de Teacher. Il abrège uniquement les consignes système de ce plan. L’objectif, les extraits et le retour de Teacher restent entiers. La limite de 1 900 octets du contexte reste indépendante. Une demande déjà admissible conserve ses messages et son empreinte. Ce mécanisme ne relance aucune commande.

### Incidents de lecture suivis par CORE

Le cycle minute distingue les erreurs de lecture, de recherche, de métadonnées GitHub et de workflows. Pour les deux lectures Work, un même échec d’intégrité alimente une seule correction du mécanisme de sauvegarde. Chaque appel échoué reste compté. Une réussite sur un autre travail ne certifie aucune restauration.

La priorité de correction exige une opération en échec, un motif reconnu pour cette opération, une génération liée au registre et les chemins exacts de son contrat. Les motifs reconnus concernent le contenu du code, les réponses incohérentes du dépôt ou des workflows et l’intégrité du point de reprise Work. Aucun texte d’exception, chemin fourni par l’appelant ou contenu du travail ne sert à fixer ces chemins. Un refus, un état initial dégradé ou une panne générique n’accorde aucune priorité supplémentaire.

La mission vise le code et son test en isolation. Le point de reprise reste protégé. Toute reprise du travail concerné exige une preuve d’intégrité valide. Les règles de bail, d’arrêt, de revue Teacher et du Council restent applicables.

### Consigne recopiée dans un plan local

Si une réponse à la consigne compacte reprend une indication du gabarit, MAX2 signale `MAX2_INCIDENT_PLAN_TEMPLATE` et examine l’autre réponse. Le registre conserve les deux reçus. Une réponse valable ne prouve aucun dépassement de contexte.

En cas de réinspection autorisée, CORE vérifie la mission, la révision, la revue archivée, les deux étapes de planification et leurs résultats. Si la copie est confirmée, Teacher reçoit une question ciblée. Le planificateur reçoit les noms des champs sans l’exemple à recopier. Le modèle doit décrire son changement et son test. Les contrôles applicables au plan et au code restent les mêmes. Une archive incohérente ne fournit aucune leçon. Cette adaptation ne déclenche ni nouvel envoi ni changement de mandat.

## Observation après préparation locale

Le premier enregistrement du paquet fait progresser la mission une fois. Au cycle suivant, le superviseur relit la branche approuvée, le mandat, le bail, la mission et les preuves locales. Cette observation ne génère ni fichier ni commande. Elle ne sert jamais de permission pour appliquer le paquet.

- `TEACHER_APPROVAL_CANDIDATE_SHA_STALE` indique que la branche a changé. Une nouvelle inspection est nécessaire.
- `MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED` indique que la branche distante reste invérifiable. La révision installée suffit pour lire des sources locales. Le prochain cycle vérifie de nouveau la branche.
- `MAX2_LOCAL_PUBLICATION_PROOF_INVALID` indique que le contrôle indépendant des reçus et du paquet n’a pas abouti. Conserver les preuves pour examiner la cause.
- `MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED` indique que le contrôle des preuves enregistrées a réussi. Le poste doit encore faire l’objet d’une qualification indépendante. Les tests de la candidate, la revue du Council et la livraison restent à établir.

Le scénario `through package` de `tests/gen2/max2-local-teacher-review.test.mjs` utilise les vrais fichiers du dépôt, des réponses locales contrôlées et une base SQLite isolée. Il couvre la préparation puis huit observations, un changement de branche, la coupure de GitHub, la perte de chaque preuve de prise en charge et une pause pendant la lecture. Il ne qualifie aucun poste réel.

## Reprise d’une réparation prioritaire examinée par Teacher

Lorsqu’une revue de plan V6 échoue trois fois, le diagnostic des reçus décide de la suite. Cette reprise concerne les réparations prioritaires que CORE a reliées à une génération précise du registre des incidents. Les objectifs ordinaires conservent leur mécanisme de reprise.

1. Chaque échec doit porter le code exact `SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE`. MAX2 vérifie les trois commandes distinctes, leur ordre, les horodatages, la session, les entrées, la version et le modèle. Une erreur de ressources, un arrêt et un résultat ambigu restent exclus.
2. MAX2 compare les deux consignes. La seconde doit être inédite et plus courte, avec les mêmes éléments soumis à la revue. Un changement de version seul ne suffit pas.
3. MAX2 relit la branche distante et le mandat. Il conserve la mission active ou récupère sa place libre si le changement de branche l’avait déjà suspendue. La base vérifie dans la même écriture le bail, l’arrêt, le mandat, les trois commandes, la mission et le registre.
4. Le cycle se termine en `PLANNING` sans exécuter de commande. Le cycle suivant relit le code et génère une demande distincte. L’historique conserve les reçus et toutes les tentatives antérieures. L’épuisement du format raccourci ne déclenche aucun nouveau changement de format automatique.

Les scénarios `EXHAUST` de `tests/gen2/max2-local-teacher-review.test.mjs` couvrent aussi la concurrence de huit reprises, la modification d’une preuve pendant la lecture de la branche, le changement de génération, la perte du mandat et la présence d’une autre mission. Ils utilisent SQLite et des réponses contrôlées. La qualification du poste exige ses propres reçus.

## Réservation expirée avant remise au poste

Le compte rendu en lecture seule peut signaler `NOT_SUBMITTED` pour Teacher. Il faut une réservation `RESERVED` clôturée en `SETTLED` pour le même mandat historique, la même commande, le même appareil et la même échéance. Le motif attendu est `EXPIRED_RESERVATION_NOT_DISPATCHED`. L’absence de commande doit être confirmée sur tous les appareils. Une commande ambiguë, une réservation encore ouverte ou une date future interdit cette conclusion.

MAX2 conserve la preuve limitée et son empreinte dans le journal de la revue. Il ne modifie ni le registre partagé ni les commandes. Une écriture conditionnelle vérifie encore le reçu exact, la mission, le mandat en cours, le bail et l’absence de commande. Une rotation de version impose toujours une nouvelle lecture de la branche avant exécution.

Le compteur de reprise avant exécution est partagé avec les refus temporaires déjà reconnus. Il autorise au plus quatre reprises pour la même revue. Les trois tentatives du modèle restent bornées. Une archive historique dépourvue de la preuve vérifiable reste imputée au compteur conservateur. L’archivage du non-envoi ne compte ni comme avis de Teacher ni comme avancement du développement.

La fenêtre d’activité explique ce qui a expiré et ce que MEL vérifiera au prochain cycle. La revue ne peut reprendre qu’après une nouvelle admission. Elle reçoit alors un nouvel identifiant de commande. Aucun renvoi de l’ancienne commande n’est autorisé.

## Reprise après une interruption locale

| Observation | Action de CORE | Preuve qui reste nécessaire |
| --- | --- | --- |
| Réservation expirée avant envoi | Conserver le reçu et vérifier l’absence de commande sur tous les postes dans la même écriture. | État terminal `NOT_SUBMITTED`, bail et mandat actuels. Quatre reprises au maximum avant exécution. |
| Arrêt par la protection CPU | Compter la tentative. Attendre une minute après la première coupure, deux après la suivante. | Nouvelle mesure après le repos, marge du profil léger, consentement et autorisation courante. |
| Dernière tentative interrompue par le processeur | Libérer la file de la feuille de route en conservant la mission et ses reçus. | Pour une réinspection plus courte, trois échecs vérifiables, une nouvelle version confirmée et un mandat valide. |
| Ancienne commande encore marquée `RUNNING` | Vérifier si une quarantaine existait déjà avant la création du plan. En cas de doute, conserver le blocage. | L’échéance seule ne prouve aucun arrêt. Vérifier la commande, la session, l’entrée exacte et la preuve du poste. |

La réconciliation d’un plan sans envoi s’applique uniquement à un plan devenu obsolète, sans reçu d’exécution, après changement du serveur et du mandat. La transaction contrôle à nouveau le plan, la quarantaine, le reçu partagé, le poste, le bail et l’absence de commande concurrente. Elle archive le plan et demande une nouvelle inspection. La commande initiale reste ouverte aux résultats tardifs. Son résultat reste inconnu et la même entrée reste interdite de relance. Aucune commande PowerShell supplémentaire ne part lors de cette lecture.

Le tableau d’activité ne compte plus un échec archivé comme une étape réussie. Le diagnostic peut recommencer deux fois sa lecture si un cycle modifie la mission ou l’état du moteur. Un changement du contrôle propriétaire ou de la version pendant la double lecture invalide le diagnostic.

### Vérifications reproductibles

- Lancer `node --test tests/gen2/max2-inference-drain.test.mjs tests/gen2/max2-plan-command-history.test.mjs tests/gen2/max2-local-teacher-review.test.mjs` pour contrôler les reçus et les courses entre observateurs.
- Lancer `node --test tests/max-progress-watchdog.test.mjs tests/active-mission-diagnostics.test.mjs tests/max2-cutover-readonly-evidence.test.mjs` pour vérifier la mesure du progrès et la confidentialité des diagnostics.
- En production, rapprocher la version déployée du rapport de stress et du diagnostic en lecture seule. La validité d’un contrat et l’exécution réelle de l’outil sont deux mesures distinctes. La qualification indépendante du poste reste obligatoire avant toute application par le Bridge.

### Nouvelle revue après refus des deux plans

Le code MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH indique deux défauts distincts.
Une réponse ne respecte pas le format demandé et un détail de l’autre dépasse
48 caractères. Les reçus des deux commandes restent disponibles. Aucun texte
ne peut être raccourci ou recomposé à partir de ces deux réponses.

Après archivage vérifié et nouvelle autorisation, la revue V7 sur le transport
texte présente toutes les clés au modèle si des motifs de refus ont été prouvés.
Le format keys-en-v3 utilise six valeurs nulles à remplacer par des chaînes.
Une copie du gabarit échoue donc au contrôle. Chaque réponse doit satisfaire
seule les contrôles existants. La consigne appartient à la nouvelle revue.
Les anciennes consignes restent reproductibles pour la vérification des reçus.

### Réponse de Teacher impossible à lire

Quand le poste a terminé la commande et que la réponse complète ne respecte
pas le contrat de verdict, MAX2 archive le reçu avec le motif
`INVALID_VERDICT`. Sur les nouvelles tentatives de la consigne V2, le code
`MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY` indique que Teacher reverra
les mêmes éléments avec une consigne de sortie différente.

Au premier refus, la consigne précise les deux clés JSON et les valeurs permises.
Au second, elle demande une ligne avec le motif avant la décision. Le texte
rejeté ne retourne jamais dans la consigne. Les deux reprises utilisent le
budget existant. Une ancienne archive sans indicateur conserve le format initial.
Le nouveau reçu doit correspondre aux octets de la consigne utilisée.

Le relevé des missions expose `teacher_last_retry` pour la dernière archive
de la revue en cours. `TERMINAL_FAILURE` décrit un échec de commande et
`NOT_SUBMITTED` une réservation jamais envoyée. Une valeur absente ne permet
aucune déduction sur la commande. Aucun de ces états ne vaut approbation.

### Diagnostic isolé et preuve de livraison

Le rapport de stress indique combien de contrôles en mémoire ont réussi
dans `in_memory_contract_checks_passed`. Ce nombre est déjà compris dans
`runtime_tested`. Les 28 contrôles autorisés couvrent notamment la boucle de
correction, la reprise du bail, la restauration isolée et les audits de CORE.
Ils ne certifient ni le poste, ni une restauration réelle, ni une publication.
Un changement de fournisseur, de version, de permissions ou d’entrée impose
un nouvel examen avant exécution automatique.

Exécuter `node --test tests/gen2/offline-capability-stress.test.mjs tests/capability-registry-exhaustive-audit.test.mjs`.
Avec une base de test et sa révision, le test de la boucle peut réussir tandis
que MEL-EVOL-03 reste sans preuve de mission. Sans révision, le diagnostic
refuse de certifier la boucle, même au deuxième passage. Seul le reçu
indépendant du travail MAX2 et son événement durable sur la révision
concernée permettent de confirmer cet objectif.

### Reprise d’une demande de développement du chat

Une coupure pendant la lecture de la candidate peut laisser une demande du chat dans la file ou au stade `COUNCIL_COMPLETE`. En mode local, ce dernier état enregistre les vérifications préliminaires. Le champ `development_allowed` reste faux. Au prochain tour admissible, le superviseur reprend la préparation de la demande d’origine. La feuille de route et la mission interne active gardent leur priorité.

Le superviseur vérifie l’identité de la demande, le mandat de la version, le bail et l’absence de réparation ou de commande déjà engagée. La lecture exige au moins un fichier non vide sur la révision inspectée et une seconde lecture de la tête de branche. Un échec entraîne un délai d’une minute qui double jusqu’à quinze minutes. Les autres demandes éligibles gardent leur tour. Le besoin du Module Lab reste sans activation.

La reprise aboutit au plus à une demande de revue locale `WAITING_TEACHER`. Elle ne délègue ni le calcul, ni la publication. Le suivi dans le chat vérifie le dernier cycle et le reçu du même dossier. Un arrêt, une annulation, un changement d’objectif ou de version invalide une écriture en cours.

Les scénarios de `tests/gen2/max2-owner-preflight-resume.test.mjs` couvrent la coupure, la concurrence et les changements avant écriture sur SQLite. La vérification en exploitation doit suivre le reçu et la décision de Teacher séparément.

### Vérifier la lecture depuis le chat

La demande « Vérifie ton accès au code » déclenche un contrôle borné à un fichier. Pour vérifier aussi la lecture de l’historique des exécutions, demander « Vérifie ton accès au code et les workflows GitHub ». Le contrôle requiert une session autorisée. Il utilise le bus existant et ne lance aucun modèle.

MEL compare la déclaration de `classifySemanticOwnerIntent` dans `src/evolution/semantic-intent.js` à la ligne renvoyée par la recherche. Les deux lectures doivent viser la révision déployée et le dépôt configuré. Le diagnostic exige une recherche complète sur ce fichier et la lecture directe des métadonnées du même dépôt. Une liste d’exécutions ne certifie aucun déploiement.

Le chat renvoie la portée du contrôle, la ligne et des reçus sans extrait de code. Une réponse partielle, un instantané ou un délai dépassé reste explicite. Ce test ponctuel ne change ni les statuts globaux du registre ni le mandat de MAX. Les appels simultanés du même lecteur partagent la sonde de santé jusqu’à sa réponse. La lecture suivante redemande une mesure.

### Contrôle automatique de CORE

Le cycle minute vérifie si le contrôle du fichier de référence est dû. Il nécessite un MAX2 local actif, une version déployée identique à la version autorisée et un dépôt public identifié. CORE réserve une seule lecture dans D1. Le résultat est visible dans la supervision pendant trente minutes au plus. Une lecture incomplète peut être retentée après dix minutes. Une réservation interrompue expire après deux minutes. Un arrêt ou une entrée en maintenance invalide l’enregistrement en cours.

Le journal des capacités reçoit les résultats des trois appels. La synthèse conserve la révision, le numéro du mandat et les indicateurs de concordance. Elle ne contient ni le fichier ni la question du propriétaire. La vérification ne modifie aucun objectif de la roadmap. Voir aussi la directive de compatibilité des modèles dans `docs/WORKERS_AI_DEPRECATION_20261106.md`.

### Recette d’un objectif déjà décrit par un contrat de code

Le préparateur V7 distingue un objectif qui possède une source de preuve et un objectif dont le contrat référence seulement des fichiers de code et de test. Pour ce deuxième cas, il reconstruit l’objectif complet depuis la roadmap. Il vérifie que le test manque sur la candidate, que le profil est libre et que le fichier des preuves contient une seule zone prévue pour cette inscription. Un identifiant cité dans un commentaire ne suffit pas.

La proposition relie le même diagnostic au bus, au profil de vérification et à la source de preuve. Elle inclut sa régression. Cette préparation ne donne aucune autorisation de publication. Après les revues et tests requis, la vérification exige une mission terminée et son événement d’audit sur la révision déployée. Une erreur ultérieure demeure visible. Les exigences de recette matérielle et d’activation des modèles restent distinctes.

La lecture des deux plans V7 expose uniquement des catégories de diagnostic pour une mission et des reçus concordants. La catégorie `REVIEW` indique que la structure permet une revue. La décision appartient toujours au validateur du moteur.

### Contre-vérification du paquet dans le diagnostic local

Pour une mission active au paquet prêt, le diagnostic en lecture seule relit le mandat et les commandes originales sur chacun de ses deux relevés. Il exécute le vérificateur de production avec deux requêtes SELECT autorisées. Les réponses et le mandat restent dans la mémoire de l'exécution. Le rapport indique seulement le résultat, le nombre de reçus concordants ou une cause de rejet connue. Un changement entre relevés invalide le diagnostic.

`RECEIPTS_MATCH` confirme la correspondance des deux plans et, pour une génération locale, de la troisième commande de code. Il ne prouve ni l’exécution des tests, ni le coût mesuré, ni la qualification indépendante du poste. Les champs `live_qualified` et `release_authorized` restent faux.

### Lecture de l’activité dans Professeur

Le panneau d’activité reste devant les panneaux Code et Objectif. Le bouton de fermeture reste accessible pendant le défilement. La touche Échap ferme le panneau quand il a le focus. Le retour au format mobile referme le panneau de bureau.

« Annuler les travaux ouverts » concerne tous les travaux ouverts de MAX et du chat, y compris les travaux en attente. Après confirmation, un seul envoi est possible entre les deux vues pendant l’opération. Le nombre affiché provient de la réponse du service. Sans reçu valide, vérifier l’activité avant toute nouvelle demande.

Sur téléphone, Joindre, Envoyer et Interrompre occupent la même ligne. Vérifier les trois cibles en ouvrant la conversation à 320 × 680 et à 390 × 844 avec la navigation affichée.

### Deux plans reçus et refusés

Le modèle fournit lui-même les neuf champs. Une réponse qui recopie une indication entière, même sans les chevrons, reste refusée. Le contrôle vérifie aussi les réponses vides déguisées en mots courts en plusieurs langues. Les demandes antérieures gardent leur format et leurs octets.

Quand une réponse contredit la décision et que l’autre recopie le gabarit, `MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE` conserve les deux motifs dans le suivi. Le registre oriente la correction vers le plan et son test. Aucune nouvelle commande ne découle du seul diagnostic. La réinspection reste liée à la prochaine révision et au mandat qui lui correspond.

Le relevé en lecture seule LOCAL_ONLY rapporte dans `core_reader_sample` le dernier contrôle de CORE sur le fichier de référence, avec la même durée de validité que dans le chat. Ce contrôle exige la version déployée et le mandat courant. Un résultat absent, périmé ou incohérent reste `UNVERIFIED`. La mesure ne modifie ni le manifeste ni les preuves du test de charge.

### Refus du code de vérification V7

Le plan et la fonction proposée sont deux étapes distinctes. Si le codeur renvoie le gabarit littéral, MAX2 signale `MAX2_PROOF_TEMPLATE_COPIED`. Un objet ambigu ou incomplet reste un refus de format. Les contrôles syntaxiques cherchent des instructions et des assertions dans le code analysé. Ils excluent les commentaires, les chaînes décoratives et les assertions comptées deux fois.

Lorsqu’une mission validée par Teacher rencontre ce refus, un défaut de format ou un périmètre invalide, le suivi de progression peut enregistrer une seule demande de correction par incident ouvert. CORE propose l’inspection du générateur de recettes, du validateur et du test de régression. Le reçu original est conservé. La demande suit le circuit de vérification habituel. Le test en isolation, le contrôle du Council sur les livraisons de MEL et la preuve sur la version déployée restent nécessaires.

Le diagnostic en lecture seule conserve dix lignes. Les phases de planification, d’attente de Teacher, de revue terminée et de correction passent avant les travaux en file ou en attente de dépendance. Ce classement ne change ni la file ni les priorités d’admission.

### Questions sur les blocages dans le chat

Une question courte comme « Pourquoi MAX2_CONTENTION_RETRY_EXHAUSTED ? » consulte `autonomy.status`. Un code du vocabulaire connu peut être expliqué même si le cycle courant signale un autre incident. La confirmation nécessite le rapprochement du cycle avec la mission active et la version du contrôle. Une question seule ne réserve pas le poste, ne relance aucune commande et ne crée aucune mission.

Le panneau Activité affiche séparément un lancement en attente de vérification, un mandat de planification et une pause. La projection de ces états ne contient aucun reçu brut et ne donne aucun droit d’exécution.

### Décisions de Teacher et avancement

Un refus ferme la tentative (`FAILED`). Une demande de révision libère la place si la mission retourne en file (`QUEUED`). Si le moteur conserve la place pour retravailler le plan (`PLANNING`), la mission reste active. L’enregistrement d’un avis négatif ne compte comme aucun progrès du plan. Une approbation fait avancer la planification. Aucun des trois verdicts ne constitue une livraison.

En l’absence de mission active, CORE et le chat peuvent expliquer le dernier avis négatif du cycle. La décision doit correspondre à la mission, à la requête examinée, à la commande locale enregistrée et au contrôle propriétaire de la même version. Le texte privé de la revue reste dans le dossier. Un changement de version, un arrêt propriétaire, un rapprochement ambigu ou un cycle vieux de plus de quinze minutes empêchent de présenter cet avis comme actuel.

Les tests du Teacher local utilisent SQLite et des réponses de poste simulées. Ils vérifient les trois verdicts, la reprise après révision, le comptage des places, le suivi de la consigne et le rejet de preuves incohérentes. Ils ne certifient ni un poste réel ni une publication autonome.

Une réponse qui répète une clé JSON est ambiguë, même sous deux écritures Unicode équivalentes. La revue et la contre-vérification du reçu la refusent. Seule la procédure existante de reprise bornée peut s’appliquer. La ponctuation et les citations dans les conseils de Teacher restent admises.

### Reprise après deux réponses V7 refusées

Pour une recette de preuve, la revue exige la lecture du premier fichier du contrat sur le dépôt et le commit de la candidate. Si la lecture échoue, MAX2 attend une nouvelle lecture avant de solliciter Teacher. Les nouvelles demandes V7 sur le transport `bounded-text-v1` utilisent `keys-en-v2`. La consigne précise les six champs à renseigner sans montrer de réponses vides. Les formats précédents, dont `short-en-v1`, restent liés à leurs demandes d’origine.

Après deux refus de contenu confirmés sur une première paire sans consigne corrective, MAX2 peut conserver une seule fois la place de la mission pour une nouvelle revue. Cette reprise exige une nouvelle version du Worker et un nouveau mandat valide. Le rapprochement porte sur le Teacher, les deux commandes terminées et leurs résultats. Une réponse recevable, une commande incertaine, un changement de contrôle pendant l’écriture ou un arrêt du propriétaire excluent cette priorité. Une seconde paire refusée repasse par la file ordinaire.

Pour les anciennes revues limitées aux fichiers généraux, seuls les défauts de format ou de champ vide peuvent être déduits des deux reçus. Les nouvelles consignes utilisent des catégories fermées. Elles ne reprennent aucune instruction des anciennes réponses. La nouvelle inspection et son accord restent obligatoires.

Les neuf clés courtes désignent les mêmes champs. Aucune valeur ne vient du logiciel. Un doublon, un mélange des deux formats, un chemin différent ou une décision de vérification seule sont refusés. L’analyse, la sélection et la relecture indépendante du paquet utilisent le même décodage. Le diagnostic SQL renvoie uniquement des catégories. `REVIEW` signifie que la vérification du contenu reste nécessaire.

Un plan recevable déclenche au plus la suite permise par son mandat. Le code, les contrôles de comportement, le Council et la publication gardent leurs propres exigences. Les essais locaux avec modèles ou les tests à réponses contrôlées ne qualifient aucune livraison réelle.

### Échec d’une réparation refusée par Teacher

Une réparation du registre peut ne dépendre d’aucun objectif de la feuille de route. Un refus explicite de Teacher ferme cette tentative. Même après un jour et de nouvelles occurrences, le registre conserve son lien et sa demande figée. La rotation hebdomadaire des données préserve le dossier nécessaire à la vérification.

Le contrôle de lancement relit la tâche complète, vérifie son origine et sa génération dans le registre, recalcule son identifiant et rapproche la demande de la commande locale terminée, du plan et du refus. Seule cette tentative peut alors être comptée dans `quarantined_repair_count`. Elle reste dans `historical_failed_count` et garde le statut `FAILED`. Aucune réussite, autorisation ou livraison ne découle de cet isolement. Une tâche non identifiée ou une preuve incomplète continue de bloquer le lancement.

Le diagnostic D1 fournit les nombres de tâches sans objectif par origine, de demandes encore liées et de refus. Ces compteurs orientent l’enquête. Le rapprochement du reçu est effectué séparément par le moteur.

### Contrôle du PC interrompu en cours de mission

Le client Windows classe un refus et une erreur réseau du contrôle dans la même catégorie. Le Worker lit la mission, le mandat, le verrou, la maintenance et le poste dans une transaction D1. La vérification finale couvre les mêmes valeurs. Une prolongation du même verrou est recevable uniquement si son échéance initiale reste valide.

Pour une mission de livraison sous mandat signé encore valide, un échec terminal de ce contrôle sans sortie permet de rendre la place après un nouveau signal valide du PC libre. La transaction archive le dossier et les preuves, retire la délégation de cette tentative et remet la mission au second passage. Elle ne renvoie aucune commande. Toute nouvelle tentative demande une nouvelle revue. Une pause, un retrait de consentement, une sortie partielle ou un résultat incertain excluent cette opération. La conversation consulte séparément l’état réel de maintenance.

### Premier résultat local confirmé et deuxième calcul interrompu après changement de version

Pour les plans locaux V5 à V7, une deuxième commande prise en charge peut échouer après que MAX2 a conservé le premier résultat. Le plan de travail garde alors une étape en cours. MAX2 exige une nouvelle version du Worker et un nouveau mandat valide pour retirer cette ancienne approbation. Il conserve les deux commandes et vérifie leur ordre, les sessions, les entrées, la preuve du premier résultat et le code terminal de la deuxième commande.

Seuls les échecs terminaux confirmés `SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE` et `SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED` sont reconnus dans cette situation. La révocation ne prouve pas sa cause. Une commande en cours, un retrait du consentement local, une preuve altérée ou un arrêt propriétaire empêchent la reprise. Le traitement ne renvoie aucune des deux commandes.

L’archive `mel.max2.interrupted-pair-archive/v1` conserve le point de reprise et les deux preuves. L’approbation devient caduque. Le plan reste non livré. Une nouvelle inspection du Teacher doit précéder toute nouvelle demande et les contrôles de publication restent applicables.

### MAX2 local profiles and total PC load

For model-digest-bound Teacher and development commands, engine 1.5.50 or newer must advertise `max2_observed_cpu_guard_contract=v3` before MEL can use the owner's Balanced or Performance setting. The existing Light, Balanced and Performance profiles target 15%, 35% and 60% of logical processors for thread selection. Rounding and the existing thread cap apply. These are scheduling targets. They do not measure actual CPU usage.

| Saved profile | Minimum free RAM for admission | v3 stop threshold |
| --- | ---: | ---: |
| Light | 2048 MiB | 80% total CPU |
| Balanced | 4096 MiB | 80% total CPU |
| Performance | 7168 MiB | 80% total CPU |

Windows also checks the installed model size and the RAM reserve. The profile does not select another model or grant GPU access. A profile change before claim invalidates the signed request. A change during inference requests cancellation. The existing receipt must be reconciled before further work. Preserve the original plan digest even if the owner subsequently changes the setting. CPU recovery requires the cooldown and a new observation leaving room for the selected target below the threshold.

Legacy v1 and v2 engines retain Light and their respective 15% and 70% guards. Unpinned requests and other applications retain their previous rules. An unavailable status poll leaves the PC indicator waiting for fresh evidence. Neither a green indicator nor an accepted draft proves that the model ran.

The isolated claim matrix exercises 45,045 combinations. Teacher, SQLite, receipt and Windows loopback tests use fixtures. A live rollout requires the official independently verified signing stage, validated publisher, exact script body, an intact recovery copy and a new heartbeat. Check each selected profile with a live local receipt before certifying it. For recovery, pause dispatch, preserve unresolved receipts and use the existing signed recovery process with version checks intact. Never install an unsigned copy or force a downgrade.

### Diagnostic en lecture seule depuis le chat

« Pourquoi MAX2 ne fonctionne pas à 35 % ? » et « Pourquoi le mode PC n’est plus vert ? » interrogent `autonomy.status`. Le panneau et le chat utilisent la même décision locale. Le profil choisi reste inchangé. La réponse distingue la compatibilité du moteur, la charge mesurée et la mémoire libre. Une donnée invalide ou trop ancienne ne permet pas de publier un pourcentage.

Une question sur `MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED` demande une explication et la lecture du cycle. Après une pause ou un changement de mission, le code cité garde sa définition sans être présenté comme un blocage actif. Aucune commande ne part du chat pour effectuer ce diagnostic. Un profil de nouveau disponible exige toujours le reçu d’exécution.

Une question ciblée sur la couleur du mode PC affiche la mesure utile et la pause éventuelle. Un profil disponible peut coexister avec un voyant rouge lorsque le pont d’exécution n’a pas confirmé sa présence dans la dernière minute. Le chat reprend la même observation que le voyant et indique la source de la lecture. Le bilan de supervision reste accessible avec « Diagnostic de MAX2 ».

### Lecture du dépôt depuis le Worker

Le runtime Cloudflare refuse `redirect: 'error'` à la construction de la requête. Les lecteurs GitHub de CORE et MAX2 emploient `manual` et rejettent les redirections. Un instantané du relais conserve sa provenance. Seule une lecture directe du bon dépôt peut confirmer `repository_live`.

Le test `tests/max2-github-read-workerd.test.mjs` exécute les lecteurs et le bus de capacités dans workerd avec des réponses HTTP contrôlées. Il vérifie le dépôt, les exécutions GitHub, la branche et les fichiers à la révision inspectée. Seule une réponse 404 de l’API sur un chemin épinglé, suivie d’une confirmation du commit, peut établir son absence. Le contrôle en production reste distinct et porte sur la révision déployée.

## Revue en attente du profil et contrôle de la boucle de correction

Le créneau unique peut passer temporairement de Teacher à `MEL-EVOL-03`.
Le déclencheur est un refus de profil avant envoi, pour une mission interne
de la roadmap encore admissible. La prochaine tâche choisie par l’ordonnanceur
doit déjà être `evolution.proof-loop.verify` avec une preuve manquante sur
la version courante. Une demande ciblée du propriétaire, une réparation
prioritaire ou une commande incertaine ne cèdent pas leur place.

1. Le cycle conserve la demande, le plan et la version de la mission. La
   transition vers `WAITING_DEPENDENCY` vérifie dans la même écriture le
   propriétaire, le bail, la révision du travail et les commandes en cours.
   `MAX2_TEACHER_PROOF_TURN_RESERVED` ne compte aucun progrès.
2. Le cycle suivant utilise le circuit ordinaire `VERIFY_RUNTIME`. Seul le
   rapprochement du reçu et de son événement d’audit sur la version déployée
   établit la preuve logicielle. Cette preuve couvre le test de correction
   en mémoire et ne qualifie ni le PC ni une publication autonome.
3. Après la tentative, ou après cinq minutes sans admission, la même demande
   retrouve le créneau libre sous contrôle du mandat et des prérequis.
   `MAX2_TEACHER_PROOF_TURN_RETURNED` ne vaut aucun avis de Teacher.
   L’envoi éventuel exige un nouveau cycle et le contrôle habituel du PC.
   Un marqueur limite cette cession à une fois par mission et version.

Au moment de la cession et du retour, le plan est comparé au contenu
enregistré. Les espaces de mise en forme et les chaînes Unicode échappées
peuvent varier entre deux versions. Des clés en double rendent la lecture
ambiguë et bloquent la transition. L’écriture compare ensuite le texte exact
relu, y compris les listes de fichiers et de tests et le correctif. Toute
modification concurrente impose une nouvelle lecture.

Seul le mandat vérifié désigne le PC de cette mission. Une commande d’un
autre poste enregistré ne bloque pas ce test en mémoire. Les reçus partagés
restent contrôlés sur tous les postes. Une inscription inconnue, une commande
en attente, prise en charge ou en cours sur le PC désigné conserve le créneau
de Teacher avec `MAX2_TEACHER_PROOF_TURN_DEVICE_BUSY`.

Pour ce test uniquement, une ancienne ligne `RUNNING` peut être distinguée
d’une exécution en cours. La création et toute prise en charge doivent précéder
la mission et dater d’au moins dix minutes. Le plan doit satisfaire le contrôle
des commandes indépendantes, sans étape de modèle ni clé en double. Le PC
doit toujours être autorisé et avoir signalé une file libre dans les vingt
dernières secondes. La transition revérifie ces conditions dans son écriture.
Elle ne modifie aucune commande et ne rend aucun poste disponible pour un envoi.

Le voyant indique la version nécessaire quand le PC est connecté mais que
son moteur ne prend pas en charge le profil choisi. Il reste inactif.
Un reçu distant incertain impose un rapprochement. L’absence de confirmation
de l’écriture reste signalée par `MAX2_LOCAL_TEACHER_PARK_UNVERIFIED`.
Le contrôle suivant relit la file. Il ne relance aucune commande incertaine.
Aucun de ces états ne change le profil du poste ou sa version.

La pause propriétaire reste prioritaire. Pour un retour arrière planifié,
attendre la restitution du créneau avant de revenir au Worker précédent.
En cas de doute, conserver la pause et la ligne D1 entière pour rapprochement.
Ne jamais reconstituer un avis ni rejouer une commande depuis un message du chat.

Les scénarios de régression sont enregistrés dans
`tests/gen2/max2-local-teacher-review.test.mjs` via
`tests/helpers/max2-teacher-proof-turn.mjs`.

## Contrat V7 des tests produits par le codeur

Les nouvelles revues de recettes logicielles indiquent `local_proof_result=ok-v1`.
Teacher voit ce choix et le codeur reçoit le contrat de sortie. L’absence de
cette option conserve le texte des demandes historiques. Aucun ancien reçu
ne reçoit une nouvelle empreinte ni un nouvel avis.

Le diagnostic prend un objet vide et doit vérifier les preuves disponibles
dans son environnement. Sa sortie inclut uniquement le booléen obligatoire
`ok`. Le nouveau test exerce cette même capacité avec des données distinctes
de réussite et de refus. Le contrôle structurel accepte les appels directs
au bus dans des tests asynchrones Node, y compris via des constantes locales.
Il rejette notamment un test désactivé, une assertion sans rapport ou une
promesse de refus que le test n’attend pas.

Dans le seul module de test neuf, le générateur complète un troisième
argument absent par `{owner:'max2-test',permissions:[]}` sur les appels
reconnus. Un contexte explicite reste intact. Le test doit aussi passer
une seconde analyse sans aucune retouche. Le code de production ne reçoit
aucun droit. Les règles de sécurité et les autorisations du bus restent
identiques.

Le contrôle structurel ne peut pas démontrer la validité métier d’un test.
L’essai de référence utilise la définition produite et une fonction écrite
pour le test sur le bus réel avec SQLite en mémoire. Il vérifie le passage
dans la fonction, le refus attendu, l’audit et l’invalidation sur changement
de version ou d’événement. Les propositions d’un modèle restent soumises aux
tests isolés de la candidate, à la revue et aux contrôles de publication.

### Quand une recette V7 complète une preuve existante

Une vérification peut réussir alors que l’objectif reste incomplet. Pour
`GEN2-06`, il faut encore des exécutions réussies de `conversation.list`
et `conversation.get`. Une nouvelle recette doit fournir en plus un reçu
lié au déploiement actif, à la mission terminée et à son événement d’audit.

L’activité distingue l’exécution réussie et les reçus encore attendus.
Le superviseur laisse ces dépendances fermées et peut choisir une autre
mission. Il relit les preuves au cycle suivant sans réexécuter le diagnostic
tant que son reçu reste valide. Une nouvelle révision, un audit non concordant
ou un échec ultérieur obligent à recontrôler la preuve concernée.

La suite `tests/max2-registered-proof.test.mjs` exerce cette transition sur
le bus avec SQLite en mémoire et vérifie les associations par objectif dans
une seule requête. Les profils de ce test sont temporaires. Aucun appel de
production ni reçu de matériel ne résulte de ces essais.

### Vérification des objectifs MEL-SEC-03 et MEL-REL-02

Après une lecture concordante du fichier de référence, CORE vérifie la CI de la révision déployée. Le contrôle réutilise la réservation de lecture, limitée à une observation par demi-heure après un succès. Il effectue au plus cinq lectures supplémentaires sur le dépôt GitHub configuré, sans texte du chat ni appel de modèle.

Pour chaque révision, le reçu doit identifier la suite complète sur la branche candidate, les étapes de sécurité et les deux pièces GitHub non expirées, puis la publication depuis main. La CI doit avoir réussi avant le début de la mise en production. CORE compare les métadonnées des pièces et les résultats des étapes. La vérification du contenu des archives reste à la charge de la procédure de publication. Les lectures ordinaires de l’historique ne valident aucun de ces deux objectifs.

GitHub classe les demandes par date de création. La lecture accepte une liste complète de cinq exécutions au plus, avec un seul succès par workflow. Une autre demande peut uniquement avoir été annulée avant la fin de ce succès sur la même branche et la même révision. Une tentative encore ouverte, une erreur ou une chronologie ambiguë laissent la preuve en attente.

Un reçu sans événement du bus, une révision différente ou un arrêt pendant le contrôle empêchent de valider la preuve. La consultation se fait en lecture seule. Elle ne modifie ni le mandat de MAX2 ni les exigences du Council. Voir également [la directive sur les modèles](WORKERS_AI_DEPRECATION_20261106.md).

### Reçu Teacher après un changement de mandat

Le moteur, l’exécuteur de la commande et le contrôle périodique peuvent
chacun être le premier à constater une expiration avant prise en charge.
Les trois codes reconnus sont `MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED`,
`COMPANION_SOVEREIGNTY_TIMEOUT` et `COMPANION_PERIODIC_RECEIPT_EXPIRED`.
Les deux derniers conservent le plafond habituel de deux reprises.

Pour rapprocher une ancienne commande, Teacher exige le statut terminal
`FAILED`, une échéance atteinte, une prise en charge et un résultat tous deux
absents, et une correspondance exacte du poste, de la session, de la mission,
du modèle, de la demande et du plan. Une annulation reste distincte.
L’écriture D1 revérifie la même ligne de commande, le mandat et la mission
en même temps que le bail. Un changement pendant la lecture empêche
l’archivage. Un nouveau contrôle doit alors repartir des données courantes.

Si la candidate a changé, Teacher conserve le reçu et demande une nouvelle
inspection. Sur la même candidate, le cycle archive la tentative si le
plafond le permet. Il ne valide aucun plan et ne renvoie aucune commande.
Les deux cas sont exercés sur SQLite avec des changements simultanés
dans `tests/helpers/max2-teacher-expiry.mjs`, depuis la suite Teacher.

## Revue locale pendant une livraison et après une interruption CPU

Sous mandat signé de préparation d’une candidate, Teacher ne lance aucune
nouvelle inférence si la branche vérifiée et le Worker autorisé diffèrent.
Le code `MAX2_LOCAL_TEACHER_RELEASE_PENDING` indique une attente de version.
Chaque cycle relit la branche et le mandat. Une commande existante est
toujours rapprochée avant ce contrôle. Un changement supplémentaire de la
branche invalide la demande. Quand les versions concordent, la demande
encore valable peut partir après les contrôles normaux du poste et du bail.

Pour une correction CORE, trois échecs terminaux dont une interruption CPU
peuvent déclencher une seule revue plus courte. Le mode
`MEL_MAX2_TEACHER_CPU_RECOVERY=COOLDOWN_AND_ROTATE` et la reprise Teacher
doivent être actifs. Les trois commandes doivent appartenir à la même
demande et être distinctes, ordonnées, sans sortie et vérifiables.
Deux minutes après la dernière fin, une nouvelle mesure de charge doit
autoriser la reprise. La mission revient en planification. La nouvelle
inspection, l’avis de Teacher et la préparation du travail sont des étapes
séparées. Une commande incertaine, un changement de preuve ou un arrêt
du propriétaire interdisent cette reprise. Aucun droit de publication
supplémentaire ne résulte de ces contrôles.

### Changement de version pendant une revue locale

Pour une mission de préparation de code sous mandat signé, le dépôt, le serveur autorisé et la cible de la revue doivent désigner la même version. MAX2 rapproche d’abord toute commande déjà enregistrée. Une lecture du dépôt ne suffit jamais à autoriser l’exécution.

- Avant la première demande à Teacher, `MAX2_LOCAL_TEACHER_RELEASE_PENDING` conserve la demande tant que la version candidate diffère de la version autorisée.
- Après l’avis de Teacher, `MAX2_LOCAL_APPROVED_RELEASE_PENDING` indique une divergence de versions. Si MAX2 la constate avant la conversion du mandat en autorisation de planification, il conserve le mandat. Il revérifie aussi l’état complet du contrôle propriétaire au moment de cette conversion.
- `MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED` signale une lecture distante non concluante. MAX2 réessaie la lecture au prochain cycle admissible. Il ne lance aucune commande de plan sur cette seule observation.

Si la branche revient sur la version approuvée, les vérifications ordinaires reprennent. Si une nouvelle version est déployée et autorisée, la réinspection vérifie et archive l’ancien avis avant une nouvelle revue. Le diagnostic rapproche la demande active d’un seul reçu parmi les reçus conservés. Une comparaison absente reste inconnue.

Un plan déjà engagé, une commande au résultat incertain et un paquet préparé conservent leurs contrôles de rapprochement propres. Une attente de version ne compte ni comme une exécution ratée ni comme un progrès. La qualification indépendante du poste et les contrôles de livraison restent requis.

Lorsque huit reçus sont déjà présents, seule une approbation devenue obsolète lors d’un changement de serveur et de mandat peut être rangée avec sa revue. Cette opération concerne une mission sans plan commencé. Elle compare la réponse de Teacher, la commande, la session, l’état de la mission et le contrôle propriétaire lors de la même écriture. Si l’historique est incomplet, MAX2 conserve le journal actif. La limite de huit entrées actives et la limite de vingt avis historiques restent en vigueur.

Pendant une publication, la preuve de sauvegarde conserve trois tentatives au maximum. Un refus explicite de l’authentification temporaire entraîne une attente de 15 puis 45 secondes. Une interruption de transport interrompt la séquence. Après un retour arrière, une divergence entre les lectures de version autorise une dernière vérification complète avant tout accès à D1. Un changement après cette première preuve stable bloque toujours la finalisation.

### Première proposition de correction CORE

Quand le poste exige le transport texte, Teacher inscrit `fields-v3` dans toute nouvelle demande de correction V6 du registre des incidents. Chaque modèle reçoit les neuf noms de champs, la source et le test inspectés, la version, l’objectif et l’avis de Teacher. Aucun exemple de réponse à trous ne lui est proposé. Une étiquette recopiée seule dans un champ descriptif ou une ancienne indication recopiée entraîne le diagnostic `TEMPLATE`. Le second plan fait l’objet de sa propre validation. Une commande réussie prouve la réception de la réponse. Seul un plan qui passe les contrôles de contenu peut servir à la préparation du code.

Les consignes antérieures conservent leurs octets et leurs empreintes. Vérifier les reçus avec le format enregistré dans la demande. Pour un retour arrière, restaurer la version précédente par le circuit officiel et conserver les demandes de format inconnu en attente de rapprochement. Toute demande suivante reste soumise au mandat actif, au contrôle de la branche et au nouvel avis de Teacher. Les limites de contexte, LOCAL_ONLY et l’arrêt propriétaire restent applicables.

### Reprise après deux plans refusés et une réponse incomplète

Une correction prioritaire de CORE peut avoir deux réponses inutilisables, puis une première réponse incomplète lors de la revue suivante. Le reçu terminal doit attester l’échec du calcul épinglé, sans sortie. L’erreur ne permet pas de trancher entre un modèle inattendu et une fin de réponse incorrecte. Un résultat inconnu reste en attente de rapprochement.

Après changement de version déployée et renouvellement du mandat, MAX2 vérifie les deux avis de Teacher, les deux premiers calculs et le calcul interrompu. Il conserve les réponses refusées et archive le dernier échec dans une seule écriture conditionnelle. Un changement de reçu, de mission ou de commande du propriétaire invalide cette écriture. Teacher doit inspecter à nouveau la même mission avant toute nouvelle planification. Le diagnostic de la paire reste disponible pour la nouvelle consigne. Aucune commande précédente n’est rejouée. Une seconde interruption ne donne aucun droit de recommencer indéfiniment. Le retour à une version antérieure conserve les archives et impose la réconciliation des formats inconnus.

### Rechercher la cause d’un incident local

Pour une correction prioritaire du registre de CORE, le sélecteur cherche le code d’erreur exact de l’en-tête dans les chaînes JavaScript des fichiers déjà retenus. Il privilégie la condition concernée et une assertion qui mentionne le même code. Un commentaire, une sous-chaîne ou une mention dans le détail de l’incident n’établissent aucune correspondance. Les chemins revus, la taille du contexte et les empreintes des extraits restent obligatoires. Sans correspondance exploitable, le classement structurel existant reste disponible. Le classement ne prouve pas à lui seul la cause du défaut.

Vérifier cette sélection avec les tests de `tests/gen2/max2-structural-focus.test.mjs` et la relecture des reçus avec `tests/gen2/max2-local-step.test.mjs`. Une réponse JSON composée de noms de types ou d’une même expression répétée pour les six détails du plan est refusée sous `fields-v3`. Le diagnostic en lecture seule signale aussi cette recopie. Le format historique des requêtes enregistrées reste inchangé.

### Après plusieurs plans inutilisables pour un même incident CORE

Une première paire refusée puis une réponse incomplète peuvent conduire à une nouvelle revue. Si le premier calcul de cette troisième revue se termine à nouveau sans réponse complète, ou si les deux réponses sont refusées, la mission peut céder sa place à une autre. Cette transition exige une nouvelle version autorisée et un nouveau mandat. Un simple heartbeat ne crée aucune autorisation.

MAX2 vérifie à nouveau les trois avis de Teacher, les quatre ou cinq commandes de plan et les données de l’incident. L’écriture D1 compare les reçus bruts, la version du registre et la demande enregistrée, sous contrôle du mandat et du verrou de la mission. Une commande en cours, un résultat ambigu, une preuve modifiée ou un arrêt du propriétaire empêchent le report.

Le code `MAX2_LOCAL_PLAN_DEFERRED` indique que la mission conserve son identifiant et ses archives au second passage. Aucun calcul ne repart pendant cette transition. Les autres missions peuvent obtenir leur propre inspection au cycle suivant. La correction reste à prouver. Une réponse valable dans la paire exclut le motif de double refus.

### Mandat de livraison et validation du code

Le propriétaire peut signer `DELIVER_LOCAL_MAX2` dans le workflow de lancement local après une publication vérifiée. Le choix reste actif jusqu’à son arrêt. Les options de planification et de brouillon conservent leurs limites initiales. Le mandat de livraison est attaché aux modèles locaux, au poste, au contrôle du propriétaire et à la version approuvée. Un changement de version exige une nouvelle lecture de l’état du déploiement, puis une revue Teacher adaptée. L’arrêt invalide la décision.

* Le pont revalide les commandes locales, le poste, la mission et Teacher. Une seule prise de commande est permise. Les tests de syntaxe et la suite demandée doivent réellement s’exécuter.
* En cas de succès, la promotion vérifie le reçu du pont GitHub, la révision exacte de la candidate, sa CI et le contrôle propriétaire. Aucun avis du Council n’est enregistré pour cette voie. Les contrôles de sauvegarde et de publication restent applicables.
* Un échec de test confirmé avant application déclenche une consultation de deux modèles locaux du Council. Chaque modèle reçoit les catégories de tests, sans journaux privés. Seule une catégorie de correction entre dans la revue suivante. La révision rejetée reste archivée. La même mission repasse par Teacher, la préparation du code et les tests, dans la limite de réparation existante.
* Un résultat absent, une interruption de transport ou un échec de publication ne prouvent pas un échec de test. Vérifier le reçu avant toute autre tentative. Une CI rouge après application reste gérée par le traitement des échecs de candidate.

Les tests isolés utilisent SQLite et des réponses modèles contrôlées. Ils vérifient le protocole et ne prouvent aucune livraison réelle du poste.
