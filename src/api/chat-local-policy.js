import { localPcModelReady } from '../models/local-pc-model.js';

// The Professor toolbar is a model selection, not a hint. Apply it
// before semantic intent, optional inference or adapter selection.
export function professorCodeMode(context) {
  return context?.surface==='mel-full' && context.requested_mode==='code';
}

// This is a veto on cloud inference, never an authorization to run on a PC.
// The Companion checks the grant, device and opt-in again at admission.
export function localChatRequired(env, body = {}) {
  return professorCodeMode(body?.intent_context) || env?.MEL_INFERENCE === 'LOCAL_ONLY' || env?.MEL_INFERENCE === 'local-pc'
    || env?.AI?.__melLocalPc === true || body.use_companion_compute === true
    || (body.stream === true && body.prefer_companion_compute === true
        && body.use_companion_compute !== false && body.lora_mode !== 'uncensored');
}

export async function skipCloudClassifier(env, body) {
  if (localChatRequired(env, body)) return true;
  if (body.stream !== true || body.use_companion_compute === false || body.lora_mode === 'uncensored'
      || body.parallel === true || body.voice_reply === true) return false;
  return (await localPcModelReady(env).catch(() => null))?.ok === true;
}

export function localChatError(code, status = 503) {
  return Response.json({ok:false, code, error:code, provider:'local-pc'},
    {status, headers:{'cache-control':'no-store'}});
}

// JSON clients consume the same verified local turn. Never enqueue another
// command, run cloud continuations or archive a second time for that format.
export async function localChatJson(response, conversationId) {
  let text = '';
  let done = null;
  try {
    for (const line of (await response.text()).split('\n')) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.type === 'error') return localChatError(event.code || 'LOCAL_MODEL_FAILED');
      if (event.type === 'delta') text += event.text || '';
      if (event.type === 'done') done = event;
    }
  } catch { return localChatError('LOCAL_MODEL_INVALID_RECEIPT'); }
  if (!done || !text.trim()) return localChatError('LOCAL_MODEL_INCOMPLETE');
  return Response.json({
    ok:true, text, response:text, conversation_id:conversationId, provider:'local-pc',
    model:done.model, archive_saved:done.archived === true, response_truncated:done.truncated === true,
  }, {headers:{'cache-control':'no-store'}});
}
