import { isConversationOnlyTurn, ownerForbidsExecution, isObservationOnlyCapability } from './turn-intent.js';
import { max2DiagnosticQuestion } from './max2-chat-diagnostic.js';
import { isMelWorkReadinessQuestion, suppliedProgrammingExample } from '../api/chat-routing-context.js';
import { classifySemanticOwnerIntent, shouldSemanticIntentCheck, isReadOnlyAdviceRequest } from './semantic-intent.js';
import { createConversationService } from '../conversations/conversation-service.js';
import { skipCloudClassifier } from '../api/chat-local-policy.js';
import { inferKnowledgeCapability } from '../api/knowledge-intent.js';
import { inferChatMediaCapability } from '../api/chat-media-intent.js';

export function isEvolutionDevelopmentIntent(text) {
  const value = String(text || '').trim();
  if (!value || isReadOnlyAdviceRequest(value) || inferChatMediaCapability(value)) return false;
  // Teaching the owner is a conversation, not a request for MEL to build a skill.
  if (/\bapprends[-\s]moi\b/i.test(value)) return false;

  const action = /\b(?:d[ée]veloppe(?:r)?|ajoute(?:r)?|cr[ée]e(?:r)?|construis|construire|impl[ée]mente(?:r)?|apprends?|upgrade|am[ée]liore(?:r)?|modifie(?:r)?|change(?:r)?|remplace(?:r)?|supprime(?:r)?|enl[eè]ve(?:r)?|retire(?:r)?|corrige(?:r)?|r[ée]pare(?:r)?|refactor(?:e|er)?|r[ée][ée]cris|r[ée][ée]crire|[ée]dite(?:r)?|int[eè]gre(?:r)?|branche(?:r)?|raccorde(?:r)?|stylise(?:r)?|d[ée]core(?:r)?|mets?\s+[àa]\s+jour|sauvegarde(?:r)?|restaur(?:e|er)|surveille(?:r)?|build|develop|implement|add|modify|change|replace|remove|delete|fix|repair|refactor|rewrite|edit|integrate|wire|backup|restore)\b/i.test(value);

  const target = /\b(?:comp[ée]tence|capacit[ée]|module|outil|int[ée]gration|connecteur|plugin|skill|capability|connector|tool|interface|ui|avatar|th[eè]me|design|style|css|html|javascript|js|code|source|fichier|page|frontend|backend|api|route|worker|chat|prompt|r[ée]ponses?|comportement|raisonnement|orchestration|routage|m[ée]moire|roadmap|feuille\s+de\s+route|test|tests?|bouton|menu|panneau|composant|component|layout|bug|bugs|panne|r[ée]gression|regression|veille|lora|council|work|sauvegarde|restauration|backup|restore|companion|apk|mini|autonomie)\b/i.test(value);

  return action && target;
}

// GPT6 2026-10-21: an explicit instruction to execute a previously approved
// autonomy job must advance the existing queue, not propose a new capability.
export function inferApprovedAutonomyExecutionIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const approvedJob = /\b(?:travail|travaux|t[aâ]ches?|jobs?|missions?|lots?)\s+(?:(?:d[ée]j[aà]|pr[ée]alablement)\s+)?(?:approuv[ée]s?|valid[ée]s?|autoris[ée]s?)(?![a-zÀ-ÿ])/i.test(value);
  const execute = /\b(?:effectue|ex[ée]cute|lance|d[ée]marre|reprends?|continue|avance|poursuis|traite|r[ée]cup[eè]re|encha[iî]ne)\b/i.test(value);
  const autonomous = /\b(?:roadmap|max|autonomie|council|dev[- ]?bridge|dev[- ]?executor|mentor)\b|pont\s+(?:local\s+|de\s+)?d[ée]veloppement/i.test(value);
  return approvedJob && execute && autonomous ? { id: 'autonomy.tick', input: {} } : null;
}

/** "mode MAX" / "MAX" (upper case) names MEL's autonomous self-development. */
export function isMaxModeMention(text) {
  const value = String(text || '');
  return /\b(?:mode|autonomie)\s+max(?:imale|imum)?\b|\bmax\s+(?:mode|autonomy)\b/i.test(value) || /\bMAX\b/.test(value);
}

function normalizedControlText(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim().replace(/\s+/g,' ');
}

// A reference from the visible chat is only a lookup hint. It cannot
// create a new request, confer authority or select a command for replay.
export function incidentFollowup(text,context){
 const v=normalizedControlText(text).replace(/^(?:mel|stp)[ ,]+/,'').replace(/[\s?!.]+$/,'');
 if(/^(?:ou en (?:sont (?:les|tes) corrections|est la correction)|(?:suivi|etat) des (?:incidents|corrections)|quels (?:incidents|problemes) (?:restent|sont ouverts)|qu['’]as[- ]tu corrige)$/.test(v))return 'report';
 if(context?.surface!=='mel-full'||!/^(?:corrige|repare|resous|traite|regle|verifie)(?:[- ](?:le|la|les|ca|cela|ce probleme|cet incident|cette erreur))?(?: stp)?$/.test(v))return null;
 const key=context.core_notice;
 return typeof key==='string'&&/^(?:repair-TOOL_|tools-|repeat-|modules-|[A-Z_]+-\d)[a-zA-Z0-9_-]{1,118}$/.test(key)?key:'report';
}

// An elliptical request in the developer chat reads the queue. It is
// never permission to cancel, skip a receipt, resume after STOP or launch.
export function asksNextMission(text,context){
 const v=normalizedControlText(text).replace(/^(?:mel|stp)[ ,]+/,'').replace(/[\s?!\.]+$/,'');
 if(/^(?:(?:quelle est |montre[- ]moi )?la (?:prochaine (?:mission|tache)|(?:mission|tache) suivante)|pas{1,3}e? a la (?:mission|tache) suivante)(?: de max2?)?$/.test(v))return true;
 return context?.surface==='mel-full'&&(context.role==='developer'||context.requested_mode==='code')&&
   /^(?:pas{1,3}e? a la suivante|la suivante|poursuis avec la suivante)$/.test(v);
}

// Advance the selected mission via the scheduler. No new development job,
// second authority or override of a pause is implied by a chat command.
function asksMax2MissionExecution(text) {
  const v=normalizedControlText(text).replace(/^(?:mel|stp)[ ,]+/,'').replace(/[.! ]+$/,'');
  return /^(?:max2?[, ]+)?(?:termine|finis|poursuis|continue|reprends|execute|fais) (?:toute )?(?:la|cette|ta) mission(?: (?:de )?max2?)?(?: en cours)?(?: complete| de a a z| jusqu['’]au bout)?$/.test(v) && /\bmax2?\b/.test(v)
    || /^(?:(?:max2?[, ]+)?(?:prends|charge|demarre|enchaine sur) (?:une nouvelle|la prochaine|la nouvelle|la) mission(?: suivante)?(?: (?:de )?max2?)?)$/.test(v) && /\bmax2?\b/.test(v);
}

// Owner order to leave a blocked roadmap mission and continue the next open one.
// This is not permission to cancel a receipt, skip proof, resume after OWNER_STOP, or launch.
export function asksAdvancePastBlocked(text){
 const v=normalizedControlText(text).replace(/^(?:(?:mel|stp|je veux que tu|tu dois|il faut que tu)[ ,]+)+/,'').replace(/[\s?!\.]+$/,'');
 if (/^(?:debloque la file(?:,\s*prends une autre mission)?|prends une autre mission)$/.test(v)) return true;
 if(!v||v.length>180||/^(?:quelle est |montre[- ]moi )/.test(v)||! /\bbloquee?\b/.test(v))return false;
 return /^(?:passes? a la prochaine (?:mission|tache)(?: de la (?:roadmap|feuille de route))?(?: quand une est bloquee?)?|quand une (?:mission|tache) est bloquee? (?:passe|avance|enchaine) a la suivante|passe a la (?:mission|tache) suivante(?: quand une est bloquee?)?)$/.test(v);
}

// Only direct observations short-circuit conversation. A compound explanation
// or a development request keeps its ordinary answer path.
export function isMelOperationalIdentityQuestion(text) {
  const clean=normalizedControlText(text).replace(/^(?:mel|dis[- ]moi)[ ,]+/,'')
   .replace(/^(?:est[- ]ce que |pourquoi )/,'').replace(/[?! .]+$/,'');
  if(!clean||clean.length>140||/[;{}]/.test(clean))return false;
  return /^(?:qui es[- ]tu|tu es qui|tu es quoi|qu['’]es[- ]tu|quelle est ton identite|comment te definis[- ]tu|tu te definis comment|(?:tu es|es[- ]tu) (?:seulement |juste |uniquement )?(?:(?:un |une )?agent conversationnel|(?:un |une )?agent multi[- ]operationnel))$/.test(clean)
   || /^(?:(?:tu (?:peux|pourrais|sais)|peux[- ]tu|pourrais[- ]tu|sais[- ]tu|comment (?:tu peux|peux[- ]tu)) (?:te (?:debloquer|corriger|developper|ameliorer)|t['’]auto[- ]?(?:developper|corriger|ameliorer)|(?:gerer|corriger|ameliorer|developper) (?:ton|tes|du|le) code)(?: (?:seule?|toi[- ]meme))?|debloque[- ]toi(?: (?:seule?|toi[- ]meme))?)$/.test(clean);
}

// Keep a diagnosis tied to MEL, even when the owner names MAX before
// the request. Only nominal complements are allowed after the question.
function operationalDiagnosis(value){
  const scoped=/^(?:ton |le )?(?:mode |moteur )?max2?\s*[,:] +/.exec(value);
  const subject=value.slice(scoped?.[0].length??0).replace(/^(?:peux[- ]tu|tu peux|pourrais[- ]tu) /,'');
  const requestStart=/^(?:(?:(?:me )?(?:fais|faire|dresse|dresser|donne|donner|prepare|preparer)(?:[- ]moi)? )?(?:un |le |l['’])?(?:diagnostic|bilan|rapport|etat des lieux)(?: complet| actuel)?|(?:diagnostique|diagnostiquer|analyse|analyser|verifie|verifier)(?:[- ]moi)?) /;
  let request=subject.replace(requestStart,'');
  if(request===subject)return false;
  // Limit a one-letter typing error to the article before a known noun.
  request=request.replace(/^(?:[a-z]?des?|les|sur les|du|le) (?:problemes?|erreurs?|pannes?|blocages?|dysfonctionnements?|fonctionnement) /,'')
    .replace(/^(?:de |du |sur |sur le )/,'')
    .replace(/(?:,\s*| et )(?:de )?(?:ton |son |l['’])autonomie$/,'');
  if(/^(?:(?:ton |le )?(?:mode |moteur )?max2?|ton autonomie)$/.test(request))return true;
  return !!scoped&&/^(?:son fonctionnement|ses (?:erreurs|problemes|blocages|pannes)|son autonomie)$/.test(request);
}

// A report for a reviewer stays in this conversation. Recognise short
// corrections of the subject without turning a development order into a read.
export function max2ReadKind(text){
  if(max2DiagnosticQuestion(text))return 'diagnostic';
  const v=normalizedControlText(text).replace(/^(?:mel|stp)[ ,]+/,'').replace(/[?!. ]+$/,'');
  if(!v||v.length>140)return null;
  // Read the current mission and its technical evidence. A chat message
  // is never a substitute for an execution receipt.
  if (/^mandat (?:complet |max2? )?pour (?:faire|terminer) (?:toute )?la mission(?: de a a z)?$/.test(v)
      || /^(?:(?:donne|accorde|montre|affiche|verifie|confirme)(?:[- ]moi)? )?(?:(?:tous |tout )?(?:les?|des?|un) )?mandats?(?: complet| local| local teacher)?(?: a| de| pour)? (?:le mode )?max2?(?: tout le temps)?$/.test(v)
      || /^(?:(?:je veux|il faut) que )?max2? (?:a|ait|aie|doit avoir|a[- ]t[- ]il) (?:tou[st]? les mandats|le mandat complet)(?: tout le temps| en permanence)?$/.test(v)
      || /^(?:quels? (?:sont les )?mandats? (?:a|a recu|pour|de) max2?|max2? a[- ]t[- ]il le mandat complet)$/.test(v)
      || /^(?:tu (?:as |a )?|je te donne |max2? a )le mandat complet pour (?:terminer|temriner|finir|faire|mener a bien) (?:la ?|cette |chaque |toute la )mission(?: complete| de a a z)?$/.test(v)) return 'mandate';
  if(/^(?:(?:pourquoi|pourqoi|poutuquoi|poutuqoi|poutuqoui|poutquoi) (?:c['’]est|ca|max2? est|tu es) bloque[e]?|(?:pourquoi )?(?:es[- ]tu|tu es|mel est|max2? est) en (?:mode (?:de )?)?maintenance|c['’]est quoi (?:le )?mode (?:de )?maintenance|(?:si je veux te faire |comment (?:te faire )?)?sortir du ?mode (?:de )?maintenance(?:,? je fais comment)?|(?:sors|sort)(?:[- ]la)? du ?mode (?:de )?maintenance|tu as acces a tout,? mode (?:de )?maintenance ou pas)$/.test(v))return 'diagnostic';
  if(operationalDiagnosis(v))return 'report';
  if(/^pourquoi (?:le )?mode pc (?:(?:est(?:-il)? |reste |passe (?:au |en )?)(?:rouge|orange|en attente)|n['’]est(?:-il)? (?:pas|plus) vert)$/.test(v)||
     /^pourquoi max2? (?:ne (?:fonctionne|marche|demarre) (?:pas|plus)|reste bloque|est bloque) (?:a (?:15|35|60) ?%|(?:avec|sur) le profil (?:leger|equilibre|performances?))$/.test(v))return 'pc';
  if(/^(?:(?:fais|donne|prepare|redige|montre)(?:[- ]moi)? )?(?:un |le |l['’])?(?:etat ?des? lieux|rapport|diagnostic|bilan|point)(?: actuel| complet)? (?:de|sur|du) (?:le mode )?max2?(?: pour (?:chat ?gpt|gpt|codex)(?: (?:qui te corrige|pour qu['’]il te corrige|afin qu['’]il te corrige))?)?$/.test(v))return 'report';
  if(/^(?:(?:explique|decris)(?:[- ]moi)? |je (?:parle de|veux dire) )?(?:(?:le )?fonctionnement (?:de (?:ton |mon )?|du )|comment (?:fonctionne |marche |tourne |est construit )(?:ton |le )?)(?:mode |moteur )?max2?(?:,? je veux dire)?$/.test(v))return 'process';
  if(/^(?:tu (?:commences a comprendre|comprends|sais) |(?:comprends|sais)[- ]tu )?coi?mment ?tu fonc(?:ti|it)onnes(?: alors)?$/.test(v))return 'platform';
  return null;
}

export function directMelSupervisionRead(text) {
  const value = normalizedControlText(text);
  if (!value || value.length > 140 || /[;{}]/.test(value)) return false;
  if(max2ReadKind(text))return true;
  if(/\b(?:puis|ensuite|et|ou alors)\b/.test(value))return false;
  if(isMelOperationalIdentityQuestion(text))return true;
  if (/^(?:tu fais quoi pour debloquer la situation|tu peux tout faire)[?!. ]*$/.test(value)) return true;
  if (/^max2_(?:local|owner|one_click|repair|review|planning)_[a-z_]+[.?!]*$/.test(value)) return true;
  const clean = value.replace(/^(?:mel|dis[- ]moi|montre[- ]moi|donne[- ]moi)[ ,]+/,'')
    .replace(/^(?:pourquoi |est[- ]ce que |peux[- ]tu (?:verifier|controler) )/,'')
    .replace(/[\s?.!]+$/,'');
  // A self-unblocking question is a request to inspect actual MAX2 state.
  // Never treat it as permission to lift STOP, retry a command or publish.
  if (/^(?:(?:tu (?:peux|pourrais|sais)|peux[- ]tu|pourrais[- ]tu|sais[- ]tu|comment (?:tu peux|peux[- ]tu)) te debloquer(?: (?:seule?|toi[- ]meme))?|(?:tu (?:es|restes)|es[- ]tu) (?:encore |toujours )?bloquee?|(?:pourquoi )?(?:tu n['’]arrives pas a te debloquer|tu ne te debloques pas)|debloque[- ]toi(?: (?:seule?|toi[- ]meme))?)$/.test(clean)) return true;
  if (/^(?:que surveilles[- ]tu (?:dans|sur) mel|(?:l['’])?(?:etat|statut|bilan|activite|supervision) (?:des (?:modules|outils|services) de |de )mel|quels (?:outils|modules|services) de mel (?:sont en (?:erreur|panne)|tournent|sont actifs))$/.test(clean)) return true;
  if (/^(?:ou en est|que fait|qu['’]est[- ]ce que fait|(?:l['’])?(?:statut|etat|avancement|progression|blocage|activite) (?:de|du)|verifie|controle) (?:le mode )?max2?$/.test(clean)) return true;
  if (/^(?:(?:ou en est|verifie|diagnostique|court[- ]circuite|contourne|debloque) (?:le )?council|(?:etat|statut|diagnostic|blocage) du council|(?:le )?council (?:est )?(?:bloque|indisponible)|quels (?:sont tes droits|droits as[- ]tu|acces as[- ]tu)(?: sur (?:mel|max2?))?|que peux[- ]tu faire (?:sur|avec) max2?)$/.test(clean))return true;
  if (/^(?:(?:max2? |mel )?(?:peux[- ]tu|peut[- ]elle|peut[- ]il|peut) publier(?: (?:du|le|son) code)?|(?:que manque[- ]t[- ]il|qu['’]est[- ]ce qui manque) (?:a max2? )?pour publier|(?:as[- ]tu|a[- ]t[- ]elle) le droit de publier)$/.test(clean))return true;
  if (/^(?:ou en (?:es[- ]tu|est mel) (?:dans|sur|de) (?:ton|son) (?:evolution|amelioration|developpement)|(?:sais[- ]tu|vois[- ]tu|tu sais|tu vois) (?:que |si )?(?:ton moteur change|(?:codex|on) (?:change|modifie|travaille sur) ton moteur|ce qui change (?:sur|dans) ton moteur)|quels changements (?:sur|dans) ton moteur|(?:as[- ]tu|tu as) (?:un )?(?:plan|projet) d['’]amelioration (?:permanente|continue)|qu['’]as[- ]tu appris|quelle version (?:est en production|utilises[- ]tu))$/.test(clean))return true;
  if (!/^(?:le mode )?max2? /.test(clean)) return false;
  const state = clean.replace(/^(?:le mode )?max2? /,'');
  return /^(?:en est ou|fait quoi|(?:ne )?(?:fonctionne|repond|marche|code|avance|travaille|tourne|bloque)(?:-t-il)?(?: (?:toujours|otujours|encore|pas|plus|vraiment|maintenant|en ce moment|du tout)){0,4})$/.test(state)
    || /^(?:est[- ]il|est|reste|semble) (?:encore |toujours )?(?:bloque|active|en marche|a l['’]arret|en attente|en panne|en pause|actif|plante|casse|en erreur)$/.test(state);
}

export function inferAutonomyControlIntent(text, context = '') {
  const value = String(text || '').trim();
  if (!value) return null;
  const history = String(context || '').slice(-8000);

  const normalized = normalizedControlText(value);
  const max2 = /\bmax2\b/.test(normalized);
  const namedMax = max2 || isMaxModeMention(value) || /^(?:continue|reprends?|relance|arrete|pause|reactive) (?:pas )?max[.!]*$/.test(normalized);
  if (asksMax2MissionExecution(value)) return {id:'autonomy.tick',input:{}};
  if (directMelSupervisionRead(value) || (namedMax && /\b(?:ne|pas|jamais|sans|aucun|evite)\b/.test(normalized)))
    return { id:'autonomy.status', input:{} };
  if (/^(?:(?:mel|stp)[ ,]+)?(?:relance|redemarre|debloque|reprends?) (?:la file (?:de )?)?max2?[.!]*$/.test(normalized))
    return {id:'autonomy.tick',input:{}};
  if (max2 && !/^(?:(?:mel|stp)[ ,]+)?(?:continue|reprends?|relance|avance|poursuis|reactive|mets?|pause|arrete|stop) (?:le mode )?max2(?: en pause)?[.!]*$/.test(normalized))
    return {id:'autonomy.status',input:{}};
  if (/^(?:(?:mel|stp)[ ,]+)?(?:arrete|stop|pause) (?:le mode )?max2?[.!]*$/.test(normalized))
    return {id:'autonomy.pause',input:{reason:'owner-chat'}};
  const currentAutonomyDomain = namedMax || /\b(autonom(?:e|ie|isation)|auto[- ]?d[ée]veloppement|self[- ]?development|feuille\s+de\s+route|roadmap|d[ée]veloppement\s+(?:de\s+)?(?:mel|ton|tes|du\s+programme)|programme\s+mel)\b/i.test(value)
    || isMaxModeMention(value)
    || (/\bmax\b/i.test(value) && /\b(?:d[ée]ploiements?|travaux|cycles?|termine|bloqu[ée]|relance|r[ée]active)\b/i.test(value));
  // Elliptical follow-ups inherit only an explicit autonomy/release context.
  // Generic MEL/code/branch context must still reach semantic task routing.
  const contextualAutonomyDomain = /\b(?:autonomie|auto[- ]?d[ée]veloppement|self[- ]?development|feuille\s+de\s+route|roadmap|launch\s+gate|DEPLOY_APPROVED|release|d[ée]ploiement|workflow\s+de\s+release|PR\s*#?\d+)\b/i.test(history);
  if (!currentAutonomyDomain && !contextualAutonomyDomain) return null;

  const asksHow = /[?]|\b(?:comment|pourquoi|qu['’]est[- ]ce|c['’]est\s+quoi)\b/i.test(value);
  const asksResume = /\b(?:r[ée]active(?:r|z)?|remets?\s+(?:en\s+)?(?:route|marche)|enl[èe]ve\s+la\s+pause)\b/i.test(value);
  if (asksResume && !asksHow) return { id: 'autonomy.resume', input: {} };
  const asksPause = /\b(?:mets?\s+.{0,24}en\s+pause|mettre\s+en\s+pause|pause\s+(?:max|l['’]autonomie|mel))\b/i.test(value);
  if (asksPause && !asksHow) return { id: 'autonomy.pause', input: { reason: 'owner-chat' } };

  const asksAdvance = /\b(?:continue|continuer|reprends?|reprendre|avance|avancer|poursuis|poursuivre|travaille|travailler|encha[iî]ne|encha[iî]ner|relance|relancer|r[ée]concilie(?:r)?|d[ée]ploie(?:r)?|synchronise(?:r)?|termine(?:r)?)\b/i.test(value);
  // A request containing both status and action must execute the action.
  const explicitAdvance = /(?:^|[;.!?]\s*|\b(?:et|puis|ensuite)\s+)(?:continue|reprends?|avance|poursuis|travaille|encha[iî]ne|relance|r[ée]concilie|d[ée]ploie|synchronise|termine)\b/i.test(value)
    || /^\s*(?:peux|pourrais|veux)[- ]tu\s+(?:continuer|reprendre|avancer|relancer|d[ée]ployer|terminer)\b/i.test(value);
  if (asksAdvance && (!asksHow || explicitAdvance)) return { id: 'autonomy.tick', input: {} };
  if (asksHow && currentAutonomyDomain) return { id: 'autonomy.status', input: {} };

  const asksStatus = /\b(o[uù]\s+en\s+(?:es|est|sommes)|statut|status|[ée]tat|pr[êe]te?|ready|bloqu[ée]e?|reste|avancement|progression|niveau)\b/i.test(value)
    // A question about what MAX is/does is answered from the real runtime, not model memory.
    || (isMaxModeMention(value) && /(?:\bexpliqu\w*|c['’]est\s+quoi|qu['’]est[- ]ce|\bque\s+fait|\bsert\b|\bpermet\w*|\bfonctionne\w*|\bcomment\b|\bcapable\b|\bpeux\b|\bpouvoir\b|\br[ôo]le\b|\bmarche\b|\?)/i.test(value))
    || /\b(es[- ]tu|est[- ]elle)\b[^.!?]{0,80}\b(autonome|pr[êe]te?|capable)\b/i.test(value);
  if (asksStatus) return { id: 'autonomy.status', input: {} };

  return null;
}

export function inferCapabilityInspectionIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;

  const self = /\b(?:mel|toi|tu|tes|ton|ta|elle|ses)\b/i.test(value);
  const direct = /\b(?:que\s+sais[- ]?tu\s+faire|que\s+peux[- ]?tu\s+faire|tu\s+peux\s+faire\s+quoi|qu['’]est-ce\s+que\s+tu\s+(?:sais|peux)\s+faire|c['’]est\s+quoi\s+tes\s+capacit[ée]s|quelles?\s+sont\s+tes\s+(?:capacit[ée]s|comp[ée]tences|outils))\b/i.test(value);
  const capabilityDomain = /\b(?:capacit[ée]s?|comp[ée]tences?|outils?|modules?|fonctions?|fonctionnalit[ée]s?|skills?|capabilities?|ce\s+que\s+tu\s+sais\s+faire|que\s+sais[- ]?tu\s+faire|que\s+peux[- ]?tu\s+faire)\b/i.test(value);
  const asksInventory = /\b(?:quelles?|liste|inventaire|montre|affiche|connais|connaitre|sais|peux|fonctionne|marchent?|actives?|disponibles?|r[ée]elles?|[ée]tat|status|statut|audit|teste?|tester|v[ée]rifie|v[ée]rifier)\b/i.test(value);
  if (!(direct || (capabilityDomain && (self || /\btu\b/i.test(value)) && asksInventory))) return null;

  const deep = /\b(?:teste|tester|testes|v[ée]rifie|v[ée]rifier|audit\s+complet|audit\s+profond|r[ée]ellement|pour\s+de\s+vrai|smoke|ex[ée]cute|ex[ée]cuter)\b/i.test(value);
  return { id: 'capability.audit', input: { deep } };
}

export function inferSelfAuditIntent(text) {
  const value = String(text || '').trim();
  if (!/\bself[- ]?audit\b/i.test(value)) return null;
  const launch = /\b(?:lance|lancer|d[ée]marre|d[ée]marrer|ex[ée]cute|ex[ée]cuter)\b/i.test(value);
  if (!launch) return { id: 'self.audit.status', input: {} };
  return { id: 'self.audit.run', input: { level: 'DAILY' } };
}

export function inferSelfStateIntent(text, { explicitOnly = false } = {}) {
  const value = String(text || '').trim();
  if (!value) return null;

  const self = /\b(?:mel|tu|toi|ton|ta|tes|chez\s+toi)\b/i.test(value);
  const asksObservation = /\b(?:vois|voir|observes?|observer|montre|affiche|sais|connais|acc[eè]s|quel(?:le|les|s)?|[ée]tat|statut|o[uù]\s+en\s+es|qu['’]est[- ]?ce)\b/i.test(value);
  const broadSelfState = /\b(?:[ée]tat\s+(?:r[ée]el|interne|actuel)|self[- ]?state|ce\s+qui\s+(?:change|tourne)\s+chez\s+toi)\b/i.test(value);
  const internalDomain = /\b(?:m[ée]moires?|chat\s*gpt|travaux?|jobs?|processus|code|repo|repository|d[ée]p[ôo]t|branche|branch|commit|d[ée]ploiement|runtime|changements?|modifications?|impl[ée]ment(?:ation|e|er|[ée]e?s?))\b/i.test(value);
  const currentState = /\b(?:en\s+cours|actuel(?:le|les|s)?|actuellement|maintenant|re[çc]ois|re[çc]oit|r[ée]cup[eè]r(?:e|es|[ée]e?s?)?|import(?:e|[ée]e?s?|ation)|synchronis(?:e|[ée]e?s?|ation)|impl[ée]ment(?:e|er|[ée]e?s?)?|changements?|statut|[ée]tat)\b/i.test(value);

  const loose = internalDomain && currentState;
  const asksToShow = /\b(?:montre(?:-moi)?|affiche|observes?|observer)\b/i.test(value);
  const asksForPlan = /\b(?:plan|prochaines?\s+actions?|poursuis|poursuivre|continue(?:r)?)\b/i.test(value);
  const shownState = (broadSelfState || asksToShow) && !asksForPlan;
  if (!(self && asksObservation && (shownState || (!explicitOnly && loose)))) return null;
  return { id: 'self.state', input: {} };
}

export function inferCommunicationAuditIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const normalized = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const historyDomain = /\b(?:logs?|historique|conversations?|echang(?:e|es|er|e?s?)|messages?|reponses?\s+passees?|communication)\b/.test(normalized);
  const qualityDomain = /\b(?:contradic|coheren|oubli|hors\s+sujet|mauvais\s+sujet|mauvais\s+plan|reponses?\s+(?:fausses?|incoherentes?)|audit(?:e|er)?|analyse|regarde|inspecte|verifie)\b/.test(normalized);
  const relation = /\b(?:avec\s+moi|nos|notre|tes|ta|ton|mel|toi|ensemble)\b/.test(normalized);
  if (!(historyDomain && qualityDomain && relation)) return null;
  const allConversations = /\b(?:tout|tous|toutes|global|general|ensemble|historique\s+complet)\b/.test(normalized);
  return { id: 'conversation.audit', input: { allConversations } };
}

function uiIntentContext(value) {
  if (typeof value === 'string') return value.slice(-2500);
  if (!value || typeof value !== 'object') return '';
  try { return JSON.stringify(value).slice(-1500); } catch { return ''; }
}

export async function buildIntentRoutingContext(body = {}, env = {}) {
  const parts = [];
  const conversationId = String(body.conversation_id ?? body.conversationId ?? '').trim();
  if (env?.DB && conversationId) {
    try {
      const service = createConversationService(env);
      const rows = await service.getMessages(conversationId, { limit: 24, latest: true });
      const recent = (Array.isArray(rows) ? rows : []).slice(-18);
      if (recent.length) {
        parts.push(recent.map(row => {
          const role = String(row?.role || '').toLowerCase() === 'assistant' ? 'MEL' : 'USER';
          return role + ': ' + String(row?.content || '').slice(0, 1000);
        }).join('\n'));
      }
    } catch {}
  }
  const ui = uiIntentContext(body.intent_context);
  if (ui) parts.push('UI_CONTEXT: ' + ui);
  return parts.join('\n').slice(-8000);
}

export function inferWebResearchIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  if (/\b(?:mail|email|gmail|outlook|agenda|calendrier|drive|onedrive|fichier(?:s)?\s+priv[ée]s?|mes\s+fichiers|mes\s+mails)\b/i.test(value)) return null;

  const explicitWeb = /\b(?:internet|web|en\s+ligne|online|sur\s+le\s+net|sources?\s+web)\b/i.test(value);
  const explicitAction = /\b(?:cherche|chercher|recherche|rechercher|regarde|regarder|v[ée]rifie|v[ée]rifier|trouve|trouver|consulte|consulter|search|look\s*up|check|find)\b/i.test(value);
  const freshness = /\b(?:actualit[ée]s?|news|derni[eè]res?\s+(?:infos?|nouvelles?|donn[ée]es?)|latest|r[ée]cent(?:e|es|s)?|aujourd['’]hui|today|en\s+ce\s+moment|current)\b/i.test(value);
  if (!((explicitAction && explicitWeb) || (explicitAction && freshness) || (explicitWeb && freshness))) return null;

  return { id: 'web.research', input: { query: value.slice(0, 2000), depth: 2 } };
}

export function inferCodeIntegrityIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const codeDomain = /\b(?:code|source|sources|repo|repository|d[ée]p[ôo]t|github|branche|branch)\b/i.test(value);
  const integrityAction = /\b(?:int[ée]grit[ée]|integrity|propre|sain|coh[ée]rent|v[ée]rifie|v[ée]rifier|contr[ôo]le|contr[ôo]ler|check)\b/i.test(value);
  return codeDomain && integrityAction ? { id: 'code.integrity', input: {} } : null;
}

export function inferOpenWorkIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const workDomain = /\b(?:travaux?|t[âa]ches?|jobs?|work|missions?|boucles?)\b/i.test(value);
  const asksOpen = /\b(?:ouverts?|en\s+cours|en\s+attente|inachev[ée]s?|restent?|reprendre|reprends?|resume|pending|running|waiting)\b/i.test(value);
  if (!(workDomain && asksOpen)) return null;
  const limitMatch = value.match(/\b(\d{1,3})\b/);
  const limit = Math.max(1, Math.min(100, Number(limitMatch?.[1]) || 20));
  return { id: 'work.open', input: { limit } };
}

export function inferModuleProposalIntent(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const proposal = /\b(?:propose|proposer|pr[ée]pare|pr[ée]parer|imagine|imaginer|sp[ée]cifie|sp[ée]cifier|draft)\b/i.test(value);
  const moduleDomain = /\b(?:module|skill|comp[ée]tence|capacit[ée]|plugin)\b/i.test(value);
  const directCoding = /\b(?:d[ée]veloppe|impl[ée]mente|code|programme|[ée]cris\s+le\s+code|build)\b/i.test(value);
  if (!(proposal && moduleDomain) || directCoding) return null;
  return { id: 'evolution.module.propose', input: { goal: value.slice(0, 4000) } };
}

function enqueueCapability(goal, body, requestKey) {
  return {
    id: 'evolution.enqueue',
    input: {
      goal: String(goal || '').trim().slice(0, 4000),
      conversationId: String(body.conversation_id ?? body.conversationId ?? '').slice(0, 200),
      requestKey: String(requestKey || '').slice(0, 200),
    }
  };
}

function routeDeterministic(body, route, intent) {
  body.capability = route;
  body.intent_routing = { mode: 'deterministic', intent, confidence: 1 };
}

/**
 * Owner requests become durable supervised jobs or explicit read-only runtime
 * capabilities. Fast deterministic rules handle obvious commands; a
 * zero-added-cost FAST semantic classifier handles natural, elliptical and
 * contextual formulations supplied by the active UI.
 */
export async function injectEvolutionPreflightCapability(request, env = {}) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/chat' || request.method !== 'POST') return request;
  if (!(request.headers.get('content-type') || '').includes('application/json')) return request;
  let body;
  try { body = await request.clone().json(); }
  catch { return request; }
  if (!body || typeof body !== 'object' || body.capability?.id) return request;
  const text = String(body.text ?? body.message ?? body.prompt ?? '').trim();
  if (!text) return request;
  // An explicit prohibition, a pleasantry or a request for an opinion is
  // answered in conversation: no job, no capability, no classifier call.
  if (isConversationOnlyTurn(text)) return request;
  const executionForbidden = ownerForbidsExecution(text);
  // The text of a programming example is data. Do not pre-empt the
  // native handler with a development job, web lookup or semantic model.
  // An explicitly addressed change to the project retains its queue.
  if (suppliedProgrammingExample(text)) {
    const target = /\b(?:repo|repository|github|d[ée]p[ôo]t|projet|src\/|tests\/|dans MEL|de MEL)\b/i.test(text);
    if (!target || !isEvolutionDevelopmentIntent(text)) return request;
  }
  // The owner asking about web access is not asking for a public search.
  if (isMelWorkReadinessQuestion(text) && !isEvolutionDevelopmentIntent(text)
      && !inferApprovedAutonomyExecutionIntent(text)) return request;
  // A concrete media request is executed by native chat, even when its
  // subject mentions tests, code or UI. It is not a development order.
  if (inferChatMediaCapability(text)) return request;
  const requestKey = body.client_message_id ?? body.message_id ?? body.request_id ?? body.id ?? '';
  // A long instruction may mention « travaux » and « état » without asking
  // for the status sheet. Only an explicit state question keeps that route.
  const selfStateFirst = inferSelfStateIntent(text, { explicitOnly: text.length > 280 });
  const knowledgeFirst = selfStateFirst ? null : inferKnowledgeCapability(text);
  const persistentKnowledgeFirst = knowledgeFirst && (
    knowledgeFirst.id !== 'knowledge.research'
    || knowledgeFirst.input?.save_file === true
    || knowledgeFirst.input?.remember === true
  );
  if (asksAdvancePastBlocked(text) || asksMax2MissionExecution(text)) {
    // Queue advance only. The tick still refuses OWNER_STOP, pause, LOCAL_ONLY and budget gates.
    routeDeterministic(body, {id:'autonomy.tick',input:{}}, 'AUTONOMY_CONTROL');
  } else if (directMelSupervisionRead(text)||asksNextMission(text,body.intent_context)||incidentFollowup(text,body.intent_context)) {
    routeDeterministic(body, {id:'autonomy.status',input:{}}, 'AUTONOMY_CONTROL');
  } else if (selfStateFirst) {
    routeDeterministic(body, selfStateFirst, 'SELF_STATE');
  } else if (persistentKnowledgeFirst) {
    routeDeterministic(body, knowledgeFirst, 'KNOWLEDGE');
  } else if (inferApprovedAutonomyExecutionIntent(text)) {
    routeDeterministic(body, { id: 'autonomy.tick', input: {} }, 'AUTONOMY_CONTROL');
  } else if (isEvolutionDevelopmentIntent(text)) {
    body.capability = enqueueCapability(text, body, requestKey);
    body.intent_routing = { mode: 'deterministic', intent: 'DEVELOPMENT', confidence: 1 };
  } else if (text.length > 280) {
    return request;
  } else {
  const selfState = inferSelfStateIntent(text);
  const knowledge = selfState ? null : inferKnowledgeCapability(text);
  const persistentKnowledge = knowledge && (
    knowledge.id !== 'knowledge.research'
    || knowledge.input?.save_file === true
    || knowledge.input?.remember === true
  );

  if (selfState) {
    routeDeterministic(body, selfState, 'SELF_STATE');
  } else if (persistentKnowledge) {
    routeDeterministic(body, knowledge, 'KNOWLEDGE');
  } else if (isEvolutionDevelopmentIntent(text)) {
    body.capability = enqueueCapability(text, body, requestKey);
  } else {
    const possibleAdvance = /\b(?:continue|continuer|reprends?|reprendre|avance|avancer|poursuis|poursuivre|travaille|travailler|encha[iî]ne|encha[iî]ner|relance|relancer|r[ée]concilie(?:r)?|d[ée]ploie(?:r)?|synchronise(?:r)?|termine(?:r)?)\b/i.test(text);
    // D1 history is only needed to resolve an actual elliptical follow-up.
    // Ordinary conversation goes directly to native chat, without a
    // preliminary DB lookup and a second model inference.
    const elliptical = text.length <= 220 && /^(?:fais[- ]?le|fait|oui|non|vas[- ]?y|go|comme ça|plus\b|moins\b|enlève ça|enleve ca|garde|change|mets|rajoute|retire|corrige tout|peux[- ]?tu faire ça|et maintenant|et là|ou en es[- ]?tu)\b/i.test(text);
    const inlineContext = typeof body.intent_context === 'string' ? body.intent_context : '';
    const maybeContextual = (possibleAdvance || elliptical) && text.length <= 300;
    const contextualRoutingContext = maybeContextual
      ? await buildIntentRoutingContext(body, env)
      : '';

    const autonomy = inferAutonomyControlIntent(text, contextualRoutingContext);
    const selfAudit = autonomy ? null : inferSelfAuditIntent(text);
    const capabilityInspection = autonomy || selfAudit ? null : inferCapabilityInspectionIntent(text);
    const communicationAudit = autonomy || capabilityInspection ? null : inferCommunicationAuditIntent(text);
    const codeIntegrity = autonomy || capabilityInspection || communicationAudit ? null : inferCodeIntegrityIntent(text);
    const openWork = autonomy || capabilityInspection || communicationAudit || codeIntegrity ? null : inferOpenWorkIntent(text);
    const moduleProposal = autonomy || capabilityInspection || communicationAudit || codeIntegrity || openWork ? null : inferModuleProposalIntent(text);
    const webResearch = autonomy || capabilityInspection || communicationAudit || codeIntegrity || openWork || moduleProposal ? null : inferWebResearchIntent(text);

    if (autonomy) routeDeterministic(body, autonomy, 'AUTONOMY_CONTROL');
    else if (selfAudit) routeDeterministic(body, selfAudit, 'SELF_AUDIT');
    else if (capabilityInspection) routeDeterministic(body, capabilityInspection, 'CAPABILITY_STATUS');
    else if (communicationAudit) {
      if (communicationAudit.input.allConversations !== true) {
        communicationAudit.input.conversationId = String(body.conversation_id ?? body.conversationId ?? '').slice(0, 200);
      }
      routeDeterministic(body, communicationAudit, 'COMMUNICATION_AUDIT');
    }
    else if (codeIntegrity) routeDeterministic(body, codeIntegrity, 'CODE_INTEGRITY');
    else if (openWork) routeDeterministic(body, openWork, 'OPEN_WORK');
    else if (moduleProposal) routeDeterministic(body, moduleProposal, 'MODULE_PROPOSAL');
    else if (webResearch) routeDeterministic(body, webResearch, 'WEB_RESEARCH');
    else if (persistentKnowledge) routeDeterministic(body, knowledge, 'KNOWLEDGE');
    else {
      // No semantic fanout for plain chat. The classifier is reserved for
      // explicit unresolved action/research turns that passed the cheap gate.
      const semanticContext = contextualRoutingContext || inlineContext;
      if (!shouldSemanticIntentCheck(text, semanticContext) || await skipCloudClassifier(env, body)) return request;
      const semantic = await classifySemanticOwnerIntent({
        text,
        context: semanticContext,
        env,
        AI: env?.AI,
      });
      if (!semantic || semantic.intent === 'NONE') return request;
      if (semantic.intent === 'DEVELOPMENT_REQUEST') {
        body.capability = enqueueCapability(semantic.resolvedGoal || text, body, requestKey);
      } else if (semantic.intent === 'AUTONOMY_ADVANCE') {
        body.capability = { id: 'autonomy.tick', input: {} };
      } else if (semantic.intent === 'AUTONOMY_STATUS') {
        body.capability = { id: 'autonomy.status', input: {} };
      } else if (semantic.intent === 'CAPABILITY_STATUS') {
        body.capability = { id: 'capability.audit', input: { deep: /\b(?:teste|test|v[ée]rifie|audit\s+complet|audit\s+profond|r[ée]ellement|smoke|ex[ée]cute)\b/i.test(text) } };
      } else if (semantic.intent === 'SELF_STATE') {
        body.capability = { id: 'self.state', input: {} };
      } else if (semantic.intent === 'WEB_RESEARCH') {
        body.capability = { id: 'web.research', input: { query: String(semantic.resolvedQuery || text).slice(0, 2000), depth: 2 } };
      } else {
        return request;
      }
      body.intent_routing = {
        mode: 'semantic',
        intent: semantic.intent,
        confidence: semantic.confidence,
      };
    }
  }
  }

  if (executionForbidden && body.capability?.id && !isObservationOnlyCapability(body.capability.id)) return request;

  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  return new Request(request.url, { method: request.method, headers, body: JSON.stringify(body), redirect: request.redirect });
}
