// These descriptions explain conditions only. They never describe a live
// operation, command, remedy or receipt as already observed.
const diagnosticMeanings=new Map([
 ['MAX2_LOCAL_TEACHER_REJECTED','Un refus de Teacher clôt la tentative. Vérifier le périmètre et le test attendu avant toute nouvelle proposition.'],
 ['MAX2_LOCAL_TEACHER_REVISION_REQUIRED','Teacher demande une révision du plan. La prochaine inspection doit prendre en compte son avis.'],
 ['MAX2_CONTENTION_RETRY_EXHAUSTED','Après cinq tentatives de réservation du poste, la demande reste sans envoi. Vérifier les reçus et la disponibilité du poste avant de reprendre.'],
 ['MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED','Teacher doit examiner la version courante sous le mandat en vigueur. Un ancien avis ne suffit pas.'],
 ['MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','Il faut rapprocher le reçu de Teacher de la mission, de la version et du mandat.'],
 ['MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','Le poste ne confirme pas le format du plan. Vérifier le format accepté avant de demander une nouvelle inspection.'],
 ['MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED','Une commande du poste reste à rapprocher du plan. Vérifier son reçu avant tout nouvel envoi.'],
 ['MAX2_LOCAL_TERMINAL_FAILURE','La commande locale a échoué. Vérifier le reçu et la cause avant de préparer une autre tentative sous mandat.'],
 ['MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED','Un paquet peut être préparé sans être qualifié. Son application attend une vérification indépendante sur le poste réel.'],
 ['MAX2_PROOF_TEMPLATE_COPIED','Le codeur a renvoyé un élément du gabarit. La proposition doit contenir une fonction et un test exécutables.'],
 ['MAX2_PROOF_EDITS_INVALID','La modification proposée ne respecte pas le format, la structure de la fonction ou celle du test. Il faut vérifier ces trois éléments.'],
 ['MAX2_PROOF_SCOPE_INVALID','Il faut comparer les fichiers et les emplacements du changement au contrat de la mission.'],
 ['MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY','Les plans contiennent un champ trop long et un champ vide. La nouvelle inspection doit vérifier six champs de 48 caractères maximum chacun.'],
 ['MAX2_INCIDENT_PLAN_LENGTH','Un champ dépasse la limite de 48 caractères. Demander une réponse plus courte sans tronquer le reçu.'],
 ['MAX2_INCIDENT_PLAN_EMPTY','Un champ obligatoire est vide. Vérifier que les six détails sont renseignés dans une même réponse.'],
 ['MAX2_INCIDENT_PLAN_FORMAT','Le format du plan est invalide. Vérifier les neuf champs attendus dans une seule réponse JSON.'],
 ['MAX2_INCIDENT_PLAN_PATH','Le chemin du plan doit correspondre au fichier inspecté par Teacher.'],
 ['MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE','Les réponses ne fournissent pas de plan acceptable. Vérifier la décision et écarter les copies du gabarit.'],
 ['MAX2_INCIDENT_PLAN_TEMPLATE','Le plan reprend le gabarit. Exiger une correction concrète et un nouveau test.'],
 ['MAX2_INCIDENT_PLAN_DECISION','La décision proposée ne répond pas au contrat. Le plan doit prévoir une modification vérifiable.'],
 ['MAX2_INCIDENT_PLAN_CONTEXT','Le contexte dépasse la capacité du codeur. Réduire le périmètre lors de la prochaine inspection.'],
 ['MAX2_INCIDENT_PLAN_CONTENT','Il faut décrire la cause, le changement et un test de régression qui préserve les tests existants.'],
 ['TEACHER_APPROVAL_CANDIDATE_SHA_STALE','La version candidate a changé depuis la revue. Il faut inspecter la nouvelle version.'],
]);
export function max2DiagnosticQuestion(text) {
  if(typeof text!=='string'||text.length>320||!text.includes('_'))return null;
  const clean=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
  if(!clean||clean.length>160)return null;
  const code=clean.replace(/^(?:mel|stp)[ ,]+/,'')
    .replace(/^(?:pourquoi|que signifie|que veut dire|c['’]est quoi|explique(?:[- ]moi)?|comment (?:resoudre|corriger|debloquer)) /,'')
    .replace(/^(?:le (?:code|verrou|blocage)|l['’]erreur|erreur) *:? */,'')
    .replace(/[?!. ]+$/,'').replace(/^`([a-z0-9_]+)`$/,'$1').toUpperCase();
  const meaning=diagnosticMeanings.get(code);
  return meaning?{code,meaning}:null;
}

// Match an active mission or the last correlated Teacher review.
// Never promote a
// diagnostic from text, documentation or an old watchdog row.
export function explainCitedMax2Diagnostic(text,result,answer){
  const cited=max2DiagnosticQuestion(text);
  if(!cited)return answer;
  const work=result?.work;
  const last=work?.max2?.teacher_decision;
  const correlated=work?.active_jobs?.length===1&&work.coordination||
    work?.active_jobs?.length===0&&last?.code===cited.code&&last.message&&last.at===Date.parse(work.watchdog?.last_tick_at);
  const confirmed=correlated&&work.max2?.runtime_enabled===true&&
    result.control?.paused===false&&result.control.max_autonomy===true&&result.control.owner_stopped!==true&&
    work.watchdog?.last_block_reason===cited.code&&
    Number.isFinite(Date.parse(work.watchdog.last_tick_at));
  if(confirmed)return answer;
  return 'Code cité · '+cited.code+'\n'+cited.meaning+
    '\nJe ne confirme pas ce code pour le cycle actuel.\n\n'+answer;
}
