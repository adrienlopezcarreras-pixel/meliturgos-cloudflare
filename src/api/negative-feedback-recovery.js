// Pure turn analysis shared by native chat and the offline consultation checks.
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
