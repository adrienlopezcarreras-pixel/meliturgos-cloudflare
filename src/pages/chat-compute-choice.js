// A tab preference for text inference only. The server independently checks
// the owner grant, PC availability and which operations support local mode.
export const CHAT_COMPUTE_CHOICE = `<span style="display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px 10px">
<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;min-height:28px">
<input type="checkbox" id="melLocalChat" autocomplete="off" disabled aria-describedby="melLocalChatHint" style="width:16px;height:16px;margin:0;flex:none">IA sur PC uniquement</label>
<small id="melLocalChatHint" hidden>Texte de cet onglet · Companion requis. Le site et l’historique restent en ligne.</small></span>`;

function initMelChatCompute() {
  const box = document.getElementById('melLocalChat');
  if (!box) return;
  const key = 'mel.tab.localChat';
  const adapter = document.getElementById('chatLoraMode') || document.getElementById('uncensored');
  const hint = document.getElementById('melLocalChatHint');
  function reflect() {
    hint.hidden = !box.checked;
    if (adapter) {
      if (box.checked && adapter.getAttribute('aria-pressed') === 'true') adapter.click();
      adapter.disabled = box.checked;
    }
  }
  try { box.checked = sessionStorage.getItem(key) === '1'; } catch {}
  reflect();
  box.addEventListener('change', () => {
    reflect();
    try { sessionStorage.setItem(key, box.checked ? '1' : '0'); } catch {}
    // A scheduled continuation must never move a task to another provider.
    if (document.getElementById('melCodeAutoContinue')?.checked && typeof melCodeCancelAuto === 'function')
      melCodeCancelAuto('Continuation arrêtée après le changement de moteur.');
  });
  box.disabled = false;
}

export const CHAT_COMPUTE_SOURCE = '(' + initMelChatCompute.toString() + ')();';
