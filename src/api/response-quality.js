function cleanText(value) {
  return String(value || '').replace(/\r\n/g, '\n').trim();
}

export function inferResponseMode(userText) {
  const text=cleanText(userText);
  if(!text) return 'standard';
  const compact=/^(?:ok|go|maj|avance|continue|fini\s*\??|c['’]est\s+bon\s*\??|ça\s+marche\s*\??|ca\s+marche\s*\??|et\s+l[àa]\s*\??|maintenant\s*\??|tu\s+vois\s*\??)$/i.test(text)
    || (text.length<=90 && /\b(?:c['’]est\s+bon|fini|termin[ée]|ça\s+marche|ca\s+marche|avance|maj|statut|status|o[uù]\s+en\s+est|o[uù]\s+en\s+es)\b/i.test(text));
  if(compact) return 'compact_status';
  if(/\b(?:explique|pourquoi|comment|d[ée]taille|analyse|compare|apprends[- ]?moi|teach|explain)\b/i.test(text)) return 'explanatory';
  if(/^\s*(?:est[- ]?ce\s+que|tu\s+peux|peux[- ]?tu|as[- ]?tu|tu\s+as|est[- ]?il|est[- ]?elle)\b/i.test(text) && text.length<180) return 'direct_answer';
  return 'standard';
}

export function inferPresentationMode(userText) {
  const text=cleanText(userText);
  const responseMode=inferResponseMode(text);
  if(responseMode==='compact_status'||responseMode==='direct_answer') return 'compact';
  const structured=/\b(?:audit|rapport|roadmap|feuille\s+de\s+route|état\s+des\s+lieux|etat\s+des\s+lieux|compare|comparaison|tableau|liste|étapes?|etapes?|plan|synthèse|synthese|détaill[ée]|detaille|complet|structure|organise)\b/i.test(text)
    || text.length>=420;
  return structured?'structured':'natural';
}

// MEL-CHAT-07: a message often carries several asks ("corrige X, puis
// déploie, et dis-moi Y") and may correct an earlier answer. Both must reach
// the model explicitly, or the reply answers only the first ask.
export function extractSubRequests(userText) {
  const text=cleanText(userText);
  if(!text) return [];
  const parts=text
    // Strip list markers, not leading numbers, decimals or negative operands.
    .replace(/^[ \t]*(?:\d+[.)]|\*|-(?![ \t]*\d))[ \t]+/gm,'')
    .split(/(?:\n+|[;?!]\s+|\.\s+|,?\s+(?:puis|ensuite|et\s+aussi|et\s+ensuite|apr[eè]s\s+[çc]a)\s+|\s+et\s+(?=(?:dis|donne|explique|v[ée]rifie|corrige|fais|lance|montre|regarde|ajoute|supprime|d[ée]ploie|teste|lis|compare|r[ée]sume|cite|classe|analyse)\b))/i)
    .map(cleanText)
    .filter(part=>part.length>=3);
  return parts.length>1?parts.slice(0,8):[];
}

// Opt in only for an entire, explicit, single-operation integer request.
// There is no evaluation of arbitrary expressions or conversion via Number.
export function requestedIntegerResult(userText) {
  if (typeof userText !== 'string' || userText.length > 240) return null;
  const text = userText.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/\s+/g,' ').replace(/−/g,'-');
  const match = /^(?:(?:combien (?:font|fait|vaut)|calcule|what is) )?([+-]?\d{1,30}) ?([+\-*×x/÷]) ?([+-]?\d{1,30}) ?=?[?.! ]+(.+)$/.exec(text);
  if (!match) return null;
  const [,left,operator,right,instruction] = match;
  if (!/^(?:(?:(?:donne|reponds|renvoie) )?(?:juste|seulement|uniquement) (?:(?:avec|par) )?le (?:nombre|resultat)|le (?:nombre|resultat) (?:seulement|uniquement)|(?:only|just) the number|number only)[.!]?$/.test(instruction))
    return null;
  const a = BigInt(left), b = BigInt(right);
  if (operator === '+') return String(a + b);
  if (operator === '-') return String(a - b);
  if (operator === '/' || operator === '÷') return b !== 0n && a % b === 0n ? String(a / b) : null;
  return String(a * b);
}

// Keep errors, refusals, units and explanations intact. Only a numeric answer
// or a bare equation can be checked and reduced to the requested integer.
export function formatIntegerAnswer(answer, expected) {
  if (expected == null || typeof answer !== 'string' || answer.length > 256) return answer;
  const text = answer.trim().replace(/−/g,'-').replace(/\s+/g,' ');
  const number = /^(?:(?:le r[ée]sultat|la r[ée]ponse|the answer) (?:est|is) |[+-]?\d{1,30} ?[+\-*×x/÷] ?[+-]?\d{1,30} ?= ?)?(?:\*\*|\x60)?[+-]?\d{1,60}(?:\*\*|\x60)?\.?$/i;
  return number.test(text) ? expected : answer;
}

export function latestUserCorrection(messages=[]) {
  const rows=Array.isArray(messages)?messages:[];
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i];
    if(row?.role!=='user') continue;
    const text=cleanText(typeof row.content==='string'?row.content:'');
    if(/^(?:non\b|pas\s+[çc]a|je\s+voulais\s+dire|en\s+fait\b|plut[ôo]t\b|rectification\b|je rectifie\b|correction\b|pardon\b|erreur\b|tu\s+t['’]es\s+tromp)|\b(?:ce\s+n['’]est\s+pas\s+ce\s+que|je\s+n['’]ai\s+pas\s+dit|corrige\s+toi)\b/i.test(text))
      return text.slice(0,400);
  }
  return null;
}

export const EVIDENCE_RECIPE='RECETTE DE PREUVE : sépare explicitement FAITS (vérifiés par un outil de cette requête), HYPOTHÈSES (déduites, non vérifiées), REFUS (ce que tu ne feras pas et pourquoi) et SOURCES CONSULTÉES (outil, fichier ou URL réellement lus). Ne présente jamais une hypothèse comme un fait.';

export function buildResponseQualityInstruction(userText, { history=[] }={}) {
  const mode=inferResponseMode(userText);
  const subRequests=extractSubRequests(userText);
  const correction=latestUserCorrection([...(Array.isArray(history)?history:[]),{role:'user',content:cleanText(userText)}]);
  const presentationMode=inferPresentationMode(userText);
  const modeRule=mode==='compact_status'
    ? 'MODE COMPACT_STATUS : réponds par le statut/conclusion dans la première phrase, puis 1 à 3 phrases utiles. Ne récite pas tout l’historique ni tous les sous-systèmes.'
    : mode==='direct_answer'
      ? 'MODE DIRECT_ANSWER : réponds oui/non/pas encore ou donne directement le fait demandé dans la première phrase, puis justifie brièvement.'
      : mode==='explanatory'
        ? 'MODE EXPLICATIF : commence par l’idée centrale, puis explique causes, mécanisme et conséquence sans digression inutile.'
        : 'MODE STANDARD : réponse naturelle, directe et proportionnée à la demande.';
  const presentationRule=presentationMode==='compact'
    ? 'PRÉSENTATION COMPACTE : réponse courte en prose naturelle; n’ajoute pas de titre, tableau ou section décorative sans nécessité.'
    : presentationMode==='structured'
      ? 'PRÉSENTATION STRUCTURÉE : utilise le Markdown lisible quand il aide réellement : titres ## pour séparer les grandes sections, **gras** pour les repères importants, listes pour les éléments parallèles, listes numérotées pour une séquence, tableaux seulement pour une vraie comparaison, > pour une citation utile et blocs de code clôturés pour du code. Garde des paragraphes courts. N’émets jamais de HTML brut.'
      : 'PRÉSENTATION NATURELLE : privilégie des paragraphes courts; utilise une liste ou du gras seulement si cela améliore nettement la lecture. Ne force ni titre ni tableau. N’émets jamais de HTML brut.';
  return [
    '[MEL_RESPONSE_QUALITY]',
    `mode=${mode}`,
    `presentation=${presentationMode}`,
    modeRule,
    presentationRule,
    'La première phrase doit répondre à la demande actuelle, pas commenter la méthode de réponse.',
    'VERROU DE SUJET : reste sur le sujet et le niveau demandés dans le dernier message. Ne saute pas vers un ancien chantier, un autre module, une autre branche ou une autre interprétation simplement parce qu’ils existent dans l’historique.',
    'Si le message est elliptique (ex. « continue », « fais-le », « et maintenant ? »), résous d’abord son référent depuis les échanges récents de la même conversation; n’utilise une mémoire plus ancienne que si le référent récent ne suffit pas.',
    'Si plusieurs interprétations restent réellement possibles et qu’elles mèneraient à des actions différentes, demande une clarification courte au lieu de choisir arbitrairement un autre plan.',
    'N’utilise pas « en tant qu’IA », « je dois préciser » ou un préambule défensif quand une réponse factuelle directe est possible.',
    'Ne récite pas l’architecture interne, les garde-fous ou les limitations générales sauf si Adrien les demande ou si une limite change réellement la réponse.',
    'Quand une preuve runtime existe, cite le fait précis (statut, branche, SHA, job, erreur) plutôt qu’une formulation vague.',
    'Distingue : vérifié maintenant / connu par mémoire / non observable. Ne transforme jamais « non observé » en « impossible ».',
    'Si une action est déjà exécutée par un outil, parle au présent ou au passé factuel; ne dis pas « je vais le faire ».',
    'Si une action est seulement mise en file ou en cours, ne dis jamais « c’est fait », « terminé » ou « déployé ».',
    'Garde un ton naturel, calme et conversationnel; évite les répétitions et les formulations mécaniques.',
    ...(subRequests.length?['SOUS-DEMANDES À TRAITER TOUTES, dans l’ordre : '+subRequests.map((r,i)=>(i+1)+') '+r).join(' ')+'. N’en omets aucune; si une ne peut pas être faite, dis laquelle et pourquoi.']:[]),
    ...(correction?['DERNIÈRE CORRECTION D’ADRIEN (prioritaire sur toute réponse antérieure) : « '+correction+' ».']:[]),
    EVIDENCE_RECIPE,
    '[/MEL_RESPONSE_QUALITY]'
  ].join(' ');
}

function asksCodeAccess(userText) {
  const text=cleanText(userText);
  return /\b(?:acc[eè]s|acc[eè]der|voir|lire|inspecter)\b/i.test(text)
    && /\b(?:code|source|repo|repository|d[ée]p[ôo]t|github)\b/i.test(text);
}

function deniesCodeAccess(text) {
  return /\b(?:je\s+n['’]?ai\s+pas\s+acc[eè]s|je\s+ne\s+peux\s+pas\s+(?:acc[eè]der|voir|lire|inspecter)|je\s+ne\s+vois\s+pas\s+(?:mon|le)\s+(?:code|d[ée]p[ôo]t|repo))\b/i.test(text);
}

function claimsCompletion(text) {
  return /\b(?:c['’]est\s+fait|c['’]est\s+termin[ée]|termin[ée]|fini|d[ée]ploy[ée]\s+en\s+prod(?:uction)?|en\s+production)\b/i.test(text);
}

// A successful bus call, an inspected revision and visible file content are
// different observations. Never promote discovery health or deployment metadata.
export function codeObservation(row) {
  const id = row?.capability;
  if (!['code.read', 'code.search', 'code.integrity'].includes(id)) return null;
  const r = row.result || {};
  if (row.status !== 'SUCCEEDED' || r.ok === false || r.error) return { kind:'FAILED' };
  const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value) ? value : null;
  if (id === 'code.integrity') {
    if ((r.status != null && r.status !== 'PASS') || r.head_matches === false ||
        (r.failures != null && (!Array.isArray(r.failures) || r.failures.length))) {
      return { kind:'FAILED', code:'CODE_INTEGRITY_NOT_VERIFIED' };
    }
    return sha(r.head) && typeof r.branch === 'string' && r.branch.trim()
      ? { kind:'REVISION', head:r.head, branch:r.branch }
      : { kind:'UNCONFIRMED' };
  }
  const head = sha(r.source_ref);
  if (id === 'code.search') {
    if (!Array.isArray(r.matches)) return { kind:'UNCONFIRMED' };
    if (r.searched_files === 0 && (r.failed_files > 0 || r.tree_complete === false)) {
      return { kind:'FAILED', code:'CODE_SEARCH_NO_READABLE_SOURCE' };
    }
    if (!Number.isSafeInteger(r.searched_files) || r.searched_files < 1) return { kind:'NO_SOURCE' };
    return { kind:'SEARCH', head, count:r.searched_files, partial:r.search_complete !== true ||
      r.tree_complete === false || r.failed_files > 0 || r.skipped_large_files > 0 || r.limit_reached === true };
  }
  const path = typeof r.path === 'string' && r.path.trim();
  const lines = Number.isSafeInteger(r.start_line) && r.start_line > 0 &&
    Number.isSafeInteger(r.end_line) && r.end_line >= r.start_line;
  if (!path || (typeof r.content !== 'string' && !(lines && head))) return { kind:'UNCONFIRMED' };
  return { kind:'READ', path, head, partial:r.partial === true || r.content_truncated === true ||
    (lines && (r.start_line !== 1 || r.end_line < r.total_lines)) || typeof r.content !== 'string' };
}

// A failed retry supersedes earlier success for this reader only.
export function currentCodeObservations(rows) {
  const superseded = new Set();
  const results = [];
  if (!Array.isArray(rows)) return results;
  for (let i=rows.length-1; i>=0; i--) {
    const row = rows[i];
    if (superseded.has(row?.capability)) continue;
    const evidence = codeObservation(row);
    if (!evidence) continue;
    results.push({ row, evidence });
    if (!['READ','SEARCH'].includes(evidence.kind)) superseded.add(row.capability);
  }
  return results;
}

function codeAccessAnswer(codeAccess, toolResults) {
  const rows = currentCodeObservations(toolResults);
  const proof = rows.find(({evidence:e}) => e.kind === 'READ' || e.kind === 'SEARCH')?.evidence
    || rows.find(({evidence:e}) => e.kind === 'REVISION')?.evidence;
  if (!proof) {
    const declared = codeAccess?.available === true ? 'La capacité d’accès au code est déclarée disponible' : 'L’accès au code reste à vérifier';
    const reason = rows.some(({evidence:e}) => e.kind === 'FAILED')
      ? 'Le dernier contrôle d’au moins un outil a échoué.'
      : 'Le manifeste seul ne permet pas de diagnostiquer une panne.';
    return declared + ', mais aucune exécution réussie ne confirme une lecture du code pour cette requête. ' +
      reason + ' La prochaine étape consiste à vérifier un fichier précis à la révision déployée.';
  }
  const revision = proof.head ? ' (SHA ' + proof.head.slice(0,8) + ')' : '';
  if (proof.kind === 'REVISION') {
    return 'Oui, j’ai accès à mon dépôt/code MEL. J’ai vérifié la branche ' + proof.branch + revision +
      '. Ce contrôle de révision ne prouve pas la lecture du contenu d’un fichier.';
  }
  const scope = proof.kind === 'READ'
    ? (proof.partial ? 'Lecture partielle du fichier ' : 'Lecture du fichier ') + proof.path
    : 'Recherche ' + (proof.partial ? 'partielle ' : '') + 'dans ' + proof.count + (proof.count === 1 ? ' fichier' : ' fichiers');
  return 'Oui, j’ai accès au code MEL. ' + scope + revision + '. Ce résultat porte uniquement sur cette consultation.';
}

function latestFailure(toolResults=[]) {
  const rows=Array.isArray(toolResults)?toolResults:[];
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i];
    if(row?.status==='FAILED') return {capability:String(row.capability||'outil'),error:String(row.error||'CAPABILITY_FAILED')};
  }
  return null;
}

function successfulKnowledgeEvidence(toolResults=[]){
  const rows=Array.isArray(toolResults)?toolResults:[];
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i];
    if(row?.status!=='SUCCEEDED') continue;
    const id=String(row?.capability||'');
    if(!id.startsWith('knowledge.')) continue;
    return {capability:id,result:row.result||{}};
  }
  return null;
}

function deniesKnowledgeAction(text){
  return /\b(?:je\s+ne\s+peux\s+pas|je\s+n['’]?ai\s+pas\s+la\s+possibilit[ée]|je\s+n['’]?ai\s+pas\s+acc[eè]s)\b[^.!?]{0,140}(?:recherch\w*|internet|web|fichiers?|dossiers?|m[ée]mor\w*|sauvegard\w*|class\w*|retrouv\w*|v[ée]rifi\w*)/i.test(String(text||''));
}
function knowledgeEvidenceFallback(evidence){
  if(!evidence)return '';
  const id=evidence.capability,r=evidence.result||{};
  if(id==='knowledge.research'){
    const bits=['J’ai effectué la recherche'];
    if(r.verification?.status) bits.push('statut de vérification '+r.verification.status);
    if(Number.isFinite(Number(r.verification?.source_count))) bits.push(String(r.verification.source_count)+' source(s)');
    if(r.artifact?.filename) bits.push('fichier '+r.artifact.filename);
    if(r.artifact?.storage) bits.push('stockage '+r.artifact.storage);
    if(r.memory?.stored===true) bits.push('référence mémorisée');
    const summary=String(r.research?.summary||'').trim();
    return bits.join(' ; ')+'.'+(summary?' '+summary:'');
  }
  if(id==='knowledge.search'){
    const rows=Array.isArray(r.artifacts)?r.artifacts:[];
    const names=rows.slice(0,5).map(x=>x.filename||x.title||x.id).filter(Boolean);
    return 'J’ai recherché dans mes dossiers durables : '+Number(r.count||rows.length)+' résultat(s)'+(names.length?' — '+names.join(', '):'')+'.';
  }
  if(id==='knowledge.file.read'){
    const a=r.artifact||{};
    return 'J’ai relu le fichier '+String(a.filename||a.id||'demandé')+' ; intégrité SHA-256 '+(a.integrity_ok===true?'valide':'non confirmée')+'.';
  }
  if(id==='knowledge.file.create'){
    const a=r.artifact||{};
    return 'J’ai créé le fichier '+String(a.filename||a.id||'demandé')+(a.storage?' ('+a.storage+')':'')+'.';
  }
  return '';
}

function stripMetaPreamble(text) {
  return cleanText(text)
    .replace(/^En\s+tant\s+qu['’](?:IA|intelligence\s+artificielle)[^.!?]*[.!?]\s*/i,'')
    .replace(/^Je\s+dois\s+pr[ée]ciser\s+que\s+/i,'');
}

// An LLM can print a plausible capability invocation or JSON success object.
// Only CapabilityBus tool_results from the current request are execution receipts.
// This guard must run on the model output, not on quoted user input.
function hasExecutedD1Receipt(rows, capability) {
  return (Array.isArray(rows) ? rows : []).some(row => {
    if (row?.capability !== capability || row?.status !== 'SUCCEEDED') return false;
    const result = row.result || {};
    if (capability === 'd1.write') {
      return result.approved === true
        && Number(result.changes) > 0
        && ['insert', 'update', 'delete'].includes(String(result.operation || ''));
    }
    return capability === 'd1.read' && Array.isArray(result.rows);
  });
}

function guardClaimedD1Execution(text, toolResults) {
  const reply = cleanText(text);
  const mentionsWrite = /\bd1\.write\b/i.test(reply);
  const mentionsRead = /\bd1\.(?:read|get)\b/i.test(reply);
  const mentionsApprovalFlag = /\bmax_auto_approval\b/i.test(reply);
  if (!mentionsWrite && !mentionsRead && !mentionsApprovalFlag) return reply;

  const reportsExecution = /(?:action\s+ex[ée]cut[ée]e|r[ée]sultat\s+obtenu|j['’]ai\s+(?:interrog[ée]|ex[ée]cut[ée]|lanc[ée]|cr[ée][ée]?|ajout[ée]|modifi[ée]|enregistr[ée]|mis\s+[àa]\s+jour)|(?:configuration|cl[ée])\s+(?:a\s+[ée]t[ée]\s+)?(?:mise?\s+[àa]\s+jour|ajout[ée]e?|activ[ée]e?)\s+(?:avec\s+succ[èe]s)?|["']?success["']?\s*:\s*true)/i.test(reply);
  const unverifiedWrite = (mentionsWrite || mentionsApprovalFlag)
    && reportsExecution && !hasExecutedD1Receipt(toolResults, 'd1.write');
  // d1.get is not a registered capability. A d1.read receipt cannot verify a
  // differently named operation asserted by the model.
  const unverifiedRead = mentionsRead && reportsExecution
    && (!hasExecutedD1Receipt(toolResults, 'd1.read') || /\bd1\.get\b/i.test(reply));
  // A D1 config row alone cannot grant GitHub, Council, or release authority.
  const claimsApprovalAuthority = mentionsApprovalFlag
    && /(?:max\b[^.!?\n]{0,130}(?:approuv|fusionn|d[ée]ploi)|(?:approuv|fusionn|d[ée]ploi)[^.!?\n]{0,130}automatique|autorisation\s+permanente\s+activ[ée]e?)/i.test(reply);

  if (!unverifiedWrite && !unverifiedRead && !claimsApprovalAuthority) return reply;
  const executed = (Array.isArray(toolResults) ? toolResults : [])
    .filter(row => /^d1\.(?:write|read)$/.test(String(row?.capability || '')))
    .map(row => String(row.capability) + ': ' + String(row.status || 'UNKNOWN'))
    .slice(0, 4);
  return [
    "Je ne peux pas confirmer l'action D1 annoncée dans cette réponse : elle n'est pas étayée par un résultat d'outil authentifié de cette requête, ou son effet sur les autorisations MAX n'est pas vérifié.",
    executed.length ? 'Résultats D1 réellement observés : ' + executed.join(' ; ') + '.' : 'Aucun reçu d’exécution D1 correspondant n’est disponible.',
    "La clé max_auto_approval, même présente dans D1, ne constitue pas une autorisation technique de fusionner des PR ou de déployer. Les contrôles CI du SHA exact, la revue indépendante et les preuves de sécurité restent obligatoires, ainsi que l’autorisation du propriétaire avant toute fusion ou mise en production."
  ].join(' ');
}

export function finalizeEvidenceAlignedResponse({
  text,
  userText,
  codeAccess,
  toolResults=[],
  developmentQueued=null,
  requireD1ExecutionReceipts=false,
}={}) {
  let out=stripMetaPreamble(text);
  // Keep multi-part audits intact. Ground simple questions in the receipts
  // even when a model confidently misinterprets a discovery-time DEGRADED.
  if (asksCodeAccess(userText) && codeAccess) {
    const general = /^(?:est[- ]ce que\s+)?(?:(?:tu as|as[- ]tu)\s+acc[eè]s\s+(?:[aà]|au)|(?:tu peux|peux[- ]tu)\s+(?:lire|voir|inspecter))\s+(?:(?:ton|le|mon|du)\s+)?(?:code(?: source)?|d[ée]p[ôo]t|repo)(?:\s+mel)?\s*[?!.]*$/i.test(cleanText(userText));
    if (general || (codeAccess.available === true && deniesCodeAccess(out))) {
      out = codeAccessAnswer(codeAccess, toolResults);
    }
  }

  if(developmentQueued && claimsCompletion(out)){
    const job=String(developmentQueued.job_id||'').trim();
    const status=String(developmentQueued.status||'QUEUED').trim();
    out=`Le développement est enregistré${job?` sous le job ${job}`:''} (statut ${status}). Il n’est pas encore prouvé terminé ni déployé : je le considérerai terminé seulement après une preuve de completion/CI correspondant au niveau annoncé.`;
  }

  // A model-generated claim is not a GitHub/Cloudflare receipt. Chat may
  // describe a completed PR or deployment only when this turn has verifiable
  // evidence; a queued evolution job and generic tool success do not qualify.
  const claimsRepoDelivery = /(?:\bPR\s*#?\d+\b[^\n.]{0,100}(?:fusionn[ée]e?|d[ée]ploy[ée]e?|cr[ée][ée]e?)|\b(?:PR|pull request)(?![\p{L}\p{M}\p{N}_])[^\n.]{0,100}(?:fusionn[ée]e?|d[ée]ploy[ée]e?)|\bd[ée]ploiement\b[^\n.]{0,80}(?:r[ée]ussi|effectu[ée]|termin[ée]))/iu.test(out);
  const hasReleaseReceipt = (Array.isArray(toolResults) ? toolResults : []).some(row => {
    if (row?.status !== 'SUCCEEDED') return false;
    const r = row.result || {};
    if (/github|pull.request|cloudflare|deployment/i.test(String(row.capability || '')))
      return Boolean(r.html_url || r.url || r.merge_commit_sha || r.deployment_id || r.deploy_id);
    return false;
  });
  if (claimsRepoDelivery && !hasReleaseReceipt) {
    out = 'Je ne dispose pas, dans les résultats vérifiés de cette requête, d’un reçu GitHub ou Cloudflare attestant la création, la fusion ou le déploiement annoncé. Je ne peux donc pas présenter cette opération comme réussie. Consulte les journaux persistants et les outils autorisés pour obtenir une preuve réelle.';
  }

  const beforeD1Guard = out;
  if (requireD1ExecutionReceipts === true) out = guardClaimedD1Execution(out, toolResults);
  const d1EvidenceCorrectionApplied = out !== beforeD1Guard;

  const knowledgeEvidence=successfulKnowledgeEvidence(toolResults);
  if(knowledgeEvidence && deniesKnowledgeAction(out)){
    const replacement=knowledgeEvidenceFallback(knowledgeEvidence);
    if(replacement) out=replacement;
  }

  const failure=latestFailure(toolResults);
  if(failure && !d1EvidenceCorrectionApplied && /\b(?:je\s+n['’]?ai\s+pas\s+acc[eè]s|je\s+ne\s+peux\s+pas)\b/i.test(out)){
    out=`L’opération ${failure.capability} a échoué cette fois (${failure.error}). Cet échec ponctuel ne prouve pas une incapacité générale ; les autres capacités restent décrites par leur état runtime courant.`;
  }

  return cleanText(out);
}
