// Interpret an utterance as a proposed operation without dispatching tools.
import { suppliedProgrammingExample, isMelWorkReadinessQuestion } from './chat-routing-context.js';
import { inferKnowledgeCapability } from './knowledge-intent.js';
import { isToolProtocolExampleRequest } from './agent-tools.js';
import { privateConnectedDataRequest } from './connected-data-intent.js';
import { inferCurrentFactVerificationPolicy } from './current-fact-reliability.js';

// What MEL really is and can do, stated in every chat turn: without it the
// model describes a bare text model ("no web, no PC, no persistence").
const CHAT_CAPABILITIES = 'CE QUE TU ES VRAIMENT : MEL dispose d’outils réels selon le manifeste runtime : recherche web publique, stockage D1, MEL Companion Windows, MEL WORK et tâches planifiées. Code déclaré ne signifie pas service externe vérifié : seules les exécutions et leurs états le prouvent.';

export function inferChatGPTHistoryCapability(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const explicit = /\b(?:chat\s*collector|collector|historique\s+chatgpt|archives?\s+chatgpt|anciennes?\s+(?:discussions?|conversations?)|dans\s+(?:nos|mes)\s+(?:discussions?|conversations?)|qu['’]est[- ]?ce\s+qu['’]on\s+avait|qu['’]est[- ]?ce\s+que\s+j['’]avais|on\s+avait\s+d[ée]cid[ée]|rappelle[- ]?moi\s+ce\s+qu['’]on)\b/i.test(value);
  if (!explicit) return null;
  return { id: 'chatgpt.history.search', input: { query: value, limit: 12 } };
}

export function isPersonalProfileRecall(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  const normalized = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\b(?:que sais[- ]?tu (?:de|sur) moi|ce que tu sais (?:de|sur) moi|dis[- ]?moi ce que tu sais (?:de|sur) moi|tu (?:me )?connais|qui je suis|mon profil|profil (?:personnel|complet)|a mon sujet|sur moi|ton createur|de ton createur|moi ton createur)\b/.test(normalized)) return true;

  const personalSignals = [
    /\b(?:comment je m['’]?appelle|quel est mon nom|mon prenom|mon nom)\b/,
    /\b(?:ou je vis|ou j['’]?habite|mon lieu de vie|ma ville|mon village)\b/,
    /\b(?:ma femme|mon epouse|mon mari|mes enfants|mon fils|ma fille|ma famille)\b/,
    /\b(?:ce que j['’]?aime|j['’]?aime dans la vie|mes gouts|mes preferences|ce que je prefere)\b/,
    /\b(?:mes metiers|mon metier|mes professions|ma profession|mon travail|mon parcours professionnel|j['’]?ai travaille)\b/,
    /\b(?:mes projets|mon projet|mes activites|mon activite|ce que je fais)\b/,
  ];
  const signalCount = personalSignals.reduce((count, pattern) => count + (pattern.test(normalized) ? 1 : 0), 0);
  const asksPersonalFact = /\?|\b(?:comment|ou|quel|quelle|quels|quelles|qu['’]?est[- ]?ce|est[- ]?ce que|sais[- ]?tu)\b/.test(normalized);
  return signalCount >= 2 || (signalCount >= 1 && asksPersonalFact);
}

export function shouldRetrieveArchiveRecall(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  if (/\b(?:souviens[- ]?toi|rappelle[- ]?moi|m[ée]moire|historique|anciennes?\s+conversations?|qu['’]est[- ]?ce\s+que\s+tu\s+sais)\b/i.test(value)) return true;
  if (value.length <= 100 && /^(?:ok|oui|non|go|maj|avance|continue|reprends?|fais[- ]?le|vas[- ]?y|et\s+maintenant|et\s+l[àa]|comme\s+ça|celle[- ]?l[àa]|celui[- ]?l[àa]|ça|ca|ceci|cela)[ ?.!,…]*$/i.test(value)) return false;
  const tokens = (value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]{4,}/g) || [])
    .filter(x => !/^(?:avec|pour|dans|cette|cela|comme|mais|plus|faire|peux|veux|dois|tout|tous|toute|toutes|quoi|comment|alors|encore)$/.test(x));
  return new Set(tokens).size >= 2;
}

function extractCodePath(value) {
  return String(value || '').match(/((?:src|tests|\.github|\.agents)\/[A-Za-z0-9_./-]+\.(?:js|mjs|cjs|ts|tsx|jsx|json|md|txt|yml|yaml|toml|css|html|sql|sh|ps1)|worker\.js|package\.json|wrangler\.jsonc)/i)?.[1] || null;
}

function recentText(recent = []) {
  return (Array.isArray(recent) ? recent : []).slice(-8).map(row => String(row?.content || '')).join('\n');
}

function normalizedFeedbackText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function previousConversationPair(recent = []) {
  const rows = Array.isArray(recent) ? recent : [];
  let assistantIndex = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (String(rows[i]?.role || '').toLowerCase() === 'assistant' && String(rows[i]?.content || '').trim()) {
      assistantIndex = i;
      break;
    }
  }
  if (assistantIndex < 0) return null;

  let userIndex = -1;
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    if (String(rows[i]?.role || '').toLowerCase() === 'user' && String(rows[i]?.content || '').trim()) {
      userIndex = i;
      break;
    }
  }
  if (userIndex < 0) return null;

  return {
    original_request: String(rows[userIndex].content || '').trim(),
    failed_response: String(rows[assistantIndex].content || '').trim(),
  };
}

export function inferNegativeFeedbackCouncilRecovery(text, recent = []) {
  const normalized = normalizedFeedbackText(text).replace(/[.!?,;:…]+$/g, '').trim();
  if (!normalized) return null;

  const pair = previousConversationPair(recent);
  if (!pair) return null;

  const strongFailure = /^(?:tu n[' ]?y arrives? pas|tu n[' ]?arrives? pas|ca ne marche pas|cela ne marche pas|ça ne marche pas|ce n[' ]?est pas ca|ce n[' ]?est pas ça|non ce n[' ]?est pas ca|non ce n[' ]?est pas ça|non ca ne marche pas|non ça ne marche pas|tu as echoue|tu as échoué|echec|échec|rate|raté|reessaie|réessaie|corrige|non recommence|recommence)(?:\b|$)/i.test(String(text || '').trim());
  const simpleNegative = /^(?:non|nop|nope)$/.test(normalized);
  if (!strongFailure && !simpleNegative) return null;

  // A bare "non" is commonly an answer to a question. Do not launch an
  // expensive recovery council when MEL's immediately previous turn was itself
  // asking the owner a question. Explicit failure wording still wins.
  if (simpleNegative && /\?\s*$/.test(pair.failed_response)) return null;

  return {
    trigger: strongFailure ? 'EXPLICIT_NEGATIVE_FEEDBACK' : 'BARE_NEGATIVE_FEEDBACK',
    feedback: String(text || '').trim().slice(0, 2000),
    original_request: pair.original_request.slice(0, 12000),
    failed_response: pair.failed_response.slice(0, 12000),
  };
}

function inferCapabilityForRecovery(text, recent = [], intentContext = {}) {
  const value = String(text || '').trim();
  if (!value) return null;
  if (suppliedProgrammingExample(value)) return inferNativeCodeCapability(value, recent);
  if (isMelWorkReadinessQuestion(value)) return {id:'self.state',input:{}};
  const personalProfileIntent = isPersonalProfileRecall(value);
  return inferNativeExecutionCapability(value, recent)
    || inferNativeSelfActivityCapability(value)
    || inferNativeComputerCapability(value)
    || (!personalProfileIntent ? inferChatGPTHistoryCapability(value) : null)
    || inferDirectCurrentWebCapability(value, intentContext)
    || inferKnowledgeCapability(value)
    || inferNativeCodeCapability(value, recent);
}

const SAFE_COUNCIL_RECOVERY_RETRY_CAPABILITIES = new Set([
  'capability.audit',
  'capability.audit.status',
  'autonomy.bridge.status',
  'autonomy.activity',
  'self.state',
  'conversation.audit',
  'code.read',
  'code.search',
  'code.integrity',
  'web.research',
  'chatgpt.history.search',
]);

export function inferSafeCouncilRecoveryRetry(recovery, recent = [], intentContext = {}) {
  if (!recovery?.original_request) return null;
  const inferred = inferCapabilityForRecovery(recovery.original_request, recent, intentContext);
  if (!inferred?.id || !SAFE_COUNCIL_RECOVERY_RETRY_CAPABILITIES.has(String(inferred.id))) return null;
  return inferred;
}

function extractNativeSearchQuery(value) {
  const source = String(value || '').trim();
  const quoted = source.match(/[`'"]([^`'"]{2,120})[`'"]/);
  if (quoted) return quoted[1];

  const afterVerb = source.match(/(?:cherche|chercher|recherche|trouve|trouver|localise|localiser|search|find)\s+(?:dans\s+)?(?:ton|le|du|les)?\s*(?:code|sources?|repo|d[ée]p[ôo]t|github)?\s*[:,-]?\s*(.{2,160})/i);
  const tail = afterVerb?.[1]?.replace(/[?.!]+$/g, '').trim() || source;
  const symbols = tail.match(/\b[A-Za-z_$][A-Za-z0-9_$.-]{2,}\b/g) || [];
  const ignored = /^(?:cherche|chercher|recherche|trouve|trouver|localise|localiser|search|find|dans|ton|elle|faire|avec|cela|comment|pourquoi|code|source|sources|fichier|fonction|classe|module|github|repo|repository|depot|dépôt|defined|where|used|utilise|utilisee|définie|definie|est|où)$/i;
  const filtered = symbols.filter(symbol => !ignored.test(symbol));
  const codeLike = filtered.filter(symbol => /[A-Z_$]/.test(symbol.slice(1)) || /[_.$-]/.test(symbol)).at(-1);
  return String(codeLike || filtered.at(-1) || tail || 'MELITURGOS').slice(0, 300);
}

// Writing a standalone example is distinct from inspecting MEL's sources.
// Repository paths, live inspection, edits and compound actions keep their
// existing capability routing, permission checks and evidence requirements.
function standaloneCodeExercise(input) {
  const value = input.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (extractCodePath(input) || /\b(?:repo|repository|depot|github|gitlab|branche|fichier|file|projet|module|sources?|mel|ton code|tes fonctions|code\.(?:read|search)|cherche|recherche|trouve|inspecte|lis|ouvre|search|read|open|modifie|patch|corrige|teste|verifie|execute|lance|deploie|publie|installe)\b/.test(value)) return false;
  return /\b(?:ecris|ecrire|donne|montre|propose|genere|redige|write|show|give)\b/.test(value)
    && /\b(?:fonction|function|methode|class|classe|script|exemple|example|code|algorithme)\b/.test(value)
    && /\b(?:python|javascript|typescript|java|ruby|rust|golang|php|sql|html|css|bash|swift|kotlin|csharp|c\+\+|c#)(?!\w)/.test(value);
}

function conversationCapabilities(full, brief) {
  if (!brief) return full;
  return CHAT_CAPABILITIES + ' Ne demande jamais de secret, de jeton ou de clé. Ne confirme aucune action sans preuve.';
}

export function inferNativeCodeCapability(text, recent = []) {
  const value = String(text || '').trim();
  if (!value || (isToolProtocolExampleRequest(value) && /\bcode\.(?:read|search|integrity)\b/i.test(value))) return null;
  const history = recentText(recent);
  const contextual = `${history}\n${value}`;
  const pathNow = extractCodePath(value);
  if (!pathNow && suppliedProgrammingExample(value)
      && !/\b(?:repo|repository|github|d[ée]p[ôo]t)\b/i.test(value)) return null;
  const talksCodeNow = /\b(code|source|repo|repository|d[ée]p[ôo]t|github|fichier|fonction|classe|module|branche|branch)\b/i.test(value);
  const talksCodeRecently = /\b(code|source|repo|repository|d[ée]p[ôo]t|github|fichier|fonction|classe|module|branche|branch)\b/i.test(history);
  const asksRead = /\b(lis|lire|ouvre|ouvrir|affiche|montre|read|open|contenu)\b/i.test(value);
  const asksSearch = /\b(cherche|chercher|recherche|trouve|trouver|localise|localiser|search|find)\b/i.test(value);
  const asksAccess = /\b(acc[eè]s|acc[eè]der|capable\s+d['’]acc[eè]der|voir|inspecte|inspecter|analyse|analyser)\b/i.test(value);
  const asksIntegrity = /\b(int[ée]grit[ée]|integrity|v[ée]rifie(?:r)?|contr[ôo]le(?:r)?|coh[ée]rence|code\s+sain|code\s+propre|sources?\s+propres?)\b/i.test(value)
    && /\b(code|source|repo|repository|d[ée]p[ôo]t|github|fichier|branche|branch)\b/i.test(contextual);
  const followUpAccess = talksCodeRecently && /\b(?:y\s+acc[eè]der|y\s+as[- ]?tu\s+acc[eè]s|tu\s+y\s+as\s+acc[eè]s|toujours\s+acc[eè]s|vraiment\s+acc[eè]s|ce\s+code|ce\s+repo|ce\s+d[ée]p[ôo]t|le\s+lire|le\s+voir|l['’]inspecter|tu\s+m['’]as\s+dit[^.!?]{0,80}(?:acc[eè]s|code|repo|d[ée]p[ôo]t)|tu\s+as\s+dit[^.!?]{0,80}(?:acc[eè]s|code|repo|d[ée]p[ôo]t))\b/i.test(value);
  if (!talksCodeNow && !pathNow && !followUpAccess && !asksIntegrity) return null;
  if (!asksSearch && !asksIntegrity && !followUpAccess && standaloneCodeExercise(value)) return null;
  const path = pathNow || (followUpAccess ? extractCodePath(history) : null);
  if (asksIntegrity) return { id: 'code.integrity', input: {} };
  if (path && (asksRead || asksAccess || followUpAccess || /\b(?:explique|diagnostique|comprends)\b/i.test(value))) {
    const range = value.match(/\b(?:lignes?|lines?)\s+(\d+)(?:\s*(?:[àa]|-|–|to|through)\s*(\d+))?/i);
    return {id:'code.read', input:{path, ...(range ? {start_line:Number(range[1]), ...(range[2] ? {end_line:Number(range[2])} : {})} : {})}};
  }
  if (asksSearch) {
    return {
      id: 'code.search',
      input: {
        query: extractNativeSearchQuery(value),
        ...(path ? { path } : {}),
      },
    };
  }
  // Never invent a source target. Access/read questions without an explicit or
  // resolvable repository path are answered from capability truth, not by
  // silently reading a default file such as src/router.js.
  if (asksAccess || asksRead || followUpAccess) return null;
  return { id: 'code.search', input: { query: extractNativeSearchQuery(value) } };
}


/**
 * Let the owner address any actually registered low-risk tool by its exact id.
 * This is a chat routing convenience, not a second executor or permission gate:
 * input, authorization, health and output are still checked by CapabilityBus.
 * Never infer a mutation from a vague conversational sentence.
 */
export function inferExplicitRegisteredCapability(text, runtime) {
  const value = String(text || '').trim();
  const match = value.match(/^(?:utilise|exécute|execute|lance|appelle|teste)\s+(?:(?:la|le)\s+|l['’])?(?:capabilit[eé]|capability|comp[eé]tence|outil)\s+[`"']?([a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+)[`"']?(?:\s+(?:avec|input|param[eè]tres?)\s+(\{[\s\S]*\}))?\s*$/i);
  if (!match || !runtime?.bus?.describe) return null;
  let record;
  try { record = runtime.bus.describe(match[1]); } catch { return null; }
  // General text cannot opt in to sensitive work; structured capability calls
  // and the existing explicit approvals handle those cases instead.
  if (record?.enabled !== true || String(record?.risk).toUpperCase() !== 'LOW' || record?.approval?.required === true) return null;
  let input = {};
  if (match[2]) {
    try { input = JSON.parse(match[2]); } catch { return null; }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  }
  return { id: String(record.id), input, execution_intent: 'EXPLICIT_REGISTERED_CAPABILITY' };
}

export function inferNativeExecutionCapability(text, recent = []) {
  const value = String(text || '').trim();
  if (!value) return null;
  const normalized = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // A cap-stress-* ID is a durable D1 job, NOT a GitHub Actions run id.
  // Resolve elliptical link requests from the immediately preceding exchange,
  // then read the exact job through capability.audit.status instead of
  // allowing a model to invent an /actions/runs/<uuid> URL.
  const linkQuestion = /\b(?:lien|url|adresse)\b/.test(normalized)
    && /\b(?:donne|montre|quel|quelle|exact|ouvre|voir|trouve|retrouve|envoie|as[- ]tu)\b/.test(normalized);
  const directJob = value.match(/\bcap-stress-[a-f0-9-]{20,}\b/i)?.[0] || null;
  const recentAssistant = Array.isArray(recent)
    ? recent.slice(-3).reverse().find(row => String(row?.role || '') === 'assistant' && /\bcap-stress-[a-f0-9-]{20,}\b/i.test(String(row?.content || '')))
    : null;
  const referencedJob = directJob || String(recentAssistant?.content || '').match(/\bcap-stress-[a-f0-9-]{20,}\b/i)?.[0] || null;
  if (linkQuestion && referencedJob) {
    return {
      id: 'capability.audit.status',
      input: { job_id: referencedJob },
      execution_intent: 'GLOBAL_CAPABILITY_STRESS_LINK',
    };
  }

  const bridgeSubject = /\b(?:dev\s*bridge|bridge\s+local|poller|packages?\s+ready|paquets?\s+ready)\b/.test(normalized);
  const bridgeAction = /\b(?:verifi(?:e|er)|inspect(?:e|er)|controle(?:r)?|etat|statut|poll(?:e|er)?|consomm(?:e|er)|claim(?:e|er)?)\b/.test(normalized);
  if (bridgeSubject && bridgeAction) {
    return {
      id: 'autonomy.bridge.status',
      input: { limit: 20 },
      execution_intent: 'DEV_BRIDGE_LIVE_INSPECTION',
    };
  }

  const stressStatus = /\b(?:statut|progression|rapport|resultat|resultats|ou\s+en\s+est|ou\s+en\s+sont).*\b(?:stress\s*test|stresstest|stress-test|audit\s+global)\b/.test(normalized)
    || /\b(?:stress\s*test|stresstest|stress-test|audit\s+global).*\b(?:statut|progression|rapport|resultat|resultats|termine|fini)\b/.test(normalized);
  // Elliptical updates belong to the latest actual conversation subject, not
  // the model's guess from remembered figures. Only specialize when the last
  // assistant reply explicitly concerns the persistent capability stress.
  const briefUpdate = /^(?:maj|mise\s+a\s+jour|update|du\s+nouveau|des\s+nouvelles|alors)[\s.!?]*$/.test(normalized.trim());
  const latestAssistant = briefUpdate && Array.isArray(recent)
    ? recent.slice().reverse().find(row => row?.role === 'assistant')
    : null;
  const lastSubject = String(latestAssistant?.content || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const stressFollowup = briefUpdate && /\b(?:stress[- ]?test|stresstest|audit\s+(?:global|persistant)|cap-stress-[a-f0-9-]{20,})\b/.test(lastSubject);
  if (stressStatus || stressFollowup) {
    const recentJob = stressFollowup ? String(latestAssistant?.content || '').match(/\bcap-stress-[a-f0-9-]{20,}\b/i) : null;
    const jobMatch = value.match(/\bcap-stress-[a-f0-9-]{20,}\b/i) || recentJob;
    return {
      id: 'capability.audit.status',
      input: jobMatch ? { job_id: jobMatch[0] } : {},
      execution_intent: 'GLOBAL_CAPABILITY_STRESS_STATUS',
    };
  }

  const globalStress = /\b(?:stress\s*test|stresstest|stress-test|audit(?:e|er)?\s+(?:global|complet|toutes?\s+(?:tes|les)\s+capacites)|test(?:e|er)?\s+toutes?\s+(?:tes|les)\s+capacites|verifi(?:e|er)\s+que\s+tout\s+fonctionne|verifi(?:e|er)\s+toutes?\s+(?:tes|les)\s+capacites)\b/.test(normalized);
  if (!globalStress) return null;

  return {
    id: 'capability.audit',
    input: { deep: true },
    execution_intent: 'GLOBAL_CAPABILITY_STRESS_TEST',
  };
}

export function inferNativeSelfActivityCapability(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const normalized = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const direct = /\b(?:tu as fait quoi|qu['’]?as[- ]?tu fait|qu['’]?est[- ]?ce que tu as fait|qu['’]?est ce que tu as fait|ce que tu as fait|ton activite recente|tes travaux recents|ton travail recent)\b/.test(normalized);
  const autonomyContext = /\b(?:max|autonom|roadmap|job|travail|activite|evolution|ledger)\b/.test(normalized);
  // A question about what MEL did, not the bare words « activité » / « travaux » (which also appear in ordinary requests).
  const activityQuestion = /\b(?:fait quoi|as[- ]?tu fait|tu as fait|travaille sur quoi|avanc(?:e|es|er) sur quoi|ton activite|tes travaux)\b/.test(normalized);
  if (!direct && !(autonomyContext && activityQuestion)) return null;
  return { id: 'autonomy.activity', input: { limit: 30 } };
}

export function inferNativeComputerCapability(text) {
  const value=String(text||'').trim();
  if(!value)return null;
  const computer=/\b(?:pc|ordinateur|bureau|écran|ecran|windows)\b/i.test(value);
  const status=/(?:état|etat|statut|connecté|connecte|en ligne|hors ligne|disponible)/i.test(value);
  // A connected Windows PC may be the target of an explicit screenshot.
  // Do not let the incidental word connected swallow the capture command.
  if(computer&&/\b(?:capture|screenshot|photo|montre|affiche|regarde)\b/i.test(value)&&/\b(?:écran|ecran|bureau|pc|ordinateur)\b/i.test(value)){
    return {id:'computer.quick',input:{kind:'screenshot'}};
  }
  if(computer&&status)return {id:'computer.status',input:{}};

  const open=value.match(/\b(?:ouvre|ouvrir|lance|lancer|démarre|demarre)\s+(?:le\s+|la\s+|l['’])?(bloc[- ]?notes|notepad|calculatrice|calculator|explorateur|explorer|edge|msedge|firefox|chrome)\b/i);
  if(open){
    const key=open[1].toLowerCase().replace(/\s+/g,'-');
    const apps={'bloc-notes':'notepad','blocnotes':'notepad','notepad':'notepad','calculatrice':'calculator','calculator':'calculator','explorateur':'explorer','explorer':'explorer','edge':'msedge','msedge':'msedge','firefox':'firefox','chrome':'chrome'};
    return {id:'computer.quick',input:{kind:'open_app',app:apps[key]||apps[open[1].toLowerCase()]||key,approve_sensitive:true}};
  }

  if(computer){
    const typed=value.match(/(?:^|\s)(?:écris|ecris|tape|saisis|inscris)\s+(.+?)[.!?]*$/i);
    if(typed&&typed[1]?.trim()){
      const targetSuffix=/\s+(?:sur|dans)\s+(?:(?:le|la|mon|ma|mes)\s+|l['’])?(?:pc|ordinateur|bureau|windows|fenêtre|fenetre)\s*$/i;
      const requestedText=typed[1].trim().replace(targetSuffix,'').trim();
      if(requestedText)return {id:'computer.quick',input:{kind:'type_text',text:requestedText.slice(0,4096),approve_sensitive:true}};
    }

    const key=value.match(/\b(?:appuie|presse)\s+(?:sur\s+)?(?:la\s+touche\s+)?(entrée|entree|enter|tab|tabulation|ctrl\+l|alt\+tab)\b/i);
    if(key){
      const map={'entrée':'ENTER','entree':'ENTER','enter':'ENTER','tab':'TAB','tabulation':'TAB','ctrl+l':'CTRL+L','alt+tab':'ALT+TAB'};
      return {id:'computer.quick',input:{kind:'press_key',key:map[key[1].toLowerCase()]||key[1].toUpperCase()}};
    }

    if(/\b(?:descends|défile\s+vers\s+le\s+bas|defile\s+vers\s+le\s+bas|scroll\s+down)\b/i.test(value))return {id:'computer.quick',input:{kind:'scroll',delta_y:-240}};
    if(/\b(?:remonte|défile\s+vers\s+le\s+haut|defile\s+vers\s+le\s+haut|scroll\s+up)\b/i.test(value))return {id:'computer.quick',input:{kind:'scroll',delta_y:240}};
  }
  return null;
}

function inferDirectCurrentWebCapability(text, intentContext = {}) {
  const value = String(text || '').trim();
  if (!value || privateConnectedDataRequest(value)) return null;
  // A continuation has no current fact to look up.
  if (/^(?:et\s+)?maintenant[ ?.!,…]*$/i.test(value)) return null;
  if (/\b(?:mes\s+(?:mails?|emails?|fichiers?|documents?|photos?|messages?|contacts?|calendriers?|agendas?)|gmail|outlook|onedrive|google\s+drive|agenda|calendrier)\b/i.test(value)) return null;

  const verificationPolicy = inferCurrentFactVerificationPolicy(value);
  const currentInfo = Boolean(verificationPolicy) || /\b(?:m[ée]t[ée]o|quel\s+temps|temp[ée]rature|pluie|vent|pr[ée]visions?|actualit[ée]s?|news|aujourd['’]hui|demain|ce\s+soir|maintenant|actuellement|en\s+ce\s+moment|derni[eè]res?\s+(?:infos?|nouvelles?|donn[ée]es?)|latest|r[ée]cent(?:e|es|s)?|prix|tarif|cours|cotation|bourse|bitcoin|crypto|taux\s+de\s+change|horaires?|ouvert|ouverte|fermeture|trafic|score|r[ée]sultat|classement|programme|disponibilit[ée]|disponible|date\s+de\s+sortie|pr[ée]sident\s+actuel|ministre\s+actuel|maire\s+actuel|pdg\s+actuel|ceo\s+actuel)\b/i.test(value);
  const nearbyInfo = /\b(?:pr[eè]s\s+de\s+moi|proche\s+de\s+moi|[àa]\s+proximit[ée]|aux\s+alentours|le\s+plus\s+proche|la\s+plus\s+proche|restaurants?|pizzerias?|pharmacies?|caf[ée]s?|stations?\s+service|supermarch[ée]s?|magasins?)\b/i.test(value);
  const knowledgeRequest=inferKnowledgeCapability(value);
  const publicResearch=knowledgeRequest?.id==='knowledge.research' && knowledgeRequest.input?.save_file!==true && knowledgeRequest.input?.remember!==true;
  if (!currentInfo && !nearbyInfo && !publicResearch) return null;

  const approximateLocation = String(intentContext?.approximate_location || '').trim().slice(0, 240);
  const query = publicResearch && !currentInfo && !nearbyInfo ? knowledgeRequest.input.query : nearbyInfo && approximateLocation
    ? `${value} — zone réseau approximative: ${approximateLocation}`
    : value;
  const input = { query: query.slice(0, 2000), depth: 2 };
  if (verificationPolicy?.preferred_domains?.length) input.domains = verificationPolicy.preferred_domains.slice(0, 3);
  if (verificationPolicy?.official_seed_urls?.length) input.seed_urls = verificationPolicy.official_seed_urls.slice(0, 6);
  return { id: 'web.research', input };
}

export {
  CHAT_CAPABILITIES,
  inferDirectCurrentWebCapability,
  standaloneCodeExercise,
  conversationCapabilities
};
