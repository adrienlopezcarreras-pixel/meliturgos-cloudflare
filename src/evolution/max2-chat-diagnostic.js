// These descriptions explain conditions only. They never describe a live
// operation, command, remedy or receipt as already observed.
const diagnosticMeanings=new Map([
 ['MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY','La réponse locale ne respecte pas le format du verdict. La prochaine revue doit préciser les deux champs JSON sans modifier les preuves ni accorder de validation.'],
 ['MAX2_LOCAL_TEACHER_RETRY_READY','La dernière tentative est archivée. Vérifier le motif et la disponibilité du PC avant une nouvelle revue. Ce code ne vaut pas approbation.'],
 ['MAX2_TEACHER_PROOF_TURN_DEVICE_BUSY','Le profil retarde Teacher et une commande attend encore son résultat. La revue garde sa place. Le prochain cycle vérifiera la file avant le test logiciel.'],
 ['MAX2_LOCAL_TEACHER_PARK_UNVERIFIED','Le passage de la mission en attente reste incertain. Vérifier la file, le mandat et les reçus de commande sans rejouer la demande.'],
 ['MAX2_TEACHER_PROOF_TURN_RESERVED','Une attente du PC peut laisser passer le test logiciel de la boucle de correction. La demande de revue reste conservée.'],
 ['MAX2_TEACHER_PROOF_TURN_RETURNED','La demande reprend sa place. Il faut relire le reçu du test séparément et vérifier le PC avant tout envoi.'],
 ['MAX2_LOCAL_TEACHER_REJECTED','Un refus de Teacher clôt la tentative. Vérifier le périmètre et le test attendu avant toute nouvelle proposition.'],
 ['MAX2_LOCAL_TEACHER_REVISION_REQUIRED','Teacher demande une révision du plan. La prochaine inspection doit prendre en compte son avis.'],
 ['MAX2_CONTENTION_RETRY_EXHAUSTED','Après cinq tentatives de réservation du poste, la demande reste sans envoi. Vérifier les reçus et la disponibilité du poste avant de reprendre.'],
 ['MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED','Teacher doit examiner la version courante sous le mandat en vigueur. Un ancien avis ne suffit pas.'],
 ['MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','Il faut rapprocher le reçu de Teacher de la mission, de la version et du mandat.'],
 ['MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED','Le reçu de Teacher ne suffit pas pour autoriser la suite. Comparer le journal, la commande, la version et le mandat avant toute reprise.'],
 ['MAX2_LOCAL_TEACHER_RECEIPT_ABSENT','Le reçu de Teacher manque. Vérifier la commande dans le journal du poste avant de décider si une nouvelle inspection est possible.'],
 ['MAX2_LOCAL_TEACHER_RECEIPT_RECONCILIATION_REQUIRED','Le reçu doit correspondre à la commande initiale et à sa version. Aucune répétition tant que le résultat reste incertain.'],
 ['MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN','Le résultat de Teacher est incertain. Rechercher la réponse à la commande initiale avant tout nouvel envoi.'],
 ['MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED','Le journal du poste signale une commande à vérifier. Il faut retrouver son reçu avant de lancer un autre calcul.'],
 ['MAX2_LOCAL_APPROVED_RELEASE_PENDING','La version candidate et la version autorisée diffèrent après la revue. MAX2 conserve le reçu, contrôle la branche et le mandat, puis demande une nouvelle revue pour la nouvelle version.'],
 ['MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED','La branche candidate reste à vérifier. MAX2 conserve le reçu de Teacher et attend de confirmer la version avant de lancer le plan.'],
 ['MAX2_LOCAL_TEACHER_RELEASE_PENDING','La version candidate et la version autorisée diffèrent. La demande reste en attente. MAX2 vérifie leur concordance et le mandat avant de lancer Teacher.'],
 ['MAX2_LOCAL_PLAN_EXPIRED_BEFORE_CLAIM','Le PC n’a pas pris ce calcul à temps. Je garde le reçu expiré et je vérifie le poste avant une nouvelle demande.'],
 ['MAX2_LOCAL_PLAN_DEADLINE_COOLDOWN','Le moteur local a signalé la fin du calcul sans réponse à l’échéance. Je garde les réponses précédentes et je vérifie le poste avant de reprendre ce calcul.'],
 ['MAX2_LOCAL_PLAN_CPU_COOLDOWN','Le PC a interrompu le calcul du plan. MAX2 garde les réponses déjà reçues et vérifie la charge et le mandat avant de reprendre le calcul interrompu.'],
 ['MAX2_LOCAL_TEACHER_CPU_COOLDOWN','Après une interruption pour charge excessive, attendre la fin du délai de repos et une nouvelle mesure du processeur.'],
 ['LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE','Le contrôle du profil local a échoué. Vérifier la version du moteur, le profil effectif, la mesure CPU et la disponibilité du poste.'],
 ['MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE','Il manque la lecture du fichier cible sur la version candidate. Vérifier son chemin et sa révision avant de soumettre la demande à Teacher.'],
 ['MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','Le poste ne confirme pas le format du plan. Vérifier le format accepté avant de demander une nouvelle inspection.'],
 ['MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED','Une commande du poste reste à rapprocher du plan. Vérifier son reçu avant tout nouvel envoi.'],
 ['MAX2_LOCAL_CONTROL_INTERRUPTED','Le PC n’a pas confirmé le contrôle pendant le calcul. Reçus archivés, mission reportée sans renvoi de commande. Nouvelle revue Teacher avant toute autre tentative.'],
 ['MAX2_LOCAL_PLAN_DEFERRED','Plusieurs revues sans plan exploitable. Mission reportée au second passage, reçus conservés. Une autre mission peut avancer. Aucun renvoi de commande.'],
 ['MAX2_LOCAL_PLAN_RETRY_LIMIT','Les plans successifs sont restés invalides. La mission reste ouverte avec les reçus archivés. Une autre mission peut avancer.'],
 ['MAX2_LOCAL_CODE_DEFERRED','Le plan a été validé mais le code reste inutilisable après plusieurs tentatives. La mission reste ouverte pour le second passage. Les autres objectifs peuvent avancer.'],
 ['MAX2_LOCAL_CODE_RETRY_LIMIT','Les essais de code sont épuisés pour cette mission. Les reçus sont archivés et la place est libre pour un autre objectif.'],
 ['MAX2_LOCAL_PLAN_RESULT_INCOMPLETE','La commande de plan est terminée avec une réponse incomplète. Vérifier le modèle, le signal de fin, la version et le mandat avant une nouvelle revue de Teacher. Aucun renvoi de cette commande.'],
 ['MAX2_LOCAL_AUTHORITY_CHECK_UNAVAILABLE','La vérification de l’autorité est indisponible. Vérifier la connexion et le mandat. Aucun rejeu de la commande.'],
 ['MAX2_LOCAL_TERMINAL_FAILURE','La commande locale a échoué. Vérifier le reçu et la cause avant de préparer une autre tentative sous mandat.'],
 ['MAX2_LOCAL_BRIDGE_VALIDATION_PENDING','Paquet qualifié pour les tests. La livraison attend les résultats du pont et de la CI de la candidate.'],
 ['MAX2_LOCAL_COUNCIL_WAIT','Un test a échoué. Les modèles du Council local doivent examiner le résultat avant une nouvelle revue.'],
 ['MAX2_LOCAL_COUNCIL_REVIEWED','Les deux avis locaux sont enregistrés. La mission repasse par Teacher et les tests.'],
 ['MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED','Un paquet peut être préparé sans être qualifié. Son application attend une vérification indépendante sur le poste réel.'],
 ['MAX2_PROOF_TEMPLATE_COPIED','Le codeur a renvoyé un élément du gabarit. La proposition doit contenir une fonction et un test exécutables.'],
 ['MAX2_PROOF_EDITS_INVALID','La modification proposée ne respecte pas le format, la structure de la fonction ou celle du test. Vérifier la sortie ok et les deux appels à la même capacité, avec et sans preuve.'],
 ['MAX2_PROOF_SCOPE_INVALID','Il faut comparer les fichiers et les emplacements du changement au contrat de la mission.'],
 ['MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY','Les plans contiennent un champ trop long et un champ vide. La nouvelle inspection doit vérifier six champs de 48 caractères maximum chacun.'],
 ['MAX2_INCIDENT_PLAN_LENGTH','Un champ dépasse la limite de 48 caractères. Demander une réponse plus courte sans tronquer le reçu.'],
 ['MAX2_INCIDENT_PLAN_EMPTY','Un champ obligatoire est vide. Vérifier que les six détails sont renseignés dans une même réponse.'],
 ['MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH','Un plan ne respecte pas le format JSON et un autre contient un détail de plus de 48 caractères. Vérifier les neuf champs dans une seule réponse sans les tronquer.'],
 ['MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY','Un plan ne respecte pas le format JSON et un autre laisse un champ obligatoire vide. Demander les six détails sans cases vides à recopier. Aucun des deux plans ne suffit pour écrire du code.'],
 ['MAX2_INCIDENT_PLAN_FORMAT','Le format du plan est invalide. Vérifier les neuf champs attendus dans une seule réponse JSON.'],
 ['MAX2_INCIDENT_PLAN_PATH','Le chemin du plan doit correspondre au fichier inspecté par Teacher.'],
 ['MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE','Les réponses ne fournissent pas de plan acceptable. Vérifier la décision et écarter les copies du gabarit.'],
 ['MAX2_INCIDENT_PLAN_TEMPLATE','Le plan reprend le gabarit. Exiger une correction concrète et un nouveau test.'],
 ['MAX2_INCIDENT_PLAN_DECISION','La décision proposée ne répond pas au contrat. Le plan doit prévoir une modification vérifiable.'],
 ['MAX2_INCIDENT_PLAN_CONTEXT','Le contexte dépasse la capacité du codeur. Réduire le périmètre lors de la prochaine inspection.'],
 ['MAX2_INCIDENT_PLAN_CONTENT','Il faut décrire la cause, le changement et un test de régression qui préserve les tests existants.'],
 ['TEACHER_APPROVAL_CANDIDATE_SHA_STALE','La version candidate a changé depuis la revue. Il faut inspecter la nouvelle version.'],
]);
// A PC observation is independent of the last watchdog tick. A compatible
// profile is not proof of an execution, and a past refusal may have expired.
export function max2ResourceNotice(observation){
 const {kind,cpu_percent:cpu,threshold_percent:limit,free_ram_mb:free,required_ram_mb:required}=observation||{};
 if(kind==='PC_CPU_BUSY'&&[70,80].includes(limit)&&Number.isFinite(cpu)&&cpu>=limit&&cpu<=100)
  return 'Charge totale du PC à '+String(cpu).replace('.',',')+' %. MAX2 attend une mesure sous '+limit+' %.';
 if(kind==='INSUFFICIENT_FREE_RAM'&&Number.isSafeInteger(free)&&free>=0&&Number.isSafeInteger(required)&&free<required)
  return 'Mémoire disponible de '+free+' Mio. Le profil demande au moins '+required+' Mio libres.';
 return null;
}

export function max2PcStatus(max2){
 const sample=max2?.local_observation;
 if(!sample)return null;
 if(max2.local_ready===true&&sample.kind==='PROFILE'){
  const profiles={light:'Léger 15 %',balanced:'Équilibré 35 %',performance:'Performances 60 %'};
  if(typeof sample.profile==='string'&&Object.hasOwn(profiles,sample.profile))
   return 'Profil '+profiles[sample.profile]+' disponible pour MAX2. Seul un reçu confirme l’exécution du modèle.';
 }
 if(max2.local_ready!==false)return null;
 switch(sample.kind){
  case 'PROFILE_UPDATE':return 'Le moteur Windows actuel accepte uniquement le profil Léger pour MAX2. Les profils Équilibré à 35 % et Performances à 60 % nécessitent la mise à jour signée 1.5.50 ou ultérieure avec le contrat v3. Je conserve le profil choisi.';
  case 'MEASURE_AGAIN':return 'Il manque une mesure récente et valide du PC. Sa charge actuelle reste inconnue.';
  case 'COMPUTE_BUSY':return 'Un autre calcul occupe le PC. Le créneau local reste indisponible.';
  case 'MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED':return 'Le journal du PC signale une commande à vérifier. Son reçu est nécessaire avant tout nouveau calcul.';
  default:return max2ResourceNotice(sample);
 }
}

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

// A model response is never evidence of a maintenance lock.
export async function maintenanceDiagnostic(db,answer){
 const {readMaintenanceFence}=await import('../maintenance/maintenance-gate.js');
 const gate=await readMaintenanceFence(db);
 const state=gate.paused===false?'Le serveur confirme qu’aucune maintenance ne bloque MEL.':
  gate.reason==='MAINTENANCE_IN_PROGRESS'?'Une maintenance est en cours. La reprise attend sa clôture vérifiée.':
  gate.reason==='EXPIRED_MAINTENANCE_REQUIRES_RECOVERY'?'La maintenance a expiré. Il reste à vérifier le résultat de l’opération avant la reprise.':
  'Je ne peux pas confirmer l’état de maintenance du serveur.';
 return state+'\n\n'+answer;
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
