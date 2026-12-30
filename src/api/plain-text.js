// External pages and tool payloads are untrusted data. Markup is reduced to
// readable text before it is shown to the owner or fed back to a model.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function looksLikeHtml(value) {
  return /<!--|<!doctype\s+html|<\/?(?:html|head|body|div|span|script|style|table|p|a|ul|ol|li|h[1-6]|br|hr|img|section|article|header|footer|nav|main|aside|form|input|label|button|iframe|object|embed|svg|template|noscript|meta|link|title|pre|code|strong|em|b|i|u|blockquote|dl|dt|dd|tbody|thead|tfoot|tr|th|td|figure|figcaption|audio|video|source)(?:\s[^>]*)?\/?>/i.test(String(value || ''));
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

// Preserve intentional Markdown code spans, not backticks inside HTML tags,
// comments or excluded script/style blocks. Keep boundaries around code so
// reducing a nearby fragment cannot join otherwise separate words.
export function stripRawHtmlFromReply(text) {
  const value = String(text || '');
  const tokens = /<!--[\s\S]*?-->|<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>|<[^<>]*>|```[\s\S]*?```|``[^\r\n]*?``|`[^`\r\n]+`/gi;
  const reduce = part => {
    if (!looksLikeHtml(part)) return part;
    const clean = htmlToText(part);
    return part.match(/^\s*/)[0] + clean + part.match(/\s*$/)[0];
  };
  let result = '', start = 0;
  for (const token of value.matchAll(tokens)) {
    if (!token[0].startsWith('`')) continue;
    result += reduce(value.slice(start, token.index)) + token[0];
    start = token.index + token[0].length;
  }
  return result + reduce(value.slice(start));
}
