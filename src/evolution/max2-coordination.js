import {isBoundedIncidentPlan,proofQuestionText,validProofFields,PROOF_DETAILS,PROOF_SHORT_LINES} from './max2-local-plan-json.js';
import {validIncidentLearningQuestions} from './max2-incident-learning.js';
import {candidateLaunch} from './max2-candidate-qualification.js';
// CORE's interpretation of MAX2 receipts. No decision here can authorize a
// model, a second submission, a publication or a change to the owner latch.
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {normalizeMax2OwnerCutover} from './max2-owner-cutover.js';
import {readMax2OwnerActionRequest} from './max2-owner-action-request.js';
import {isMax2RetryRound} from './max2-retry-round.js';
import { MAX2_RETIRED, max2LegacyExecutionRetired } from './max2-retirement.js';

// Projection for CORE only. The executor rechecks the lease, job, revision,
// consent and PC independently. No raw device, credential or launch digest.
export function max2Access(env,control,now=Date.now()) {
  // Retired generation is observation-only, regardless of old flags or mandates.
  // Never inspect the historical cutover to derive a new permission.
  if(max2LegacyExecutionRetired(env))return {scope:'OBSERVE',code:MAX2_RETIRED,
    message:'MAX2 est retiré. Je peux consulter les reçus historiques ; aucun mandat MAX2 ne peut être utilisé.'};
  const deployed=String(env?.MEL_DEPLOYED_GIT_SHA || (typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'')).toLowerCase();
  const observation='Je peux lire les incidents et surveiller les cycles.';
  const wait=message=>({message:observation+' '+message,scope:'OBSERVE'});
  if(control?.owner_stopped===true)return wait('Arrêt propriétaire actif. Seul un lancement explicite peut le lever.');
  if(control?.paused!==false || control.max_autonomy!==true)return wait('Pour relancer la file, utilise le bouton MAX2 sur la version en cours.');
  // Autonomie complète : on ignore le re-authorization sur nouvelle version
  if(env.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||env.MEL_MAX2_RUNTIME_ENABLED!=='true'||env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')
    return wait('Le moteur local doit être activé sur la version déployée.');
  const cut=normalizeMax2OwnerCutover(control.max2_cutover);
  const intent=control.max2_one_click_intent;
  const planning=intent?.workerSha===deployed&&max2OneClickIntentMatches(intent,control,readMax2OneClickPolicy(env),now);
  const mission=cut && cut.workerSha===deployed && cut.ownerControlVersion===control.owner_control_version &&
    cut.launchGateDigest===control.launch_gate_digest && cut.approvedAt<=now && now<cut.expiresAt &&
    cut.executionPolicy==='LOCAL_ONLY' && !control.repair_invalid;
  if(!planning&&!mission)return wait('Je dois vérifier ou renouveler le mandat local avant une nouvelle commande.');
  const expires=planning?intent.expiresAt:cut.expiresAt;
  const signed=candidateLaunch(env,control);
  const candidate=mission&&cut.localPublication===true&&
    (env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED==='true'||(signed&&cut.candidateSha===deployed&&
      JSON.stringify(control.max2_one_click_review?.candidateScope)===JSON.stringify(signed)));
  const scope=candidate?'CANDIDATE':planning&&signed?'CANDIDATE_PENDING':'PLAN';
  if(signed?.deliveryRun&&(candidate||planning))return {scope,expires,delivery:true,
    message:observation+' Je peux préparer le code, le faire tester et poursuivre la livraison après validation. Je sollicite le Council en cas d’échec.'};
  const message=scope==='CANDIDATE_PENDING'?'Une proposition locale est autorisée sous réserve de vérifier Teacher et la version du code.':
    scope==='PLAN'?'Mon mandat local couvre la planification et la préparation de code.':'Mon mandat couvre la préparation locale de code sous contrôle Teacher. Le pont de publication reste à qualifier.';
  return {scope,expires,message:observation+' '+message+' Je ne peux pas autoriser seule une mise en production.'};
}

const rules = new Map();
function rule(decision, blocked, message, ...codes) {
  for (const code of codes) rules.set(code, {decision, blocked, message, replay:false});
}
rule('KEEP_RECEIPT', true, 'Le poste a confirmé la fin de l’ancienne exécution locale. J’ai isolé son reçu sans valider le résultat. Au prochain cycle, je vérifierai les autres demandes.',
  'MAX2_LOCAL_INFERENCE_ISOLATED');
rule('KEEP_RECEIPT', true, 'Cette demande correspond à une inférence isolée sans résultat. Je conserve sa trace et je bloque tout renvoi identique.',
  'MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED');
rule('KEEP_RECEIPT', true, 'Une commande déjà prise en charge a dépassé son délai. Son résultat reste inconnu. Je vérifierai son reçu au prochain cycle avant de reprendre, sans la renvoyer.',
  'MAX2_LOCAL_CLAIM_OVERDUE');
rule('WAIT_FOR_SLOT', true, 'Après cinq tentatives, je n’ai pas pu réserver le poste. Aucune commande envoyée pour cette demande. Au prochain cycle autorisé, je vérifierai les reçus et reprendrai si la place est libre.',
  'MAX2_CONTENTION_RETRY_EXHAUSTED');
rule('KEEP_RECEIPT', true, 'Le cycle a dépassé son délai. Au prochain cycle, je vérifierai la dernière étape et les reçus du PC avant de reprendre. Je ne renverrai aucune commande dont le résultat reste incertain.',
  'AUTONOMY_TICK_TIMEOUT');
rule('KEEP_RECEIPT', true, 'La commande a échoué. Je conserve son reçu et je bloque le renvoi. Une nouvelle tentative exige une revue et un mandat valides.',
  'MAX2_LOCAL_TERMINAL_FAILURE');
rule('KEEP_RECEIPT', true, 'La vérification de l’autorité est indisponible. Conserver le reçu, vérifier la connexion et le mandat avant toute nouvelle demande. Aucun rejeu.',
  'MAX2_LOCAL_AUTHORITY_CHECK_UNAVAILABLE');
rule('KEEP_RECEIPT', true, 'La réponse du modèle au plan est incomplète. Je conserve le reçu sans renvoyer la commande. Je vérifierai la version, le mandat et la revue de Teacher avant une nouvelle demande.',
  'MAX2_LOCAL_PLAN_RESULT_INCOMPLETE');
rule('KEEP_RECEIPT', false, 'Le PC n’a pas confirmé le contrôle pendant le calcul. J’ai archivé les reçus sans renvoyer la commande. La mission reste au second passage avec une nouvelle revue Teacher. La file est libre.',
  'MAX2_LOCAL_CONTROL_INTERRUPTED');
rule('KEEP_RECEIPT', false, 'Aucun plan utilisable après plusieurs revues. J’ai conservé les reçus et remis la mission au second passage. Je vérifierai les autres missions avant toute nouvelle revue.',
  'MAX2_LOCAL_PLAN_DEFERRED');
rule('KEEP_RECEIPT', false, 'Les plans proposés restent invalides. Je garde la mission ouverte avec ses reçus et je passe aux autres objectifs disponibles.',
  'MAX2_LOCAL_PLAN_RETRY_LIMIT');
rule('KEEP_RECEIPT', false, 'Le plan est validé mais plusieurs essais de code ont échoué. J’ai conservé les reçus et remis la mission au second passage. Les autres objectifs peuvent avancer.',
  'MAX2_LOCAL_CODE_DEFERRED');
rule('KEEP_RECEIPT', false, 'Les essais de code sont épuisés pour cette mission. Elle reste ouverte avec ses reçus. La place est libre pour une autre mission.',
  'MAX2_LOCAL_CODE_RETRY_LIMIT');
rule('KEEP_RECEIPT', true, 'Une commande du poste reste à rapprocher du plan. Je vérifierai son état au prochain cycle. Aucune commande ne sera renvoyée pendant ce contrôle.',
  'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED');
rule('KEEP_RECEIPT', true, 'Un reçu local reste en attente de vérification. Je le rapproche de la commande à chaque cycle sans la renvoyer.',
  'MAX2_LOCAL_RECEIPT_SLOT_PENDING');
rule('KEEP_RECEIPT', true, 'J’ai rapproché le reçu local de la commande terminée. Au prochain cycle, je revérifie le mandat et le plan sans rejouer la commande.',
  'MAX2_LOCAL_RECEIPT_SLOT_RECONCILED');
rule('REVIEW',true,'Aucun format de plan admissible ne reste sur cette version candidate. Je conserve les preuves et bloque leur rejeu. Une stratégie différente doit être validée avant toute nouvelle demande.',
  'MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED');
rule('REVIEW',true,'La mémoire des stratégies rejetées est indisponible. Je bloque le rejeu jusqu’à vérification de cet historique et du mandat en vigueur.',
  'MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE');
rule('REVIEW',true,'Le Council local ne dispose pas d’un quorum indépendant qualifié. La revue stratégique reste en attente, sans rejeu ni recours au cloud.',
  'MAX2_STRATEGY_COUNCIL_LOCAL_QUORUM_REQUIRED');
rule('REVIEW',true,'Teacher a refusé le plan. Cette tentative est close. Il faut revoir le périmètre et le test attendu avant toute autre proposition.',
  'MAX2_LOCAL_TEACHER_REJECTED');
rule('REVIEW',true,'Teacher demande une révision du plan. Son avis doit être repris dans la prochaine inspection. Le code reste en attente.',
  'MAX2_LOCAL_TEACHER_REVISION_REQUIRED');
rule('CHECK_TEACHER', true, 'Le plan a reçu un avis favorable, mais le reçu Teacher ne permet pas de poursuivre avec la version et le mandat actuels. Au prochain cycle, je vérifierai si je peux reprendre l’inspection sans renvoyer de commande.',
  'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED');
rule('PLAN_ONLY', false, 'Le mandat local est étendu. La préparation de code est autorisée sous contrôle Teacher.',
  'MAX2_LOCAL_PLANNING_ONLY_COMPLETE', 'MAX2_LOCAL_PUBLICATION_DISABLED');
rule('CHECK_PUBLICATION', true, 'Je conserve le paquet. Je dois relire la version candidate avant de confirmer que la revue reste valable.',
  'MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED');
rule('QUALIFY_CANDIDATE', true, 'Le pont attend une qualification indépendante sur le poste réel. Je dois vérifier les reçus des deux plans, le code, les tests et la version candidate avant de publier.',
  'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED','MAX2_LOCAL_BRIDGE_PUBLICATION_NOT_QUALIFIED');
rule('CHECK_PUBLICATION', true, 'Le paquet ne correspond pas aux preuves enregistrées. La publication reste suspendue jusqu’à une vérification du contenu et des tests.',
  'MAX2_BRIDGE_RECEIPT_UNVERIFIED','MAX2_LOCAL_PUBLICATION_PROOF_INVALID');
rule('RECONCILE', true, 'Résultat non vérifié. Je conserve la réservation et je dois rapprocher la commande de son reçu avant toute suite.',
  'MAX2_LOCAL_OUTCOME_UNKNOWN', 'MAX2_LOCAL_RESULT_UNVERIFIED', 'MAX2_LOCAL_FAILED_WITHOUT_RECORDED_CLAIM');
rule('WAIT_FOR_PC', false, 'La mémoire libre du PC est insuffisante. Je la vérifierai à nouveau au prochain cycle avant de lancer le modèle local.',
  'INSUFFICIENT_FREE_RAM','LOCAL_AI_INSUFFICIENT_FREE_RAM');
rule('WAIT_FOR_PC', false, 'Le processeur du PC est trop sollicité. Je contrôlerai sa charge au prochain cycle.',
  'PC_CPU_BUSY','LOCAL_AI_PC_CPU_BUSY');
rule('WAIT_FOR_PC', false, 'Un autre calcul occupe le poste. Je vérifierai au prochain cycle si le moteur local est encore occupé.',
  'COMPUTE_BUSY','LOCAL_AI_COMPUTE_BUSY');
rule('WAIT_FOR_PC', false, 'Le PC donne la priorité à ton activité. Je vérifierai au prochain cycle si le calcul local peut reprendre.',
  'PC_PRIORITY','LOCAL_AI_PC_PRIORITY');
rule('WAIT_FOR_PC', false, 'Le moteur local est hors ligne. Je contrôlerai sa disponibilité au prochain cycle.',
  'LOCAL_AI_ENGINE_OFFLINE');
rule('WAIT_FOR_PC', false, 'Je vérifie le profil sélectionné et la compatibilité du moteur Windows à chaque cycle. Les profils Équilibré et Performances exigent le contrat MAX2 v3.',
  'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');
rule('WAIT_FOR_PC', false, 'Je n’ai pas de mesure récente et valide des ressources du PC. Je vérifierai la prochaine mesure avant de lancer le modèle.',
  'COMPUTE_TELEMETRY_STALE','COMPUTE_TELEMETRY_MISSING','COMPUTE_TELEMETRY_INVALID',
  'LOCAL_AI_COMPUTE_TELEMETRY_STALE','LOCAL_AI_COMPUTE_TELEMETRY_MISSING','LOCAL_AI_COMPUTE_TELEMETRY_INVALID');
rule('WAIT_FOR_PC', false, 'J’attends les ressources du PC. Le prochain cycle vérifiera à nouveau leur disponibilité.',
  'MAX2_LOCAL_TEACHER_COMPUTE_WAIT', 'MAX2_LOCAL_COMMAND_COMPUTE_WAIT','MAX2_LOCAL_COMPUTE_WAIT');
rule('REINSPECT', true, 'Le contexte dépasse la capacité du modèle. Revoir un périmètre plus petit avec Teacher, conserver les preuves et ne pas renvoyer la même commande.',
  'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE','MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE');
rule('REINSPECT', true, 'La lecture du fichier cible est incomplète. Je dois vérifier le chemin et la révision avant la revue de Teacher.',
  'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE');
rule('REINSPECT', true, 'Le PC ne déclare pas le format de plan demandé. Il faut faire valider par Teacher un nouveau plan JSON compatible avant tout envoi.',
  'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE');
rule('REINSPECT', true, 'La recette ne correspond pas au contrat vérifié. Je dois comparer le point parent, les fichiers inspectés et le test attendu avant une nouvelle revue.',
  'MAX2_PROOF_SCOPE_INVALID');
rule('REINSPECT', true, 'Le codeur a renvoyé le modèle à remplir. Aucun correctif utilisable. Je dois revoir la consigne et vérifier que le code et son test sont complets.',
  'MAX2_PROOF_TEMPLATE_COPIED');
rule('REINSPECT', true, 'Le correctif proposé ne respecte pas le format de la recette. Je dois vérifier le booléen ok et tester le même diagnostic avec et sans preuve.',
  'MAX2_PROOF_EDITS_INVALID');
rule('REINSPECT', true, 'Le plan obsolète a été archivé. Je dois vérifier la nouvelle inspection Teacher et son mandat avant tout envoi, sans réutiliser l’ancien avis.',
  'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED');
rule('RECONCILE', true, 'La preuve de sauvegarde du plan archivé manque. Je dois rapprocher le journal et la tâche avant toute reprise.',
  'MAX2_LOCAL_TEACHER_STALE_WRITE_UNVERIFIED','MAX2_LOCAL_TEACHER_RECONCILIATION_REQUIRED');
rule('RECONCILE', true, 'Le résultat de Teacher reste inconnu. Je vérifie le reçu d’origine sans renvoyer la demande ni valider le plan.',
  'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN');
rule('RECONCILE', true, 'Je dois rapprocher le journal de Teacher, la commande et la version du plan. Je suspends le renvoi tant que ces preuves ne concordent pas.',
  'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED','MAX2_LOCAL_TEACHER_RECEIPT_ABSENT',
  'MAX2_LOCAL_TEACHER_RECEIPT_RECONCILIATION_REQUIRED','MAX2_LOCAL_TEACHER_RESULT_UNVERIFIED',
  'MAX2_LOCAL_TEACHER_ARCHIVE_UNVERIFIED','MAX2_LOCAL_TEACHER_PERSISTENCE_UNVERIFIED',
  'MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED');
rule('RECONCILE', true, 'Je n’ai pas pu confirmer la mise en attente de la mission. Je vais relire la file, le mandat et les reçus sans renvoyer de commande.',
  'MAX2_LOCAL_TEACHER_PARK_UNVERIFIED');
rule('WAIT_FOR_PC', false, 'Le profil du PC bloque la revue. Une commande attend son résultat. Je conserve la demande Teacher et je vérifierai la file avant le test logiciel.',
  'MAX2_TEACHER_PROOF_TURN_DEVICE_BUSY');
rule('FOLLOW_COMMAND', false, 'J’ai remis la mission en file après trois réponses locales incomplètes. Je vais relire le code et demander à Teacher un avis plus court. Aucun plan n’est encore validé.',
  'MAX2_PARKED_TEACHER_REINSPECTION_QUEUED');
rule('FOLLOW_COMMAND', false, 'Le profil du PC bloque la revue. J’ai conservé la demande Teacher pour laisser passer le test de la boucle de correction sur cette version. Le résultat reste à vérifier.',
  'MAX2_TEACHER_PROOF_TURN_RESERVED');
rule('FOLLOW_COMMAND', false, 'J’ai remis la même demande en attente de Teacher. Je vérifierai le PC avant tout envoi. Le résultat du test logiciel est suivi séparément.',
  'MAX2_TEACHER_PROOF_TURN_RETURNED');
rule('FOLLOW_COMMAND', false, 'Le paquet local est prêt. Le pont doit appliquer les changements sur la candidate et vérifier les tests avant toute livraison.',
  'MAX2_LOCAL_BRIDGE_VALIDATION_PENDING');
rule('FOLLOW_COMMAND', false, 'Un test a échoué. Le codeur local examine la cause. Le paquet refusé reste hors production.',
  'MAX2_LOCAL_COUNCIL_WAIT');
rule('FOLLOW_COMMAND', false, 'Le codeur local a rendu son avis. Je reprends la même mission avec une nouvelle revue Teacher et de nouveaux tests.',
  'MAX2_LOCAL_COUNCIL_REVIEWED');
rule('FOLLOW_COMMAND', false, 'Le PC a interrompu Teacher pour protéger le processeur. J’attends une nouvelle mesure après une à deux minutes de repos avant de vérifier le mandat et les tentatives restantes.',
  'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
rule('FOLLOW_COMMAND', false, 'Le délai a expiré avant la prise en charge par le PC. Je garde les réponses reçues et je recontrôle le poste avant de redemander uniquement le calcul manquant.',
  'MAX2_LOCAL_PLAN_EXPIRED_BEFORE_CLAIM');
rule('FOLLOW_COMMAND', false, 'Le moteur du PC a atteint le délai du calcul du plan sans rendre de réponse. Je garde son reçu et les réponses précédentes. Après une à quinze minutes, je vérifie le poste avant de redemander uniquement le calcul manquant.',
  'MAX2_LOCAL_PLAN_DEADLINE_COOLDOWN');
rule('FOLLOW_COMMAND', false, 'Le PC a interrompu le calcul du plan pour protéger le processeur. Je conserve le reçu. Après une à quinze minutes de repos, je vérifierai la charge et le mandat avant une nouvelle tentative de cette étape.',
  'MAX2_LOCAL_PLAN_CPU_COOLDOWN');
rule('FOLLOW_COMMAND', false, 'Le processeur a atteint la limite pendant la dernière tentative de Teacher. J’ai conservé les reçus et libéré la file pour une autre mission.',
  'MAX2_LOCAL_TEACHER_CPU_PARKED');
rule('FOLLOW_COMMAND', false, 'La charge du PC a baissé. J’ai remis la mission en file pour une nouvelle inspection avec un avis plus court. Aucun plan n’est encore validé.',
  'MAX2_TEACHER_CPU_REINSPECTION_QUEUED');
rule('CHECK_TEACHER', true, 'La limite de tentatives de Teacher est atteinte. Je conserve l’historique. Une nouvelle stratégie vérifiable est nécessaire.',
  'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
rule('FOLLOW_COMMAND', false, 'Le PC a répondu. Le format du verdict de Teacher est invalide, aucun plan validé. J’ai conservé le reçu et adapté la consigne de réponse. Je revérifierai la version, le mandat et le PC avant la prochaine tentative.',
  'MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY');
rule('FOLLOW_COMMAND', false, 'La tentative de Teacher est archivée, aucun plan validé. Je vérifierai le mandat, la version et le PC avant une nouvelle demande.',
  'MAX2_LOCAL_TEACHER_RETRY_READY');
rule('FOLLOW_COMMAND', false, 'La réservation a expiré avant l’envoi à Teacher. J’ai conservé la preuve. Au prochain cycle, je vérifierai la version, le mandat et la disponibilité du PC avant une nouvelle demande.',
  'MAX2_LOCAL_TEACHER_NOT_SUBMITTED_ARCHIVED');
rule('FOLLOW_COMMAND', false, 'La commande de Teacher a expiré avant sa prise en charge. Je vérifie son reçu et le nombre de tentatives restantes.',
  'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED');
rule('FOLLOW_COMMAND', false, 'Commande enregistrée. Je vérifie son état au prochain cycle sans la renvoyer.',
  'MAX2_LOCAL_PENDING_CLAIM','MAX2_LOCAL_COMMAND_IN_PROGRESS','MAX2_LOCAL_TEACHER_COMMAND_PENDING');
const shapeAndLengthDetail='Tester une clé absente et un détail de 49 caractères. Exiger les neuf champs JSON et limiter chaque détail à 48 caractères sans le tronquer.';
rule('REVIEW_FORMAT',true,'Je ne peux pas lire le JSON reçu. Je conserve les réponses pour vérifier le format et la fin du texte.','MAX2_ROADMAP_PLAN_FORMAT');
rule('REVIEW_FORMAT',true,'Le plan reçu doit préciser la décision et six éléments dans une seule réponse. Je conserve chaque reçu séparément.','MAX2_ROADMAP_PLAN_FIELDS');
rule('REVIEW_CONTENT',true,'La réponse ne fournit pas un plan exploitable. Je dois vérifier le changement décrit et son test sans remplir les champs manquants.','MAX2_ROADMAP_PLAN_CONTENT');
rule('REVIEW_CONTENT',true,'Le plan et les extraits dépassent la capacité du codeur local. Je conserve les reçus pour une revue plus ciblée.','MAX2_ROADMAP_PLAN_CONTEXT');
rule('REVIEW_PATH',true,'La cible ne correspond pas au fichier examiné par Teacher. Je dois vérifier la version et les deux extraits.','MAX2_ROADMAP_PLAN_SCOPE');
rule('REVIEW_FORMAT',true,'Les deux commandes ont abouti. Un plan ne respecte pas le format JSON. Dans l’autre, un détail dépasse 48 caractères. Je conserve chaque réponse.',
  'MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH');
const mixedPlanDetail='Vérifier les neuf champs JSON dans une même réponse. Retirer les cases vides de la consigne et tester le refus des deux plans.';
rule('REVIEW_FORMAT',true,'Les deux commandes ont abouti. JSON invalide dans un plan, champ obligatoire vide dans l’autre. Je dois vérifier les neuf champs JSON dans une seule réponse.',
  'MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY');
rule('REVIEW_FORMAT',true,'Le plan reçu est illisible ou incomplet. La prochaine revue doit imposer les neuf champs JSON et une réponse plus courte. Je conserve les reçus sans renvoi.',
  'MAX2_INCIDENT_PLAN_FORMAT');
rule('REVIEW_PATH',true,'Le plan cite un autre fichier. Il faut reprendre le chemin exact de la source examinée par Teacher et conserver le test associé. Je conserve les reçus sans renvoi.',
  'MAX2_INCIDENT_PLAN_PATH');
rule('REVIEW_DECISION',true,'La correction exige une modification vérifiable. Une affirmation que le problème est déjà résolu ne suffit pas. Il faut un changement et un test. Je conserve les reçus sans renvoi.',
  'MAX2_INCIDENT_PLAN_DECISION');
rule('REVIEW_CONTENT',true,'J’ai refusé les deux plans. L’un ne respecte pas la décision de corriger, l’autre recopie le gabarit. Je garde leurs reçus. La prochaine revue demandera un changement et un test précis, sans exemple à recopier.',
  'MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE');
rule('REVIEW_CONTENT',true,'Le plan reprend des indications du gabarit. Je garde les reçus. La prochaine revue demandera une correction concrète et un nouveau test sans reprendre cet exemple.',
  'MAX2_INCIDENT_PLAN_TEMPLATE');
rule('REVIEW_CONTENT',true,'Un champ du plan dépasse 48 caractères. Je garde la réponse et demande des expressions courtes pour la prochaine revue.','MAX2_INCIDENT_PLAN_LENGTH');
rule('REVIEW_CONTENT',true,'Une réponse laisse un champ obligatoire vide. Je garde le reçu. La prochaine revue doit préciser les six éléments de la correction.','MAX2_INCIDENT_PLAN_EMPTY');
rule('REVIEW_CONTENT',true,'Les plans contiennent un champ trop long et un champ vide. Je conserve les deux reçus. La prochaine revue demandera six expressions de deux mots, de 48 caractères maximum chacune.','MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY');
rule('REVIEW_CONTENT',true,'Le plan ne respecte pas les critères de correction. Il faut décrire la cause, le changement et un nouveau test sans supprimer les tests existants. Je conserve les reçus sans renvoi.',
  'MAX2_INCIDENT_PLAN_CONTENT');
rule('REVIEW_CONTEXT',true,'Le plan et les extraits dépassent la capacité du codeur local. Il faut réduire le périmètre avec Teacher sans couper les preuves. Je conserve les reçus sans renvoi.',
  'MAX2_INCIDENT_PLAN_CONTEXT');
rule('REVIEW', true, 'La proposition nécessite une nouvelle revue. Aucun paquet ne peut être livré sur cette réponse.',
  'MAX2_PLANNING_QUALITY_NOT_PROVEN', 'MAX2_REPAIR_REAUTHORIZATION_REQUIRED',
  'MENTOR_CODE_SYNTAX_INVALID','MENTOR_UNINSPECTED_EDIT','MENTOR_TEST_REQUIRED','MENTOR_JSON_INVALID');
export function max2Decision(code) {
  const row = rules.get(code);
  return row ? {...row} : null;
}
rule('FOLLOW_COMMAND', false, 'La version candidate diffère de celle autorisée pour le code. Je conserve la demande et je revérifie le dépôt et le mandat à chaque cycle avant de solliciter Teacher.',
  'MAX2_LOCAL_TEACHER_RELEASE_PENDING');
rule('FOLLOW_COMMAND', false, 'La version candidate a changé après la revue. Je conserve le reçu et je revérifie le dépôt et le mandat à chaque cycle. Une nouvelle version autorisée devra repasser devant Teacher avant le code.',
  'MAX2_LOCAL_APPROVED_RELEASE_PENDING');
rule('FOLLOW_COMMAND', false, 'Je ne peux pas confirmer la version de la branche candidate. Je conserve le reçu de Teacher et je revérifierai le dépôt avant de lancer le plan.',
  'MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED');
rule('REINSPECT', true, 'Le code a changé depuis la validation de Teacher. Je bloque l’ancien plan. Il faut relire la version courante avant de produire du code.',
  'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
rule('REQUIRE_EVIDENCE', true, 'La preuve audio est incomplète. Il faut associer une synthèse locale et sa transcription vérifiée avant de valider cet objectif.',
  'VOICE_PROOF_PAIR_REQUIRED');

// Only internal software outcomes, never a user's text or a missing resource.
// A changed SHA calls for inspection, a missing WAV calls for evidence.
// Neither is a reason to write source code or replay a local command.
export function max2RepairDetail(code) {
  switch (code) {
    case 'MAX2_CONTENTION_RETRY_EXHAUSTED':
      return 'Reproduire les réservations concurrentes, vérifier le rapprochement des réservations expirées et tester la reprise sans double envoi. Ne jamais effacer un reçu pour libérer le poste.';
    case 'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED':
      return 'Comparer les preuves de fin de commande et la portée du plan. Tester en isolation les reçus absents, contradictoires et arrivés en retard, sans rejouer la commande.';
    case 'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE':
      return 'Vérifier le chemin du fichier cible et le commit de la candidate. Tester une lecture vide puis la reprise avec une preuve complète.';
    case 'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE':
      return 'Comparer le format de plan et les capacités déclarées du poste. Tester la réinspection sur un transport compatible sans transférer un ancien accord.';
    case 'MAX2_PROOF_TEMPLATE_COPIED':return 'Reproduire la copie des champs du modèle de recette. Exiger une fonction et un test complets. Vérifier le refus des champs factices.';
    case 'MAX2_PROOF_EDITS_INVALID':return 'Vérifier le JSON, le booléen ok et le test de la même capacité avec et sans preuve. Distinguer une erreur d’autorisation du refus attendu. Reproduire le rejet sans rejouer la commande.';
    case 'MAX2_PROOF_SCOPE_INVALID':return 'Comparer la recette au contrat du point parent. Vérifier les fichiers, les emplacements et le refus des ajouts hors périmètre.';
    case 'MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH':return shapeAndLengthDetail;
    case 'MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY':return mixedPlanDetail;
    case 'MAX2_INCIDENT_PLAN_FORMAT':return 'Contrôler la fin de réponse, les neuf champs et les types imposés. Tester une réponse tronquée.';
    case 'MAX2_INCIDENT_PLAN_PATH':return 'Vérifier la copie du chemin source approuvé et le rejet du fichier de test comme cible de code.';
    case 'MAX2_INCIDENT_PLAN_DECISION':return 'Vérifier que le plan de correction demande un changement et ne déclare pas un résultat sans preuve.';
    case 'MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE':return 'Exiger la décision de modifier le code, retirer les exemples à recopier et vérifier les neuf champs sur les deux réponses.';
    case 'MAX2_INCIDENT_PLAN_TEMPLATE':return 'Retirer le gabarit de la prochaine consigne écrite et vérifier le changement proposé et son test.';
    case 'MAX2_INCIDENT_PLAN_CONTEXT':return 'Calculer la place du plan et des extraits pour le codeur. Revoir le périmètre avant Teacher sans tronquer les preuves.';
    case 'MAX2_INCIDENT_PLAN_LENGTH':return 'Exiger deux mots par champ sans tronquer la réponse. Vérifier les limites de 48 et 49 caractères.';
    case 'MAX2_INCIDENT_PLAN_EMPTY':return 'Remplacer les cases vides du gabarit par des indications et refuser toute indication recopiée.';
    case 'MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY':return 'Vérifier les six champs du plan et leur longueur. Refaire la revue avec des consignes courtes, sans combiner les réponses.';
    case 'MAX2_INCIDENT_PLAN_CONTENT':return 'Tester les bornes de chaque champ, les instructions contradictoires et la présence d’un nouveau cas de régression.';
    case 'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED':
      return 'Après deux contrôles infructueux, reproduire la rotation du mandat avant envoi local. Inspecter le journal et les bornes de reprise. Conserver les reçus et demander une nouvelle revue sans transférer un avis.';
    case 'MAX2_LOCAL_PLAN_RESULT_INCOMPLETE':
      return 'Vérifier le modèle local et son signal de fin. Tester la réponse incomplète après deux plans refusés et la reprise avec une nouvelle revue sans rejouer la commande.';
    case 'MAX2_LOCAL_TERMINAL_FAILURE':
      return 'Vérifier le reçu de la commande locale et le contrat de réponse du modèle. Reproduire en isolation, corriger si le défaut est logiciel et tester sans rejouer la commande.';
    case 'MAX2_ROADMAP_PLAN_FORMAT':
    case 'MAX2_ROADMAP_PLAN_FIELDS':
    case 'MAX2_ROADMAP_PLAN_CONTENT':
      return 'Contrôler la décision et les six champs du plan local sur chaque réponse séparément. Conserver les deux reçus et tester une réponse tronquée.';
    case 'MAX2_ROADMAP_PLAN_CONTEXT':
      return 'Mesurer les octets du plan et des extraits de code. Ajuster le périmètre avant la prochaine revue sans tronquer une réponse signée.';
    case 'MAX2_ROADMAP_PLAN_SCOPE':
      return 'Vérifier le contrat de la mission, la version de Teacher et les chemins du code et du test avant de préparer une proposition.';
    case 'MAX2_PLANNING_QUALITY_NOT_PROVEN':
      return 'Reproduire le rejet des plans locaux. Vérifier le format et les critères du plan sans assouplir la validation.';
    case 'MENTOR_JSON_INVALID':
      return 'Contrôler la fin de sortie et le schéma du codeur. Tester les réponses tronquées et les réponses complètes.';
    default:return null;
  }
}

// A question is a local draft, never a grant to call an external model.
// Only fixed, reviewable diagnostics may cross into this draft.
const expertQuestions = new Map([
  ['MAX2_CONTENTION_RETRY_EXHAUSTED','Comment départager deux réservations concurrentes et récupérer un créneau expiré sans envoyer deux commandes ?'],
  ['MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED','Comment rattacher un reçu tardif au plan exact en conservant les commandes dont le résultat est inconnu ?'],
  ['MAX2_PROOF_TEMPLATE_COPIED','Comment produire une fonction et un test complets sans recopier la consigne du codeur ?'],
  ['MAX2_PROOF_EDITS_INVALID','Comment isoler le défaut de la fonction ou du test proposé sans modifier le reçu ?'],
  ['MAX2_PROOF_SCOPE_INVALID','Comment vérifier le périmètre de la recette et son contrat parent avant de générer le code ?'],
  ['MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','Comment sélectionner un transport JSON compatible avec les capacités déclarées du poste et obtenir une nouvelle validation Teacher sans réutiliser un ancien mandat ?'],
  ['MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE','Comment vérifier que la revue utilise le fichier cible du contrat à la révision attendue et refuse une lecture vide ou générique ?'],
  ['MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED','Comment vérifier la reprise d’une inspection Teacher après archivage du plan obsolète sans double exécution ?'],
  ['MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH','Comment corriger ces deux réponses ? '+shapeAndLengthDetail],
  ['MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY','Comment résoudre ce double refus de planification locale ? '+mixedPlanDetail],
  ['MAX2_INCIDENT_PLAN_FORMAT','Comment résoudre ce défaut de planification locale ? Contrôler la fin de réponse, les neuf champs et les types imposés. Tester une réponse tronquée.'],
  ['MAX2_INCIDENT_PLAN_PATH','Comment résoudre ce défaut de planification locale ? Vérifier la copie du chemin source approuvé et le rejet du fichier de test comme cible de code.'],
  ['MAX2_INCIDENT_PLAN_DECISION','Comment résoudre ce défaut de planification locale ? Vérifier que le plan de correction demande un changement et ne déclare pas un résultat sans preuve.'],
  ['MAX2_INCIDENT_PLAN_CONTEXT','Comment résoudre ce défaut de planification locale ? Calculer la place du plan et des extraits pour le codeur. Revoir le périmètre avant Teacher sans tronquer les preuves.'],
  ['MAX2_INCIDENT_PLAN_LENGTH','Comment résoudre ce défaut de planification locale ? Exiger deux mots par champ sans tronquer la réponse. Vérifier les limites de 48 et 49 caractères.'],
  ['MAX2_INCIDENT_PLAN_EMPTY','Comment résoudre ce défaut de planification locale ? Remplacer les cases vides du gabarit par des indications et refuser toute indication recopiée.'],
  ['MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY','Comment résoudre ce défaut de planification locale ? Vérifier les six champs du plan et leur longueur. Refaire la revue avec des consignes courtes, sans combiner les réponses.'],
  ['MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE','Comment résoudre ce double refus ? Exiger la décision de modifier le code, retirer les exemples à recopier et vérifier les neuf champs sur les deux réponses.'],
  ['MAX2_INCIDENT_PLAN_TEMPLATE','Comment résoudre ce défaut de planification locale ? Retirer le gabarit de la prochaine consigne écrite et vérifier le changement proposé et son test.'],
  ['MAX2_INCIDENT_PLAN_CONTENT','Comment résoudre ce défaut de planification locale ? Tester les bornes de chaque champ, les instructions contradictoires et la présence d’un nouveau cas de régression.'],
  ['MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','Comment vérifier le reçu Teacher d’une ancienne version, contrôler les commandes du plan et reprendre sa revue sans double exécution ?'],
  ['MAX2_LOCAL_PLAN_RESULT_INCOMPLETE','Comment vérifier le modèle et la fin de réponse avant une nouvelle revue locale après une paire refusée ?'],
  ['MAX2_LOCAL_TERMINAL_FAILURE','Un modèle local a échoué après la prise en charge de sa commande. Comment distinguer une réponse tronquée d’un contrat JSON invalide sans renvoyer la commande ?'],
  ['MAX2_PLANNING_QUALITY_NOT_PROVEN','Deux modèles locaux doivent produire un plan JSON court et vérifiable. Comment traiter des plans insuffisants en respectant un budget de 256 jetons ?'],
  ['MENTOR_JSON_INVALID','Comment distinguer une réponse JSON incomplète d’un objet JSON complet mais hors schéma, sans accepter de réparation ambiguë ?'],
  ['MENTOR_CODE_SYNTAX_INVALID','Comment isoler une faute de syntaxe dans un remplacement JavaScript sans exécuter le code reçu ?'],
  ['MENTOR_UNINSPECTED_EDIT','Comment borner une modification aux lignes réellement inspectées et rejeter une zone ambiguë ?'],
  ['MENTOR_TEST_REQUIRED','Comment construire un test de régression qui échoue sur la version initiale et préserve les cas déjà valides ?'],
]);
export function expertQuestion(code,job=null){
  const journal=job?.result_json?.max2_local_journal;
  const question=code==='MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'&&Array.isArray(journal)&&journal.length>0
    ? 'Le journal du plan contient déjà des reçus. Comment vérifier chaque commande et le reçu Teacher de la version précédente, puis reprendre la revue sans rejouer une commande ?'
    : expertQuestions.get(code);
  return question?question+' Propose une méthode locale, un cas négatif et un critère vérifiable de réussite.':null;
}

// Show the category actually frozen into the Teacher request. An observation
// from Mentor is useful for the next attempt, not evidence of correctness.
const rememberedIssue=new Map([
  ['FORMAT','le format attendu de la réponse'],['SYNTAX','la syntaxe JavaScript'],
  ['API','la compatibilité des fonctions exportées'],['SEARCH','la zone de code inspectée'],
  ['REGRESSION','la présence d’un nouveau test de régression'],['NO_CHANGE','la réalité de la modification'],
]);
const planningChecks=new Map([
  ['FORMAT','produire les neuf champs JSON'],['PATH','reprendre le chemin inspecté'],
  ['DECISION','distinguer la modification proposée des vérifications effectuées'],
  ['EMPTY','remplir les champs obligatoires'],['LENGTH','respecter la limite de 48 caractères'],
  ['TEMPLATE','décrire la correction et le test sans recopier le gabarit'],
  ['CONTENT','préciser le changement et son test'],['CONTEXT','vérifier le périmètre et la taille du contexte'],
]);
export function activeLesson(job){
  const spec=job?.result_json?.teacher_bridge?.request?.spec;
  const proof=spec?.local_proof_questions,incident=spec?.local_incident_questions;
  if(proof!==undefined||incident!==undefined){
    if(spec.execution_policy!=='LOCAL_ONLY'||job.requested_by!=='mel-autonomy')return null;
    if(proof!==undefined){
      if(incident!==undefined||!proofQuestionText(proof)||!validProofFields(spec)||spec.local_planning_prompt_version!==7||
         spec.local_focus!==undefined||spec.local_coder_prompt_version!==undefined||
         job.optional_context?.proof_recipe_only!==true||!spec.roadmap_id||spec.roadmap_id!==job.optional_context.roadmap_id)return null;
    }else if(!isBoundedIncidentPlan(job)||!validIncidentLearningQuestions(incident))return null;
    if(proof&&spec.local_proof_format===PROOF_SHORT_LINES)
      return 'J’ai demandé un nouveau plan en six lignes. Le fichier est fixé par la revue. Je vérifierai que les six réponses sont complètes et que le test décrit le résultat attendu.';
    const checks=(proof??incident).map(id=>id==='FORMAT'&&spec.local_proof_format===PROOF_DETAILS?
      'fournir les six détails du plan':planningChecks.get(id));
    if(!checks.every(Boolean))return null;
    const detail=proof&&spec.local_proof_format===PROOF_DETAILS
      ?' Le chemin vient de la revue de Teacher. Je demande au modèle les six détails du plan, dont le cas de test et le résultat attendu.':proof&&spec.local_proof_format==='keys-en-v3'
      ?' La nouvelle consigne présente les neuf champs et exige six réponses courtes.':proof&&spec.local_proof_format==='keys-en-v2'
      ?' La nouvelle consigne demande les six détails sans cases vides à recopier.':proof&&spec.local_proof_format==='short-en-v1'
      ?' La nouvelle demande utilise neuf clés courtes sans modifier les réponses archivées.':'';
    return 'J’ai adapté la demande de plan pour '+checks.join(' et ')+'.'+detail+' Je dois encore vérifier le résultat.';
  }
  const issue=spec?.local_coder_prompt_version===2 && rememberedIssue.get(spec.local_coder_feedback);
  return issue?'Mentor a signalé un problème antérieur. Le nouveau mandat demande de vérifier '+issue+'. Le résultat reste à tester.':null;
}

function roadmapLabel(job) {
  const id=job?.roadmap_id || job?.optional_context?.roadmap_id;
  return typeof id==='string' && /^(?:ROADMAP-PROOF-)?(?:GEN2|MEL)-[A-Z0-9-]{1,44}$/.test(id)?id:null;
}
const title = id => id ? 'MAX2 · '+id : 'MAX2';
function currentCycle(job, control, watchdog, now, requester='mel-autonomy') {
  const tick=Date.parse(watchdog?.last_tick_at);
  if(!job?.id || !watchdog || control?.paused!==false || control.max_autonomy!==true ||
    job.requested_by!==requester||job.id!==watchdog.last_job_id||job.status!==watchdog.last_job_status||
    !Number.isSafeInteger(job.updated_at)||!(tick>=job.updated_at && tick>=Number(control.updated_at||0)&&tick<=now&&now-tick<=900000)) return null;
  return tick;
}
// A closed or requeued slot may have no active job. Match the exact
// recorded review, local command and owner revision before explaining it.
// This projection cannot grant permission or replay the command.
export function currentTeacherDecision(row,control,watchdog,now){
  const at=currentCycle(row,control,watchdog,now);
  if(at===null||control.owner_stopped===true||!(at>=control.owner_control_version))return null;
  const code=watchdog.last_block_reason, r=row.result_json, revision=row.plan_json?.revision;
  const rejected=code==='MAX2_LOCAL_TEACHER_REJECTED'&&row.status==='FAILED'&&
    r?.autonomy_block_reason==='TEACHER_REJECT'&&r.autonomy_blocked===true;
  const revise=code==='MAX2_LOCAL_TEACHER_REVISION_REQUIRED'&&row.status==='QUEUED'&&
    r?.teacher_bridge===null&&revision?.reason==='TEACHER_NEEDS_CHANGES';
  if(!rejected&&!revise)return null;
  const bridge=rejected?r.teacher_bridge:Array.isArray(r.teacher_bridge_history)&&r.teacher_bridge_history.at(-1);
  const answer=bridge?.review, request=bridge?.request, evidence=answer?.evidence;
  if(bridge?.status!=='ANSWERED'||!request?.request_id||!answer||answer.development_allowed!==false||
     answer.verdict!==(rejected?'REJECT':'NEEDS_CHANGES')||answer.request_id!==request.request_id||
     !/^[a-f0-9]{40}$/.test(answer.target_sha)||answer.target_sha!==request.target_sha||
     !Array.isArray(evidence)||evidence.length!==3||evidence[0]!=='LOCAL_ONLY'||evidence[1]!=='PRELIMINARY_PLAN_REVIEW'||
     !/^[a-f0-9]{64}$/.test(evidence[2])||answer.provenance?.result_digest!==evidence[2]||
     answer.provenance.teacher!=='MAX2_LOCAL_OLLAMA'||!answer.provenance.command_id)return null;
  const last=r.last_teacher_review;
  if(revise&&(last?.verdict!==answer.verdict||last.request_id!==request.request_id||last.target_sha!==answer.target_sha||
     last.reviewed_at!==bridge.reviewed_at||last.evidence?.[2]!==evidence[2]||
     revision.previous_request_id!==request.request_id||revision.previous_target_sha!==request.target_sha))return null;
  const records=r.max2_local_teacher_receipts;
  if(!Array.isArray(records)||records.length>8)return null;
  const matching=records.filter(rec=>rec?.requestId===request.request_id);
  const receipt=matching[0], id=receipt?.identity;
  if(matching.length!==1||receipt.commandId!==answer.provenance.command_id||id?.jobId!==row.id||
     id.requestId!==request.request_id||id.candidateSha!==answer.target_sha||
     id.workerSha!==control.launch_approved_sha||id.ownerControlVersion!==control.owner_control_version)return null;
  return {at,code,message:max2Decision(code).message};
}

export function currentMax2Decision(job, control, watchdog, now) {
  return currentCycle(job,control,watchdog,now)===null?null:max2Decision(watchdog.last_block_reason);
}

// A change of stage is worth reporting even without a fault. Never infer
// successful code, tests or deployment from a planning event or a lease.
const stages=new Map([
 ['PLANNING','Je prépare l’inspection du code avant de soumettre le plan à Teacher.'],
 ['CLAIMED','La mission est réservée. Je dois encore vérifier le code et le plan.'],
 ['COUNCIL_COMPLETE','La consultation du Council est terminée. Le plan doit encore être vérifié.'],
 ['WAITING_TEACHER','J’attends la réponse de Teacher sur le plan. Je vérifierai son reçu avant de continuer.'],
 ['TEACHER_APPROVED','Teacher a approuvé le plan. Je dois encore vérifier les résultats des deux modèles locaux.'],
 ['READY_FOR_REVIEW','La proposition est prête pour la revue. Les tests et la version doivent encore être vérifiés.'],
 ['COMMITTED','La modification est enregistrée. La validation de la candidate reste à vérifier.'],
 ['REPAIR_REQUIRED','La vérification demande une correction. Je conserve le résultat pour la reprise.'],
 ['WAITING_DEPENDENCY','La mission attend une dépendance. Je dois en vérifier la disponibilité.'],
]);
const codeInterruptions=new Map([
 ['SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED','Le PC a interrompu la génération du code à cause de la charge du processeur.'],
 ['SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED','Le PC a dépassé le délai pendant la génération du code.'],
 ['COMPANION_SOVEREIGNTY_TIMEOUT','La demande de code a expiré avant que le PC la prenne en charge.'],
 ['COMPANION_SOVEREIGNTY_CANCELLED','Le serveur a annulé la demande de code avant sa prise en charge par le PC.'],
 ['COMPANION_PERIODIC_RECEIPT_EXPIRED','La demande de code a expiré avant que le PC la prenne en charge.'],
 ['SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE','Le PC a interrompu la génération avant de confirmer une réponse complète.'],
 ['MAX2_PROOF_EDITS_INVALID','La proposition de code a échoué au contrôle de structure.'],
 ['MAX2_PROOF_TEMPLATE_COPIED','Le modèle a copié l’exemple sans fournir de solution.'],
]);
// Report only closed categories from the recovery record for this exact
// transition. No failed prompt, command receipt or free-form reason is shown.
const planIssues=new Map([
 ['FORMAT','format de réponse invalide'],['LENGTH','réponse trop longue'],
 ['PATH','fichier différent du fichier inspecté'],['DECISION','décision incompatible'],
 ['CONTENT','contenu insuffisant'],['EMPTY','champ obligatoire vide'],
]);
function planReviewDetail(row){
 const plan=row?.result_json?.max2_plan_recovery;
 if(plan?.reason!=='MAX2_LOCAL_PROOF_PAIR_REJECTED'||plan.archived_at!==row.updated_at||
    !/^max2-rejected-plan:[a-f0-9]{64}$/.test(plan.archive||'')||!proofQuestionText(plan.issues))return null;
 return 'Motif'+(plan.issues.length===1?'':'s')+' du refus — '+plan.issues.map(id=>planIssues.get(id)).join(' et ')+'.';
}
function codeReviewNotice(active){
 const j=active.result_json,r=j?.max2_code_recovery;
 const detail=planReviewDetail(active);
 if(detail&&active.status==='PLANNING'&&!j.teacher_bridge&&!j.bridge_preparation&&!j.max2_local_journal)
  return 'J’ai vérifié et archivé deux plans inutilisables. '+detail+' Je reprends la revue avec Teacher pour demander les six détails du plan. Je n’ai renvoyé aucune commande.';
 if(active.status!=='PLANNING'||!r||j.teacher_bridge||j.bridge_preparation||j.max2_local_journal||
    !Number.isSafeInteger(r.attempt)||r.attempt<1||r.exhausted||!r.previous_request||
    !/^max2-incomplete-code:[a-f0-9]{64}$/.test(r.archive||'')||!codeInterruptions.has(r.reason))return null;
 return codeInterruptions.get(r.reason)+' J’ai archivé le reçu. Je reprends la revue avec Teacher sans renvoyer la commande.'+
   (r.attempt===1&&active.optional_context?.proof_recipe_only===true?' Je demanderai une réponse plus courte.':'');
}
function missionNotice({access,active,control,watchdog,now}){
 if(!access||!watchdog||!control?.max_autonomy||control.paused!==false||control.owner_stopped||
    !['PLAN','CANDIDATE','CANDIDATE_PENDING'].includes(access.scope))return null;
 const version=control.owner_control_version;
 if(!Number.isSafeInteger(version)||version<=0||version>now)return null;
 if(!active){
  return {at:version,key:'ready-'+version,title:'MAX2 activé',
   text:'Je surveille la file locale. Aucune mission en cours n’est confirmée pour le moment. '+access.message};
 }
 if(active.requested_by!=='mel-autonomy'||!active.id||!Number.isSafeInteger(active.updated_at)||active.updated_at>now)return null;
 const tick=currentCycle(active,control,watchdog,now);
 const stage=stages.has(active.status)?active.status:'PENDING';
 const phase=tick===null?'VERIFY':watchdog.status==='ADVANCING'?'STEP':'WAIT';
 const scope=access.delivery?' Mon mandat couvre le code, les tests et la livraison après validation.':access.scope==='PLAN'?' Mon mandat actuel couvre la planification et la préparation de code.':
   access.scope==='CANDIDATE_PENDING'?' Je peux ensuite préparer une proposition locale après vérification du mandat.':
   ' Mon mandat permet une proposition locale. Les tests et la publication restent à vérifier.';
 const text=phase==='VERIFY'?'La mission est enregistrée. Je n’ai pas de cycle récent qui confirme son état actuel.':
  phase==='WAIT'?'La mission reste en attente. Je vérifierai le blocage au prochain cycle.':
  stage==='COUNCIL_COMPLETE' && active.plan_json?.preflight?.execution_policy==='LOCAL_ONLY' &&
    active.plan_json.preflight.council?.development_allowed===false ?
    'Les vérifications locales sont enregistrées. Le Council n’a pas validé le développement. Je dois encore vérifier le code et préparer la revue Teacher.' :
  (codeReviewNotice(active)||stages.get(stage)||'Un changement a été enregistré. Je vérifie la prochaine étape.');
 return {at:tick??Math.max(version,active.updated_at),key:['stage',version,active.updated_at,stage,phase].join('-'),
  title:title(roadmapLabel(active)),text:text+scope};
}

function ownerPreflightNotice(jobs,control,watchdog,now) {
  if(control?.owner_stopped || !Array.isArray(jobs) || !watchdog?.last_job_id)return null;
  const job=jobs.find(row=>row?.id===watchdog.last_job_id && row.requested_by==='owner-chat');
  const at=currentCycle(job,control,watchdog,now,'owner-chat');
  if(at===null || at<Number(control.owner_control_version||0) || job.optional_context?.source!=='owner-chat' ||
     job.plan_json?.preflight?.execution_policy!=='LOCAL_ONLY')return null;
  const retry=job.plan_json.chat_preflight_retry;
  const bridge=job.result_json?.teacher_bridge;
  const review=job.status==='WAITING_TEACHER' && bridge?.status==='WAITING_TEACHER' &&
    bridge.request?.provenance?.job_id===job.id && bridge.request?.spec?.code_generation_allowed===false &&
    watchdog.last_block_reason==='MAX2_OWNER_CHAT_WAITING_TEACHER';
  const deferred=job.status==='COUNCIL_COMPLETE' && !bridge && retry?.after>now &&
    (retry.code===watchdog.last_block_reason || watchdog.last_block_reason==='MAX2_OWNER_CHAT_RETRY_PENDING' ||
     (retry.code==='CODE_HEAD_READ_FAILED' && watchdog.last_block_reason==='MAX2_CANDIDATE_HEAD_UNAVAILABLE'));
  if(!review && !deferred)return null;
  return {at:job.updated_at,key:'chat-preflight-'+job.updated_at,title:'Développement demandé dans le chat',
    text:review?'J’ai repris la demande et vérifié la version du code. La revue Teacher est en attente. Aucun code n’a été exécuté.':
      'La lecture du code est incomplète. J’ai conservé la demande. Je réessaierai après le délai de reprise, sans créer de doublon.'};
}

// Authenticated owner surfaces only. Use fixed descriptions and timestamps,
// never render a database error, model text, job prompt or command identifier.
export function coreMessages({control,access,council,watchdog,active,jobs=[],supervision,now=Date.now()}) {
  const messages=[];
  const ownerJob=readMax2OwnerActionRequest(active)?active:jobs.find(job=>readMax2OwnerActionRequest(job));
  const ownerRequest=readMax2OwnerActionRequest(ownerJob);
  if(ownerRequest&&ownerRequest.requestedAt<=now)messages.push({
    at:ownerRequest.requestedAt,key:'owner-action-'+ownerRequest.requestedAt,
    title:title(roadmapLabel(ownerJob)),
    text:ownerRequest.action==='cancel'
      ?'La suppression de la mission est demandée. La confirmation de l’arrêt du Companion reste nécessaire.'
      :'Le passage à la mission suivante est demandé. La confirmation de l’arrêt du Companion reste nécessaire.',
  });
  const chatNotice=!active && ownerPreflightNotice(jobs,control,watchdog,now);
  if(chatNotice)messages.push(chatNotice);
  const row=!active&&Array.isArray(jobs)&&jobs.find(j=>j?.id===watchdog?.last_job_id);
  const pass=row?.result_json?.autonomy_queue_pass, recovery=row?.result_json?.max2_code_recovery;
  const codeAt=currentCycle(row,control,watchdog,now);
  const deferred=codeAt!==null&&control.owner_stopped!==true&&codeAt>=control.owner_control_version&&
     row.status==='QUEUED'&&pass?.passive===true&&pass.previous_status==='TEACHER_APPROVED'&&
     pass.deferred_at===row.updated_at;
  const retryRound=isMax2RetryRound(row);
  if(deferred&&recovery?.attempt>=2&&
     ((pass.round===2||retryRound&&pass.recovery==='code')&&!recovery.exhausted&&watchdog.last_block_reason==='MAX2_LOCAL_CODE_DEFERRED'||
      (pass.round===3&&!pass.schema||retryRound&&pass.recovery==='code')&&recovery.exhausted===true&&watchdog.last_block_reason==='MAX2_LOCAL_CODE_RETRY_LIMIT'))
    messages.push({at:codeAt,key:'code-deferred-'+pass.deferred_at,title:title(roadmapLabel(row)),
      text:pass.round>2?max2Decision(watchdog.last_block_reason).message.replace('au second passage','pour un prochain passage'):
        max2Decision(watchdog.last_block_reason).message});
  const loss=row?.result_json?.max2_control_interruption;
  if(deferred&&pass.round===2&&watchdog.last_block_reason==='MAX2_LOCAL_CONTROL_INTERRUPTED'&&
     loss?.archived_at===pass.deferred_at&&loss.replaySafe===false&&/^max2-control-interruption:[a-f0-9]{64}$/.test(loss.archive))
    messages.push({at:codeAt,key:'control-interrupted-'+pass.deferred_at,title:title(roadmapLabel(row)),
      text:max2Decision(watchdog.last_block_reason).message});
  const plan=row?.result_json?.max2_plan_recovery;
  if(deferred&&Number.isSafeInteger(plan?.attempt)&&plan.attempt>=2&&
     ((pass.round===2||retryRound&&pass.recovery==='plan')&&!plan.exhausted&&watchdog.last_block_reason==='MAX2_LOCAL_PLAN_DEFERRED'||
      (pass.round===3&&!pass.schema||retryRound&&pass.recovery==='plan')&&plan.exhausted===true&&watchdog.last_block_reason==='MAX2_LOCAL_PLAN_RETRY_LIMIT')){
    const detail=planReviewDetail(row);
    if(detail)messages.push({at:codeAt,key:'plan-deferred-'+pass.deferred_at,title:title(roadmapLabel(row)),
      text:detail+' '+(pass.round>2?max2Decision(watchdog.last_block_reason).message.replace('au second passage','pour un prochain passage'):
        max2Decision(watchdog.last_block_reason).message)});
  }
  const review=currentTeacherDecision(row,control,watchdog,now);
  if(review)messages.push({at:review.at,key:'teacher-decision-'+row.updated_at,title:title(roadmapLabel(row)),text:review.message});
  // The slot selector deliberately excludes QUEUED. Verify that the exact
  // passive job is still queued instead of reporting idle or claiming a run.
  const requeued=!active&&!control?.owner_stopped&&watchdog?.last_block_reason==='MAX2_PARKED_TEACHER_REINSPECTION_QUEUED'&&
    Array.isArray(jobs)&&jobs.find(row=>row?.id===watchdog.last_job_id&&row.status==='QUEUED'&&
      row.result_json?.teacher_reinspection?.schema==='mel.max2.teacher-reinspection/v1'&&
      row.result_json.teacher_reinspection.strategy==='compact-feedback-v1'&&
      row.result_json.autonomy_queue_pass?.passive===true&&row.result_json.autonomy_queue_pass.round===2);
  const queuedAt=requeued?currentCycle(requeued,control,watchdog,now):null;
  if(queuedAt!==null&&queuedAt>=Number(control.owner_control_version||0))
    messages.push({at:queuedAt,key:'reinspect-'+queuedAt,title:title(roadmapLabel(requeued)),
      text:max2Decision(watchdog.last_block_reason).message});
  const decision=currentMax2Decision(active,control,watchdog,now);
  const lesson=activeLesson(active);
  if(control?.paused===true&&control.owner_stopped===true&&control.reason==='owner-stop'&&
      Number.isSafeInteger(control.owner_control_version)&&control.owner_control_version>0&&control.owner_control_version<=now){
    messages.push({at:control.owner_control_version,key:'owner-stop-'+control.owner_control_version,
      title:'MAX2 en pause',text:'L’arrêt du propriétaire est actif. Je continue de surveiller les incidents. Je conserve les missions et je ne lance aucune commande de développement.'});
  }
  const incident=watchdog?.incident;
  const observed=incident?.at;
  const isolation=watchdog?.last_isolation_at;
  if(Number.isSafeInteger(isolation)&&isolation>0&&isolation<=now&&now-isolation<900000&&
     control?.paused===false&&control.max_autonomy===true&&control.owner_stopped!==true&&
     isolation>=Number(control.updated_at||0)&&isolation>=Number(control.owner_control_version||0))
    messages.push({at:isolation,key:'isolation-'+isolation,title:'MAX2 · Inférence isolée',
      text:max2Decision('MAX2_LOCAL_INFERENCE_ISOLATED').message});
  const outcomes={
    REINSPECTING:'J’ai archivé l’avis devenu obsolète. Une nouvelle inspection est nécessaire avant toute commande.',
    REVIEWED:'Une nouvelle revue de Teacher a été enregistrée. Je dois encore vérifier le résultat de la planification.',
    CHECKPOINT:'MAX2 a enregistré une étape après le blocage. La correction reste à tester.',
    PACKAGE:'MAX2 a préparé une proposition après le blocage. Je dois encore vérifier son application et ses tests.',
    COMPLETED:'La même mission a atteint la fin de son cycle. Une livraison en production exige encore sa propre preuve.',
  };
  if(Object.hasOwn(outcomes,incident?.state)&&Number.isSafeInteger(observed)&&observed<=now&&now-observed<900000&&
     control?.paused===false&&control.max_autonomy===true&&observed>=Number(control.updated_at||0)&&
     (incident.state==='COMPLETED'?watchdog.last_job_status==='COMPLETED':currentCycle(active,control,watchdog,now)!==null))
    messages.push({at:observed,key:'recovery-'+observed,title:'Reprise de MAX2',text:outcomes[incident.state]});
  if(decision) {
    const at=Date.parse(watchdog.last_tick_at);
    const recorded=watchdog.coordination?.repair_recorded===true && max2RepairDetail(watchdog.last_block_reason);
    const draft=expertQuestion(watchdog.last_block_reason,active);
    const ongoing=incident?.state==='BLOCKED'&&incident.job_id===active.id&&incident.job_status===active.status&&
      incident.reason===watchdog.last_block_reason&&Number.isSafeInteger(incident.since)&&incident.since>0&&
      incident.since<=at&&incident.at===at&&Number.isSafeInteger(incident.observations)&&incident.observations>0;
    const persistent=ongoing&&incident.observations>=3&&incident.reason==='MAX2_LOCAL_CLAIM_OVERDUE';
    const key=[decision.decision,control.owner_control_version||0,ongoing?incident.since:active.updated_at].join('-');
    const message=persistent?'Le contrôle du reçu reste sans résultat après plusieurs cycles. Pour isoler cette inférence, il me faut une preuve d’arrêt du modèle sur le poste concerné. La commande initiale reste protégée contre un renvoi.':decision.message;
    messages.push({key:key+(persistent?'-persistent':recorded?'-investigation':''),at,title:title(roadmapLabel(active)),
      ...(draft?{expert_question:draft}:{}),
      text:message+(recorded?' J’ai inscrit une investigation séparée au registre des corrections. La mise en file et le résultat restent à vérifier.':'')});
  }else{
    const update=!chatNotice&&!deferred&&queuedAt===null&&missionNotice({access,active,control,watchdog,now});
    if(update)messages.push(update);
  }
  if(lesson&&Number.isSafeInteger(active.updated_at)&&control?.paused===false&&control.max_autonomy===true&&control.owner_stopped!==true){
    // Polling the same Teacher request and persisting another receipt do not
    // teach a second lesson. Preserve the key until the request changes.
    const issued=active.result_json?.teacher_bridge?.request?.created_at;
    const at=typeof issued==='string'?Date.parse(issued):NaN;
    const stamp=Number.isSafeInteger(at)&&at>0&&at<=active.updated_at?at:active.updated_at;
    messages.push({key:'mentor-'+stamp,at:stamp,title:'Apprentissage de MAX2',text:lesson});
  }
  if(access?.expires>now&&access.expires-now<=15*60_000)
    messages.push({key:'expiry-'+access.expires,at:access.expires-15*60_000,title:'Mandat MAX2',
      text:'Le mandat local arrive à échéance dans moins de 15 minutes. Je vais vérifier sa validité avant chaque commande.'});
  if(control?.paused===false&&control.max_autonomy===true&&access?.scope==='OBSERVE'&&Number.isSafeInteger(control.updated_at))
    messages.push({key:'mandate-'+control.updated_at,at:control.updated_at,title:'Accès MAX2 à vérifier',text:access.message});
  if(council?.at<=now&&now-council.at<86400000&&council.decision!=='APPROVED')
    messages.push({key:'council-'+council.head+'-'+council.decision,at:council.at,title:'Council · '+council.head.slice(0,10),
      text:council.reason+(council.action?' Une décision est disponible dans le panneau Council du chat.':'')});
  const repairs=supervision?.followup;
  if(Array.isArray(repairs))messages.push(...repairs.slice(0,2));
  if(supervision?.lesson)messages.push(supervision.lesson);
  if(supervision?.cycles?.minute?.development)messages.push(supervision.cycles.minute.development);
  const failed=new Map();
  for(const job of jobs){
    const id=roadmapLabel(job);
    if(!id||!job.id||job.requested_by!=='mel-autonomy'||!Number.isSafeInteger(job.updated_at)||
        job.updated_at>now||now-job.updated_at>86400000)continue;
    if(!failed.has(id))failed.set(id,{attempts:new Set(),latest:0,verified:0,voice:false});
    const g=failed.get(id);
    if(job.status==='COMPLETED')g.verified=Math.max(g.verified,job.updated_at);
    if(job.status!=='FAILED')continue;
    g.attempts.add(job.id);
    if(job.updated_at>=g.latest){
      g.latest=job.updated_at;
      g.voice=id==='GEN2-22' && (job.error==='VOICE_PROOF_PAIR_REQUIRED'||job.result_json?.runtime_recertification?.code==='VOICE_PROOF_PAIR_REQUIRED');
    }
  }
  for(const [id,g] of failed){
    if(g.attempts.size<3 || g.verified>=g.latest)continue;
    messages.push({key:'repeat-'+id+'-'+g.latest,at:g.latest,title:title(id),
      text:g.attempts.size+' tentatives en échec sur 24 h. '+(g.voice?max2Decision('VOICE_PROOF_PAIR_REQUIRED').message:
      'Je propose de vérifier le premier échec reproductible et de tester sa correction avant une nouvelle tentative.')});
  }
  for(const [lane,cycle] of Object.entries(supervision?.cycles||{})){
    if(cycle.status==='STALE'&&lane==='minute')
      messages.push({key:'stale-'+cycle.at,at:cycle.at,title:'Surveillance interrompue',text:'Le dernier cycle remonte à plus de trois minutes. Je dois vérifier le heartbeat avant de confirmer la santé de MEL.'});
    if(cycle.status!=='OBSERVED')continue;
    const broken=cycle.modules.filter(m=>m.status==='FAILED').map(m=>m.label);
    if(broken.length)messages.push({key:'modules-'+lane+'-'+broken.join('-')+'-'+Math.floor(cycle.at/3600000),at:cycle.at,title:'Incident sur '+broken.join(', '),
      text:'Le cycle a signalé un échec. Je propose de contrôler le prochain résultat et de traiter la cause dans la file de correction.'});
    const tools=cycle.tools;
    if(tools?.failed&&(!tools.tracked||!repairs?.length))messages.push({key:'tools-'+tools.affected.join('-')+'-'+Math.floor(cycle.at/3600000),at:cycle.at,title:'Échec d’outil',
      text:tools.failed+(tools.failed===1?' appel en échec':' appels en échec')+(tools.affected.length?' dans '+tools.affected.join(', '):'')+'. Suivi de correction non confirmé. Aucun renvoi automatique.'});
  }
  return messages.slice(0,6);
}

