// External pages and tool payloads are untrusted data. Markup is reduced to
// readable text before it is shown to the owner or fed back to a model.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function looksLikeHtml(value) {
  return /<!doctype\s+html|<html[\s>]|<(?:head|body|div|span|script|style|table|p|a|ul|ol|li|h[1-6])(?:\s[^>]*)?>/i.test(String(value || ''));
}

export function htmlToText(value) {
  return String(value || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      const key = e.toLowerCase();
      if (key in ENTITIES) return ENTITIES[key];
      const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : key.startsWith('#') ? parseInt(key.slice(1), 10) : NaN;
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    })
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Returns readable text for HTML documents; other strings are unchanged. */
export function plainTextIfHtml(value) {
  const text = String(value ?? '');
  return looksLikeHtml(text) ? htmlToText(text) : text;
}

// Keeps fenced code blocks: code shown on request is not a leaked page.
export function stripRawHtmlFromReply(text) {
  const parts = String(text || '').split(/(```[\s\S]*?```)/g);
  return parts.map((part, i) => (i % 2 === 1 ? part : (/<!doctype\s+html|<html[\s>]|<(?:script|style|head|body)\b/i.test(part) ? htmlToText(part) : part))).join('');
}
