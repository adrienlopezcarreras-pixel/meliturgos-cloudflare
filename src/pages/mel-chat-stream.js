import { melReplyOutcome } from '../chat/reply-outcome.js';

// Côté navigateur : lecture en flux des réponses de MEL (voir src/api/chat-stream.js).
//
// La réponse apparaît pendant que MEL l'écrit. Le délai n'est plus une durée
// totale (une longue réponse pouvait dépasser 120 s) mais une durée
// d'inactivité : tant que du texte arrive, la lecture continue.
// Si le serveur répond en JSON classique (outil, vocal, travail durable…),
// le comportement est identique à avant.

export function melParseNdjsonLines(buffer) {
  const lines = String(buffer).split('\n');
  const rest = lines.pop();
  const events = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch {}
  }
  return { events, rest };
}

// Only an explicit, structured execution receipt may survive a failed HTTP
// status. Ordinary API/network errors still use the existing error path.
export function melIsFailedCapabilityReceipt(data, status) {
  return status === 502 && data?.ok === false
    && data.response_mode === 'capability-receipt'
    && data.model === 'deterministic-capability-receipt'
    && data.provider === 'mel'
    && typeof data.text === 'string' && data.text.trim().length > 0
    && Array.isArray(data.tool_results) && data.tool_results.length > 0
    && data.tool_results.every(row => row?.status === 'FAILED'
      && typeof row.capability === 'string' && row.capability.trim().length > 0);
}

export function melReceiptNotice(data) {
  if (data?.response_mode === 'autonomy-status' && data.model === 'deterministic-autonomy-runtime' && data.provider === 'mel') {
    const row = Array.isArray(data.tool_results) && data.tool_results.length === 1 ? data.tool_results[0] : null;
    return data.ok === true && data.operation_ok === true && !data.stream_error
      && row?.capability === 'autonomy.status' && row.status === 'SUCCEEDED'
      ? 'État de MAX lu par CORE.' : 'Lecture de MAX non confirmée.';
  }
  if (data?.response_mode !== 'capability-receipt') return '';
  const rows = Array.isArray(data.tool_results) ? data.tool_results : [];
  if (data.ok === true && rows.length && rows.every(row => row?.status === 'SUCCEEDED')) return 'Action exécutée.';
  if (rows.some(row => row?.status === 'QUEUED') && rows.every(row => ['QUEUED', 'SUCCEEDED'].includes(row?.status))) {
    return 'Action en attente. Consulter le reçu.';
  }
  return 'Action non confirmée. Consulter le reçu.';
}

// Le délai initial couvre le contexte et le premier texte. Seul un fragment
// utile ou une étape PC confirmée réarme ensuite le délai d’inactivité.
async function melChatFetch(payload, { firstByteMs = 120000, idleMs = 105000, signal = null, onProgress = null, inlineProgress = false, view = null } = {}) {
  function serverCode(value) {
    return typeof value==='string' && /^[A-Z][A-Z0-9_]{0,89}$/.test(value) ? value : 'STREAM_FAILED';
  }
  function chatErrorText(code) {
    // Older Workers can still return this during a rolling release. Never
    // resubmit an ambiguous action or imply the user must switch to cloud.
    if (code === 'LOCAL_ONLY_ACTION_UNAVAILABLE')
      return 'La version du serveur qui a traité ce message n’a pas confirmé le résultat. Consulte Activité pour vérifier la mission avant tout nouvel envoi.';
    const messages = {
      CLIENT_MESSAGE_ID_CONFLICT:'Ce numéro de message est déjà utilisé. L’échange précédent est conservé. Reformule la question avant de la renvoyer.',
      COMPANION_OFFLINE_OR_NOT_AUTHORIZED:'Le PC est hors ligne ou non autorisé. Vérifie la connexion et les autorisations de Companion.',
      LOCAL_COMPUTE_DISABLED:'Le calcul sur PC est désactivé dans Companion.',
      POWERSHELL_LOCAL_OPT_IN_REQUIRED:'Companion ne dispose pas de l’autorisation requise pour lancer le modèle.',
      LOCAL_MODEL_EMPTY:'Le modèle du PC a terminé sans renvoyer de texte.',
      LOCAL_MODEL_FAILED:'Le modèle du PC a échoué. Vérifie le moteur local dans Companion.',
      LOCAL_ONLY_TOOL_UNAVAILABLE:'Cet outil ne peut pas répondre avec le seul modèle du PC.',
      LOCAL_ONLY_ADAPTER_UNAVAILABLE:'Cet adaptateur LoRA exige un accès distant. Désactive UNCENSORED pour continuer avec le modèle local.',
      LOCAL_ONLY_PARALLEL_UNAVAILABLE:'Le mode local ne prend pas en charge la comparaison de modèles.',
      STREAM_INTERRUPTED:'La connexion a été interrompue avant la réponse.',
      STREAM_EMPTY_RESPONSE:'Le modèle a terminé sans fournir de texte.',
      LOCAL_MODEL_TIMEOUT:'Le modèle du PC n’a pas terminé dans le délai prévu.',
      LOCAL_QUEUE_TIMEOUT:'Le Companion n’a pas pris la demande à temps.',
      LOCAL_PROMPT_TOO_LARGE:'La demande complète dépasse la capacité de lecture du modèle local.',
      LOCAL_WINDOW_TOO_SHORT:'Le temps restant ne permet plus de lancer le modèle local.',
      STREAM_IDLE_TIMEOUT:'Réponse interrompue avant sa validation. Aucun résultat complet n’a été reçu.',
      STREAM_START_TIMEOUT:'Aucun modèle n’a répondu à temps.',
      CHAT_DEADLINE_EXCEEDED:'Le délai de réponse de MEL est dépassé.',
      WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED:'Le quota cloud du jour est épuisé. Le mode « IA sur PC uniquement » reste disponible si ton PC est connecté et autorisé.',
      MODEL_UNAVAILABLE:'Le modèle est indisponible. Vérifie le moteur sélectionné.',
      STREAM_FAILED:'La réponse n’a pas abouti. Vérifie la connexion au moteur.',
      SCHEDULER_ABORTED:'La comparaison a été annulée.',
      LOCAL_MODEL_ADMISSION_CHANGED:'Le PC ou ses autorisations ont changé avant l’envoi.',
      LOCAL_MODEL_ADMISSION_UNAVAILABLE:'MEL ne peut pas vérifier l’accès au modèle local.',
      LOCAL_CODE_MODEL_MISMATCH:'Le PC n’a pas confirmé le modèle de code demandé. Réponse écartée, sans changement de modèle.',
      LOCAL_CODE_TURN_IDENTITY_INVALID:'Les identifiants de la discussion et du message ne permettent pas une reprise sûre. Aucune commande envoyée.',
      LOCAL_CODE_TURN_ALREADY_ADMITTED:'Cette demande a déjà été reçue. Aucune commande renvoyée. Vérifie l’historique et l’activité du PC. Pour une nouvelle demande, choisis « Nouvelle conversation » puis envoie-la toi-même.',
      CHAT_REPLAY_LOOKUP_FAILED:'MEL ne peut pas vérifier l’historique de ce tour. Aucun nouvel envoi n’est autorisé.',
      LOCAL_CODE_ROLE_REQUIRED:'Le contexte du mode Code est incomplet. Sélectionne à nouveau Code.',
      LOCAL_MODEL_INVALID_RECEIPT:'Le PC n’a pas transmis de réponse vérifiable.',
      LOCAL_MODEL_PROCESS_FAILED:'Le moteur du PC a signalé un échec.',
      LOCAL_MODEL_OUTPUT_TRUNCATED:'La réponse du PC est incomplète. Essaie une demande plus courte.',
      MEMORY_WRITE_UNCONFIRMED:'MEL n’a pas pu confirmer l’enregistrement en mémoire. Tu peux réessayer avec la même demande.',
      MEMORY_CONTENT_REFUSED:'MEL a refusé la mise en mémoire. Retire les données sensibles avant de réessayer.',
      LOCAL_DB_UNAVAILABLE:'La base de coordination du moteur local est indisponible.',
      LOCAL_MODEL_INCOMPLETE:'Le modèle local a interrompu sa réponse.',
      AI_BINDING_MISSING:'Aucun moteur disponible. Vérifie le PC et les réglages du chat.',
    };
    if (/^(?:[A-Z0-9]+_)*(?:429|RATE_LIMITED|TOO_MANY_REQUESTS)$/.test(String(code)) && serverCode(code)===code)
      return 'Le moteur est occupé. Attends un instant avant de réessayer. ('+code+')';
    return Object.hasOwn(messages, code) ? messages[code] + ' (' + code + ')' : '';
  }
  // The Professor sends the requested mode inside intent_context.
  const modeOf = data => data?.mode ?? payload?.mode ?? payload?.intent_context?.requested_mode
    ?? (payload?.intent_context?.surface === 'mel-normal' ? 'normal' : null);
  const startedAt = Date.now();
  const controller = new AbortController();
  const abortFromOwner = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortFromOwner, { once: true });
  let timer = setTimeout(() => controller.abort(), firstByteMs);
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), idleMs); };
  let response;
  try {
    response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson, application/json' },
      body: JSON.stringify({ ...payload, stream: true }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromOwner);
    throw error?.name === 'AbortError' ? Error(signal?.aborted ? 'Réponse interrompue par le propriétaire' : 'Réponse serveur trop lente') : error;
  }
  const type = response.headers.get('content-type') || '';
  if (!type.includes('application/x-ndjson') || !response.body) {
    try {
      const raw = await response.text();
      let data;
      try { data = raw ? JSON.parse(raw) : {}; } catch {
        if (response.status===429) throw Error(chatErrorText('HTTP_429'));
        throw Error('Réponse serveur invalide');
      }
      if (!response.ok && !melIsFailedCapabilityReceipt(data, response.status)) throw Error(chatErrorText(data?.code || data?.error) || (response.status===429 && chatErrorText('HTTP_429')) || (typeof apiErrorMessage === 'function' ? apiErrorMessage(data, response.status) : 'HTTP ' + response.status));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Réponse serveur invalide');
      data.elapsed_ms = Date.now() - startedAt;
      data.streamed = false;
      data.mode = modeOf(data);
      data.outcome = melReplyOutcome(data);
      data.ok = data.outcome === 'RESULT';
      return data;
    } catch (error) {
      throw error?.name === 'AbortError' ? Error(signal?.aborted ? 'Réponse interrompue par le propriétaire' : 'Réponse serveur trop lente') : error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromOwner);
    }
  }

  const status = view?.status || document.getElementById('chatStatus');
  const log = view?.log || document.getElementById('chatlog');
  // Normal keeps the author label. Professor owns its whole bubble.
  if (!view) addMsg('mel', '');
  const bubble = view ? view.createBubble() : log?.lastElementChild;
  const host = view ? bubble.lastElementChild : bubble;
  if (bubble) bubble.classList.add('streaming');
  // Live agent steps and proof image live in their own boxes; text goes in textBox.
  let stepsBox = null;
  const textBox = document.createElement('div');
  if (host) { host.replaceChildren(textBox); }
  const ensureSteps = () => {
    if (!stepsBox && bubble) { stepsBox = document.createElement('div'); stepsBox.className = 'mel-agent-steps'; host.insertBefore(stepsBox, textBox); }
    return stepsBox;
  };
  // Live panel: what MEL is doing right now (steps and tools), like an agent's progress view.
  const progress = new Map();
  let firstTextSeen = false;
  let liveBox = null;
  const renderLive = () => {
    // [GPT] Code-mode window owns live progress; keep the chat bubble light.
    if (typeof onProgress === 'function' && !inlineProgress) return;
    if (!bubble) return;
    if (!liveBox) { liveBox = document.createElement('div'); liveBox.className = 'mel-live'; bubble.insertBefore(liveBox, bubble.firstChild); }
    liveBox.textContent = '';
    for (const step of progress.values()) {
      const line = document.createElement('div');
      line.className = 'mel-live-' + step.status;
      const icon = step.status === 'done' ? '✓' : step.status === 'failed' ? '✗' : '⏳';
      line.textContent = icon + ' ' + step.label + (step.detail ? ' — ' + step.detail : '') + (step.ms ? ' · ' + (step.ms / 1000).toFixed(1).replace('.', ',') + ' s' : '');
      liveBox.appendChild(line);
    }
  };
  let text = '';
  let meta = {};
  let failure = null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminal = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      // Network traffic and heartbeat events are not answer progress.
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (done && buffer.trim()) buffer += '\n';
      const parsed = melParseNdjsonLines(buffer);
      buffer = parsed.rest;
      for (const event of parsed.events) {
        if (!event || typeof event !== 'object') continue;
        if (event.type === 'progress') {
          progress.set(String(event.id || progress.size), { label: String(event.label || ''), status: String(event.status || 'running'), detail: String(event.detail || ''), ms: Number(event.ms) || 0, kind: String(event.kind || 'step'), tool: event.tool ? String(event.tool) : '' });
          renderLive();
          // [GPT] Forward only server-authored progress, never fabricate a tool action.
          try { if(typeof onProgress==='function')onProgress({id:String(event.id||''),label:String(event.label||''),status:String(event.status||'running'),source:'server'}); } catch {}
          if (status && event.status === 'running') status.textContent = String(event.label || 'MEL travaille…') + '…';
          if (log) log.scrollTop = log.scrollHeight;
        }
        else if (event.type === 'start') { if (status) status.textContent = 'MEL écrit…'; try{if(typeof onProgress==='function')onProgress({id:'response-start',label:'Réponse démarrée par MEL',status:'running',source:'server'})}catch{} }
        else if (event.type === 'step') {
          try{if(typeof onProgress==='function')onProgress({id:'pc-step-'+String(event.n||''),label:'PC : '+String(event.text||'étape confirmée').slice(0,115),status:'done',source:'server'})}catch{}
          if (event.text) bump();
          const box = ensureSteps();
          if (box) { const line = document.createElement('div'); line.textContent = String(event.text || ''); box.appendChild(line); }
          if (status) status.textContent = 'MEL agit sur ton PC… étape ' + String(event.n || '');
          if (log) log.scrollTop = log.scrollHeight;
        } else if (event.type === 'proof') {
          const url = new URL(String(event.url || ''), location.origin);
          if (bubble && url.origin === location.origin && url.pathname === '/api/computer/v1/screenshot') {
            try{if(typeof onProgress==='function')onProgress({id:'pc-proof-'+Date.now(),label:'Capture PC reçue',status:'done',source:'server'})}catch{}
            const img = document.createElement('img');
            img.alt = 'Capture de ton écran après l’action de MEL';
            img.src = url.href;
            img.style.maxWidth = '100%'; img.style.height = 'auto'; img.style.borderRadius = '10px'; img.style.marginTop = '.5rem';
            bubble.appendChild(img);
          }
        } else if (event.type === 'delta') {
          if (typeof event.text !== 'string') continue;
          if (event.text.trim()) {
            bump();
            if (!firstTextSeen && typeof onProgress === 'function') {
              firstTextSeen = true;
              try { onProgress({id:'response-start',label:'Réponse en cours de rédaction',status:'running',source:'server'}); } catch {}
            }
          }
          text += event.text;
          textBox.textContent = text;
          if (log) log.scrollTop = log.scrollHeight;
        } else if (event.type === 'done') {
          meta = event;
          if (!text.trim() && typeof meta.result?.text === 'string') {
            text = meta.result.text;
            textBox.textContent = text;
          }
          if (!text.trim() && !meta.proof_url && !meta.steps && !meta.result?.media?.length)
            failure = { code:'STREAM_EMPTY_RESPONSE' };
          terminal = true;
          break;
        }
        else if (event.type === 'error'){ terminal = true; failure = {code:serverCode(event.code)}; try{if(typeof onProgress==='function')onProgress({id:'server-error',label:chatErrorText(failure.code) || failure.code,status:'failed',source:'server'})}catch{} break; }
      }
      if (terminal) break;
      if (done) { failure = { code:'STREAM_INTERRUPTED' }; break; }
    }
  } catch (error) {
    failure = { code: error?.name === 'AbortError' ? (signal?.aborted ? 'Interrompu par le propriétaire' : (text.trim() ? 'Délai dépassé pendant la réponse' : 'Réponse interrompue (aucun texte reçu)')) : 'STREAM_INTERRUPTED' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromOwner);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
    if (bubble) bubble.classList.remove('streaming');
  }
  if (liveBox) liveBox.remove();
  if ((text || meta.result?.media?.length) && typeof melRenderRichText === 'function') { textBox.textContent = ''; melRenderRichText(textBox, text, meta.result || {}); }
  if (failure && !text.trim()) {
    if (bubble) bubble.remove();
    const code = String(failure.code || 'STREAM_FAILED');
    throw Error(chatErrorText(code) || (serverCode(code)===code ? 'Réponse indisponible. ('+code+')' : code));
  }
  const result = meta.result && typeof meta.result === 'object' ? meta.result : {};
  const truncated = meta.truncated === true || result.response_truncated === true;
  const outcome = failure || truncated ? 'PARTIAL_ERROR' : melReplyOutcome(result);
  if (bubble && outcome === 'PARTIAL_ERROR') {
    const note = document.createElement('div');
    note.className = 'muted';
    note.setAttribute('role','alert');
    note.textContent = failure
      ? 'Réponse interrompue. ' + (chatErrorText(failure.code) || failure.code) + (meta.archived ? '' : ' · partie reçue affichée')
      : 'Réponse incomplète. Vérifie la partie reçue avant de continuer.';
    bubble.appendChild(note);
  }
  if (bubble) {
    bubble.dataset.outcome = outcome;
    if (['normal','code','conversation'].includes(modeOf(result))) bubble.dataset.mode = modeOf(result);
  }
  return { ...result, outcome, mode: modeOf(result), references: Array.isArray(result.references) ? result.references : [],
    ok: outcome === 'RESULT', text, model: meta.model || result.model || null, streamed: true,
    progress: [...progress.values()], agent_steps: meta.steps || 0, proof_url: meta.proof_url || null,
    archive_saved: meta.archived === true, response_truncated: truncated, elapsed_ms: Date.now() - startedAt,
    stream_error: failure ? String(failure.code || 'STREAM_FAILED') : result.stream_error || null };
}

export const MEL_CHAT_STREAM_SOURCE = [melReplyOutcome, melParseNdjsonLines, melIsFailedCapabilityReceipt, melReceiptNotice, melChatFetch].map(fn => fn.toString()).join('\n') + '\n';
