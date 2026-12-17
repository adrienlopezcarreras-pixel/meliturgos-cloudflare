import { requiresLocalInference } from '../augmentio/inference-policy.js';
import { createGen2Runtime } from '../core/orchestrator/gen2-runtime.js';
import { runChatComparison, comparisonFailure } from './chat-deadline.js';
import { comparisonContext } from '../augmentio/request-signal.js';
import { buildTeacherEscalation } from '../augmentio/teacher-escalation.js';

function labPage() {
  return String.raw`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MEL Lab</title><style>
  *,*::before,*::after{box-sizing:border-box}main,.row>*,section{min-width:0;overflow-wrap:anywhere}button,input,textarea{max-width:100%}button{min-height:44px;cursor:pointer}button:disabled{opacity:.7;cursor:progress}body{font-family:system-ui,sans-serif;background:#111827;color:#f9fafb;margin:0;padding:24px}main{max-width:860px;margin:auto}textarea{width:100%;min-height:140px;padding:14px;border-radius:12px;border:1px solid #374151;background:#1f2937;color:#fff;font:inherit;box-sizing:border-box}button,select,label{font:inherit}button{padding:12px 18px;border:0;border-radius:10px;cursor:pointer}section{background:#1f2937;padding:16px;border-radius:14px;margin-top:16px}.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.best{white-space:pre-wrap;line-height:1.5}.alt{white-space:pre-wrap;padding:10px;border-top:1px solid #374151}.muted{color:#9ca3af}input[type=number]{width:70px;padding:8px;border-radius:8px;border:1px solid #4b5563;background:#111827;color:#fff}</style></head><body><main>
  <h1>MEL Lab · .augmentio</h1><p class="muted">Compare les réponses des modèles disponibles. Ctrl ou ⌘ + Entrée pour envoyer.</p>
  <textarea aria-label="Question" maxlength="12000" id="q" placeholder="Demande quelque chose à MEL…"></textarea><div class="row"><label>Cerveaux <input id="n" type="number" min="1" max="12" value="4"></label><label><input id="teacher" type="checkbox" checked> préparer la revue Teacher</label><button id="go">Demander</button></div>
  <p role="status" aria-live="polite" id="status" class="muted"></p><section><h2>Meilleure réponse</h2><div id="best" class="best muted">Aucune réponse pour le moment.</div></section><section><h2>Autres réponses</h2><div id="alts" class="muted">—</div></section>
<script>
const q=document.getElementById('q'),go=document.getElementById('go'),status=document.getElementById('status'),best=document.getElementById('best'),alts=document.getElementById('alts');
async function run() {
  if (go.disabled) return;
  const input = q.value.trim();
  if (!input) { status.textContent = 'Saisis une question.'; q.focus(); return; }
  go.disabled = true;
  status.textContent = 'MEL consulte les ressources disponibles…';
  best.textContent = '';
  alts.textContent = '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(location.pathname, {
      method:'POST', headers:{ 'content-type':'application/json' }, signal:controller.signal,
      body:JSON.stringify({ input, maxCandidates:Number(document.getElementById('n').value || 4),
        teacherReview:document.getElementById('teacher').checked }),
    });
    const data = await response.json();
    if (!response.ok || !data.best?.text) {
      status.textContent = data.code === 'LOCAL_ONLY_CLOUD_INFERENCE_DENIED'
        ? 'Comparaison distante désactivée en mode local. Utilise le chat MEL sur ton PC.'
        : 'Aucune réponse disponible. Ta question est conservée. Réessaie dans un instant.';
      return;
    }
    best.textContent = data.best.text;
    const others = (data.candidates || []).slice(1);
    for (const candidate of others) {
      const row = document.createElement('div');
      row.className = 'alt';
      row.textContent = (candidate.model || candidate.provider || 'IA') + '\n' + (candidate.text || '');
      alts.appendChild(row);
    }
    if (!others.length) alts.textContent = 'Aucune alternative.';
    status.textContent = (data.candidates?.length || 0) + ' réponse(s), ' + (data.failures || 0) + ' échec(s)'
      + (data.cacheHit ? ' · cache' : '') + (data.teacherRequest ? ' · dossier Teacher prêt' : '');
  } catch {
    status.textContent = controller.signal.aborted
      ? 'Délai dépassé. Ta question est conservée. Tu peux réessayer.'
      : 'Connexion interrompue. Vérifie ta session et réessaie.';
  } finally {
    clearTimeout(timer);
    go.disabled = false;
  }
}
go.addEventListener('click', run);
q.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(); }
});
</script></main></body></html>`;
}

function busContext(env) {
  return {
    owner: env.MELITURGOS_USER || 'owner',
    permissions: env.CAPABILITY_PERMISSIONS || [],
    requestId: crypto.randomUUID(),
  };
}

export default async function handleAugmentio(request, env) {
  if (request.method === 'GET') {
    return new Response(labPage(), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if (request.method !== 'POST') {
    return Response.json({ error: 'METHOD_NOT_ALLOWED', code: 'METHOD_NOT_ALLOWED' }, { status: 405 });
  }

  const body = await request.json().catch(() => ({}));
  const rawInput = body?.input ?? body?.prompt ?? body?.messages;
  if (!rawInput) {
    return Response.json({ error: 'input required', code: 'MISSING_INPUT' }, { status: 400 });
  }

  if (requiresLocalInference(env, body.context) || requiresLocalInference(env, body)) {
    return Response.json({ ok:false, code:'LOCAL_ONLY_CLOUD_INFERENCE_DENIED',
      error:'Comparaison distante désactivée en mode local.' }, { status:409 });
  }

  const input = typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);
  const capability = String(body.capability || 'GENERAL').toUpperCase();
  const maxCandidates = Math.min(12, Math.max(1, Number(body.maxCandidates || 4)));
  const runtime = createGen2Runtime({ env });
  let result;
  try {
    result = await runChatComparison(signal => runtime.bus.execute('augmentio.fanout', {
      capability, input, context: comparisonContext(body.context || {},signal), maxCandidates,
    }, { ...busContext(env), signal }), {
      signal:request.signal,
      // Leave time for the Lab to render an error before its 45 s deadline.
      deadlineAt:Date.now()+42000,
    });
  } catch (error) {
    const stopped = comparisonFailure(error);
    if (stopped) return stopped;
    throw error;
  }

  const response = {
    ok: true,
    mode: 'augmentio',
    capability,
    best: result.best,
    candidates: result.candidates,
    failures: result.failures,
    providersAttempted: result.providersAttempted,
    cacheHit: result.cacheHit,
  };

  if (body.teacherReview === true) {
    response.teacherRequest = buildTeacherEscalation({ input, capability, result });
  }

  return Response.json(response);
}
