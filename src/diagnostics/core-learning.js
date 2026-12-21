// Operational lessons only. Never store a reply, prompt, exception, tool
// parameter or external instruction as a rule or as a development objective.
import {recordError} from './error-ledger.js';
import {max2Decision,max2RepairDetail} from '../evolution/max2-coordination.js';

const lessons=new Map([
 ['KNOWLEDGE_GAP',['Je n’ai pas pu établir une réponse.','Vérifier les sources locales disponibles. Si la preuve manque, poser une question précise et ne rien inventer.']],
 ['CAPABILITY_GAP',['Je n’ai pas pu effectuer une action.','Vérifier les outils actifs et leurs autorisations. Proposer une étape réalisable sans contourner une limite.']],
 ['LOCAL_WAIT',['Une ressource locale est indisponible.','Relire la disponibilité du poste et attendre les ressources avant une nouvelle commande.']],
 ['BLOCKED',['Une étape est bloquée.','Identifier la condition manquante, vérifier le dernier reçu et conserver les commandes incertaines sans les rejouer.']],
 ['INCOMPLETE_REPLY',['Une réponse a été interrompue.','Répondre brièvement, vérifier que la sortie est complète et reprendre uniquement la partie manquante.']],
 ['CHAT_FAILED',['Une réponse a échoué.','Diagnostiquer le traitement de la réponse, ajouter un test de régression et vérifier le résultat localement.']],
 ['PLAN_REVIEW',['La planification demande une nouvelle vérification.','Comparer le reçu de Teacher à la version active et conserver les preuves avant toute reprise.']],
 ['COMMAND_FAILED',['Une commande a échoué.','Reproduire la panne en isolation et vérifier la correction avant toute nouvelle exécution.']],
]);
function lessonRule(kind){
 const fixed=lessons.get(kind);
 if(fixed)return fixed;
 // Only use the two closed catalogues. Never display text from the ledger.
 const decision=max2Decision(kind),repair=max2RepairDetail(kind);
 return decision?.blocked===true&&repair?[decision.message,repair]:null;
}
export function replyLesson(payload={}){
 if(!payload||payload.approval_required||payload.pending===true)return null;
 if(payload.truncated===true||payload.response_truncated===true)return 'INCOMPLETE_REPLY';
 if(typeof payload.code==='string'&&/^(?:LOCAL_(?:AI|COMPUTE|PC)|PC_LOCAL|COMPANION_(?:OFFLINE|UNAVAILABLE))/.test(payload.code))return 'LOCAL_WAIT';
 if(payload.code==='LOCAL_ONLY_ACTION_UNAVAILABLE')return 'CAPABILITY_GAP';
 if(payload.analysis_error==='CHAT_INFERENCE_FAILED'||payload.failed===true)return 'CHAT_FAILED';
 const answer=typeof payload.text==='string'?payload.text.slice(0,360).trim().normalize('NFD')
   .replace(/[\u0300-\u036f]/g,'').replace(/[’]/g,"'").toLowerCase():'';
 // Only leading first-person statements from the assistant. Never classify
 // quoted examples, an owner instruction or a tool's argument as a failure.
 if(/^(?:je (?:ne )?(?:sais pas|connais pas|peux pas (?:confirmer|verifier|etablir))|je n'ai (?:pas (?:assez |d'information|de preuve|de source)|aucune (?:information|preuve))|i (?:do not|don't) know)\b/.test(answer))return 'KNOWLEDGE_GAP';
 if(/^(?:je (?:ne )?peux pas|je n'ai pas acces|je (?:ne )?suis pas en mesure|je suis incapable|i (?:cannot|can't))\b/.test(answer))return 'CAPABILITY_GAP';
 if(/^(?:je suis bloquee?|blocage|action bloquee?|en attente d'une autorisation)\b/.test(answer))return 'BLOCKED';
 if(payload.ok===false||/^(?:erreur (?:interne|technique)|je n'ai pas pu|echec de la reponse)\b/.test(answer))return 'CHAT_FAILED';
 return null;
}
export function lessonForConversation(recent){
 if(!Array.isArray(recent))return '';
 const previous=recent.slice(-6).reverse().find(row=>['assistant','mel'].includes(row?.role));
 const kind=replyLesson({text:previous?.content,truncated:previous?.metadata?.truncated});
 return kind?'En cas de difficulté comparable, '+lessons.get(kind)[1]:'';
}
export async function rememberLesson(db,kind,{now=Date.now(),technical=false}={}){
 const rule=lessonRule(kind);
 if(!rule||!db?.prepare)return null;
 // A textual declaration can change guidance only. Only a verified
 // technical failure can open a software correction in the existing queue.
 return recordError(db,{source:technical&&kind==='CHAT_FAILED'?'core/chat':'core/lesson',
  code:kind,detail:rule[1],now,covered:!(technical&&kind==='CHAT_FAILED')}).catch(()=>null);
}
export function observeReply(db,payload,{waitUntil,releaseSmoke=false,technical=false}={}){
 if(releaseSmoke||!db?.prepare)return;
 const kind=replyLesson(payload);
 if(!kind)return;
 const saved=rememberLesson(db,kind,{technical});
 if(typeof waitUntil==='function'){try{waitUntil(saved);}catch{}}
 return saved;
}
export async function readCoreLesson(db,now=Date.now()){
 const row=await db.prepare("SELECT source,code,last_seen,first_seen,count FROM mel_error_ledger WHERE source IN ('core/chat','core/lesson') AND last_seen BETWEEN ? AND ? ORDER BY last_seen DESC,code LIMIT 1")
  .bind(now-86400000,now).first();
 const rule=lessonRule(row?.code);
 if(!rule||![row.first_seen,row.last_seen,row.count].every(n=>Number.isSafeInteger(n)&&n>0)||row.first_seen>row.last_seen||row.last_seen>now)return null;
 return {at:row.last_seen,key:'learn-'+row.code+'-'+row.first_seen+'-'+Math.floor(row.last_seen/3600000),
  title:'Ce que je dois améliorer',text:lessons.has(row.code)
   ?rule[0]+' J’ai enregistré la consigne suivante. '+rule[1]+' Le résultat reste à vérifier.'
   :rule[0]};
}
