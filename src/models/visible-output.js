// Workers AI Responses output. Never concatenate reasoning or tool payloads.
export function responsesText(result) {
  if (typeof result?.output_text === 'string' && result.output_text.trim()) return harmonyFinal(result.output_text);
  if (!Array.isArray(result?.output)) return null;
  const text = result.output
    .filter(item => item?.type === 'message' && (!item.role || item.role === 'assistant'))
    .flatMap(item => Array.isArray(item.content) ? item.content : [])
    .filter(part => part?.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text).join('');
  return harmonyFinal(text) || null;
}

// gpt-oss can leak its raw harmony channels ("<|channel|>analysis ...") into
// the answer; the Mentor then rejected it as MENTOR_JSON_REQUIRED (25/10).
// Keep only the final channel; an answer with no final channel is empty.
export function harmonyFinal(text) {
  if (!text.includes('<|channel|>')) return text;
  // Protocol examples inside a complete JSON answer are data, not channels.
  const jsonAnswer = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  try { JSON.parse(jsonAnswer); return text; } catch { /* inspect transport framing */ }
  // A final JSON answer may itself quote channel/termination markers. Try
  // complete JSON bodies before the legacy plain-text extraction below.
  const finals = [...text.matchAll(/<\|channel\|>final/g)];
  for (const match of finals.reverse()) {
    const start = text.indexOf('<|message|>', match.index);
    const body = (start < 0 ? text.slice(match.index + match[0].length)
      : text.slice(start + '<|message|>'.length))
      .replace(/(?:<\|(end|return|call)\|>\s*)+$/, '').trim();
    try { JSON.parse(body); return body; } catch { /* another marker may be quoted */ }
  }
  const marker = text.lastIndexOf('<|channel|>final');
  if (marker < 0) return '';
  const start = text.indexOf('<|message|>', marker);
  const body = start < 0 ? text.slice(marker + '<|channel|>final'.length) : text.slice(start + '<|message|>'.length);
  return body.replace(/<\|(end|return|call)\|>[\s\S]*$/, '').trim();
}
