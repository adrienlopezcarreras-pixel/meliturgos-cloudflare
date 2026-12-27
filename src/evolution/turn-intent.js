// Shared speech-act guards for owner chat. They decide whether a turn may
// reach tools at all; they never grant authority and never select a tool.

function fold(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
}

const EXEC_VERB = '(?:modifi\\w*|chang\\w*|corrig\\w*|repar\\w*|develop\\w*|implement\\w*|ajout\\w*|cre\\w*|supprim\\w*|retir\\w*|remplac\\w*|lanc\\w*|execut\\w*|deploy\\w*|publi\\w*|commit\\w*|demarr\\w*|enclench\\w*|programm\\w*|ecri\\w*|touch\\w*|fai\\w*|agi\\w*|enqueue\\w*|mission\\w*|job\\w*|travail\\w*|code\\w*)';
const EXEC_OBJECT = '(?:mission|job|tache|travail|developpement|correction|modification|action|changement)s?';

const FORBIDS = [
  // « ne modifie pas », « n'exécute rien », « ne lance plus »
  new RegExp(`\\bn(?:e |')\\s*(?:le |la |les |l'|y |en |me |te |t')?\\s*${EXEC_VERB}\\s+(?:pas|plus|rien|jamais|aucun\\w*)\\b`),
  // « ne va pas modifier », « ne commence pas à coder »
  new RegExp(`\\bne\\s+(?:va|vas|commence|cherche|essaie)\\s+pas\\s+(?:a\\s+)?(?:le |la |les |l')?${EXEC_VERB}\\b`),
  // « sans modifier », « sans rien lancer », « sans créer de mission »
  new RegExp(`\\bsans\\s+(?:(?:rien|aucun\\w*)\\s+)?(?:le |la |les |l')?${EXEC_VERB}\\b`),
  // « pas d'exécution », « aucune mission », « pas de mission »
  new RegExp(`\\b(?:pas|aucun\\w*|zero)\\s+(?:de\\s+|d'|d'une\\s+)?(?:nouvelle\\s+)?(?:execution|${EXEC_OBJECT})\\b`),
  // « je ne veux pas que tu ajoutes… »
  new RegExp(`\\bje\\s+ne\\s+veux\\s+pas\\s+que\\s+tu\\s+${EXEC_VERB}\\b`),
  /\bn'?(?:y\s+)?touche\s+pas\b/,
  /\bpas\s+(?:encore\s+)?(?:l'heure|le moment)\s+(?:de|d')\s*(?:lancer|executer|modifier|coder)/,
  /\b(?:je\s+veux|j'aimerais|on\s+va)\s+(?:juste|seulement|simplement|uniquement)\s+(?:discuter|parler|echanger|ton avis|ton opinion|comprendre|reflechir)/,
  /\b(?:uniquement|seulement|juste|simplement)\s+(?:une\s+)?(?:discussion|conversation|analyse|opinion|reflexion|lecture)\b/,
  /\b(?:avant|sans)\s+(?:toute|de)\s+(?:execution|modification|mission|action)\b/,
];

// A later, separate affirmative order (« mais lance… », « puis corrige… ») is
// the only thing allowed to override an earlier prohibition.
const AFFIRMATIVE_AFTER = new RegExp(`(?:\\bmais\\b|\\bpuis\\b|\\bensuite\\b|\\bapres quoi\\b|[;.!]\\s*)\\s*(?:maintenant\\s+)?(?:lance|execute|cree|ajoute|corrige|repare|modifie|supprime|deploie|demarre|developpe|implemente)\\b`);

/** The owner explicitly forbids execution, mutation or mission creation. */
export function ownerForbidsExecution(text) {
  const value = fold(text);
  if (!value) return false;
  // Each new explicit prohibition supersedes any earlier positive order.
  // Search all occurrences, including repeated uses of the same expression.
  let lastVetoEnd = -1;
  for (const re of FORBIDS) {
    for (const m of value.matchAll(new RegExp(re.source, re.flags + 'g'))) {
      lastVetoEnd = Math.max(lastVetoEnd, m.index + m[0].length);
    }
  }
  if (lastVetoEnd < 0) return false;
  return !AFFIRMATIVE_AFTER.test(value.slice(lastVetoEnd));
}

const GREETING = /\b(?:bonjour|bonsoir|bonne\s+(?:journee|soiree|nuit)|salut|coucou|hello|hey|hi|yo|slt)\b/g;
const WELLBEING = /\b(?:comment\s+(?:vas|va|allez|te\s+sens|tu\s+te\s+sens|se\s+passe)(?:\s*-?\s*(?:tu|vous|toi|t-il))?|(?:et\s+)?toi|ca\s+va(?:\s+bien)?|tu\s+vas\s+bien|quoi\s+de\s+neuf|la\s+forme|tout\s+va\s+bien|merci|s'il\s+te\s+plait|stp|svp|mel|ma\s+chere|mon\s+amie)\b/g;
const TIME_FILLER = /\b(?:aujourd'?\s*hui|en\s+ce\s+moment|maintenant|actuellement|ce\s+(?:matin|soir)|ce\s+jour|ces\s+jours(?:-ci)?|aujourdhui)\b/g;

/**
 * Greeting / wellbeing / pleasantry with no factual subject. Time words such
 * as « aujourd'hui » describe MEL's day, they are not a request for current facts.
 */
export function isSocialSmallTalk(text) {
  const value = fold(text);
  if (!value || value.length > 160) return false;
  const rest = value.replace(GREETING, ' ').replace(WELLBEING, ' ').replace(TIME_FILLER, ' ')
    .replace(/\b(?:je|tu|il|elle|vous|nous|j'|t'|vas|va|allez|es|est|suis|bien|mal|super|content|heureux|ravi|plaisir|de|te|se|voir|revoir|retrouver|un|le|la|les|et|ou|que|qu|comment|aller|pas|trop|encore|toujours|tres|bon|bonne|journee|soiree|moi|aussi|alors|donc|dis|dit|dis-moi|moi|ca|cela|ici|la)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  const social = /\b(?:bonjour|bonsoir|salut|coucou|hello|hey|slt|comment\s+(?:vas|va|allez|te\s+sens)|ca\s+va|quoi\s+de\s+neuf|la\s+forme)\b/.test(value);
  return social && rest.length === 0;
}

/** Opinion / analysis / explanation requests are conversation, not orders. */
export function isDiscussionOnlyRequest(text) {
  const value = fold(text).replace(/^(?:mel|stp)[ ,]+/, '');
  if (!value) return false;
  const discussion = /\b(?:ton\s+avis|ton\s+opinion|qu'en\s+penses[- ]tu|que\s+penses[- ]tu|qu'est[- ]ce\s+que\s+tu\s+penses|donne[- ]moi\s+(?:ton|un)\s+avis|ce\s+que\s+tu\s+en\s+penses|discutons|parlons|reflechissons|dis[- ]moi\s+ce\s+que\s+tu)\b/.test(value);
  if (!discussion) return false;
  return !/(?:\bpuis\b|\bensuite\b|\bet\s+(?:ensuite\s+)?)\s*(?:lance|execute|cree|ajoute|corrige|repare|modifie|supprime|deploie|demarre|developpe|implemente)\b/.test(value);
}

/** Pleasantry or opinion request: conversation only, no tool at all. */
export function isConversationOnlyTurn(text) {
  return isDiscussionOnlyRequest(text) || isSocialSmallTalk(text);
}

/** True when a turn may not execute or mutate (observation tools stay allowed). */
export function isNonExecutableTurn(text) {
  return ownerForbidsExecution(text) || isConversationOnlyTurn(text);
}

const CHATGPT = String.raw`chat\s*-?\s*gpt`;
const ASK_CHATGPT = new RegExp(String.raw`\b(?:demande|demandes|demander|consulte|consultes|consulter|interroge|interroges|interroger|sollicite|solliciter)\b[^.!?\n]{0,30}\b${CHATGPT}\b|\b(?:avis|opinion)\s+(?:de|d['’])\s*${CHATGPT}\b|\b${CHATGPT}\b[^.!?\n]{0,20}\b(?:peut|pourrait)\b[^.!?\n]{0,20}\b(?:aider|r[ée]pondre|avis)\b`, 'i');
const ASK_VERB = String.raw`(?:demande[rs]?|consulte[rs]?|interroge[rs]?|sollicite[rs]?)`;
const NO_ASK_CHATGPT = new RegExp(String.raw`\b(?:ne|n['’])\s*${ASK_VERB}\s+(?:plus\s+|jamais\s+|pas\s+)[^.!?\n]{0,30}\b${CHATGPT}\b|\b(?:ne|n['’])\s*(?:\w+\s+){0,2}pas\s+${ASK_VERB}\b[^.!?\n]{0,30}\b${CHATGPT}\b|\bsans\b[^.!?\n]{0,15}\b${ASK_VERB}\b[^.!?\n]{0,30}\b${CHATGPT}\b`, 'i');

// An explicit veto may contain an adverb, a subordinate prohibition, or
// a negative quantifier after the named provider. Keep each veto in its
// own bounded clause; a missed veto must never cause an external dispatch.
const CONSULT_CLAUSE = String.raw`[^.!?;\n]`;
const CONSULT_NEGATION = String.raw`(?:pas|plus|jamais|aucune?)`;
const NO_ASK_CHATGPT_EXTENDED = new RegExp(
  String.raw`\b(?:ne|n['’])\s*${ASK_VERB}\b${CONSULT_CLAUSE}{0,20}\b${CONSULT_NEGATION}\b${CONSULT_CLAUSE}{0,30}\b${CHATGPT}\b` +
  String.raw`|\b(?:ne|n['’])\s*(?:veux|souhaite|permets|autorise)\b${CONSULT_CLAUSE}{0,20}\b${CONSULT_NEGATION}\s+que\s+tu\s+${ASK_VERB}\b${CONSULT_CLAUSE}{0,30}\b${CHATGPT}\b` +
  String.raw`|\b(?:ne|n['’])\s*${ASK_VERB}\b${CONSULT_CLAUSE}{0,30}\b${CHATGPT}\b${CONSULT_CLAUSE}{0,20}\b${CONSULT_NEGATION}\b`,
  'i'
);

/** A provider-specific veto also forbids automatic advisory consultations. */
export function ownerForbidsChatGPTConsultation(text) {
  const value = String(text ?? '');
  return NO_ASK_CHATGPT.test(value) || NO_ASK_CHATGPT_EXTENDED.test(value);
}

/** The owner explicitly asks MEL to consult ChatGPT (and did not forbid it). */
export function isExplicitChatGPTConsultRequest(text) {
  const value = String(text ?? '');
  return ASK_CHATGPT.test(value) && !ownerForbidsChatGPTConsultation(value);
}

const READ_ACTIONS = new Set(['read', 'list', 'search', 'get', 'status', 'state', 'inspect', 'audit', 'describe', 'recent', 'history', 'integrity', 'open']);

/** A capability that only observes; allowed even when the owner forbids execution. */
export function isObservationOnlyCapability(id) {
  const parts = String(id || '').split('.');
  return parts.length > 1 && READ_ACTIONS.has(parts.at(-1)) && !/(?:^|\.)(?:enqueue|tick|run|write|send|delete|create)(?:\.|$)/.test(String(id));
}
