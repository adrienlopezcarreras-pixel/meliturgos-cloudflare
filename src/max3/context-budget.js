import { sha256Hex } from './sha256.js';

// Real context of the single local coder (mimo-v2.6:9b-q4_K_M). Admission is
// deterministic: bytes are counted, never guessed, and nothing is silently cut.
export const MAX3_MODEL = 'mimo-v2.6:9b-q4_K_M';
export const MAX3_CONTEXT_BYTES = 12_000;
const encoder = new TextEncoder();
const bytes = text => encoder.encode(text).length;
const sha = sha256Hex;

// The short advice path is intentionally distinct from source-reviewed edits.
// Both initial and repair prompts for a scoped edit use the same byte ceiling.
export function fitsCoderPrompt(content, { scoped = false } = {}) {
  return typeof content === 'string' && bytes(content) <= (scoped ? MAX3_CONTEXT_BYTES : 1200);
}

// Match the exact admitted user message before any command reservation or
// observation. This is a byte/hash binding, not a native token-count proof.
export function admittedPromptSha(checkpoint, messages, { requirePending = false } = {}) {
  const attempt = Array.isArray(checkpoint?.attempts) ? checkpoint.attempts.at(-1) : null;
  const proof = attempt?.context;
  if (!proof || (requirePending && attempt.result !== 'PENDING') ||
      !Array.isArray(messages) || messages.length !== 1 || messages[0]?.role !== 'user' ||
      !fitsCoderPrompt(messages[0]?.content, { scoped: true }) ||
      !messages[0].content.trim() || !Array.isArray(proof.manifest) ||
      typeof proof.complete !== 'boolean' || proof.bytes !== bytes(messages[0].content) ||
      !/^[a-f0-9]{64}$/.test(proof.prompt_sha256 || '')) return null;
  const digest = sha(messages[0].content);
  return digest === proof.prompt_sha256 ? digest : null;
}


/**
 * `files` is ordered by priority (most useful first). Files that do not fit are
 * either kept as an explicit, labelled excerpt around `focus` lines or omitted;
 * the manifest records every decision so the admission can be audited.
 */
export function admitContext({ instruction, files, errors = '', outputFooter = '', budgetBytes = MAX3_CONTEXT_BYTES, reserveBytes = 1_000 } = {}) {
  if (typeof instruction !== 'string' || !instruction.trim()) throw Object.assign(new Error('MAX3_CONTEXT_INSTRUCTION_REQUIRED'), { code: 'MAX3_CONTEXT_INSTRUCTION_REQUIRED' });
  if (typeof outputFooter !== 'string') throw Object.assign(new Error('MAX3_CONTEXT_INSTRUCTION_REQUIRED'), { code: 'MAX3_CONTEXT_INSTRUCTION_REQUIRED' });
  let remaining = budgetBytes - reserveBytes - bytes(instruction) - bytes(outputFooter);
  if (remaining <= 0) throw Object.assign(new Error('MAX3_CONTEXT_TOO_LARGE'), { code: 'MAX3_CONTEXT_TOO_LARGE' });
  const sections = [], manifest = [];
  const errorText = String(errors || '').trim();
  if (errorText) {
    // Most recent output is the most informative: keep its tail.
    let kept = errorText;
    const cap = Math.floor(remaining / 3);
    while (bytes(kept) > cap) kept = kept.slice(Math.ceil(kept.length * 0.1));
    remaining -= bytes(kept);
    sections.push(`ERREURS À CORRIGER :\n${kept}`);
    manifest.push({ kind: 'errors', bytes: bytes(kept), truncated: kept.length < errorText.length });
  }
  for (const file of files || []) {
    const path = String(file?.path || ''), content = String(file?.content ?? '');
    if (!path) continue;
    const full = bytes(content);
    const header = `FICHIER ${path}:\n`;
    if (full + bytes(header) <= remaining) {
      sections.push(header + content);
      remaining -= full + bytes(header);
      manifest.push({ kind: 'file', path, bytes: full, sha256: sha(content), mode: 'full' });
      continue;
    }
    const lines = content.split('\n');
    const focus = Number.isInteger(file.focusLine) ? Math.min(Math.max(file.focusLine, 1), lines.length) - 1 : -1;
    if (focus < 0) { manifest.push({ kind: 'file', path, bytes: full, sha256: sha(content), mode: 'omitted', reason: 'TOO_LARGE_NO_FOCUS' }); continue; }
    let from = focus, to = focus;
    const label = `FICHIER ${path} (extrait lignes %a-%b sur ${lines.length}):\n`;
    const cost = () => bytes(label) + bytes(lines.slice(from, to + 1).join('\n'));
    if (cost() > remaining) { manifest.push({ kind: 'file', path, bytes: full, sha256: sha(content), mode: 'omitted', reason: 'FOCUS_LINE_TOO_LARGE' }); continue; }
    // Grow the window alternately upward and downward while it still fits.
    for (let grew = true; grew;) {
      grew = false;
      if (from > 0) { from -= 1; if (cost() <= remaining) grew = true; else from += 1; }
      if (to + 1 < lines.length) { to += 1; if (cost() <= remaining) grew = true; else to -= 1; }
    }
    const body = label.replace('%a', from + 1).replace('%b', to + 1) + lines.slice(from, to + 1).join('\n');
    sections.push(body);
    remaining -= bytes(body);
    manifest.push({ kind: 'file', path, bytes: full, sha256: sha(content), mode: 'excerpt', lines: [from + 1, to + 1] });
  }
  const content = [instruction.trim(), ...sections].join('\n\n') + outputFooter;
  const total = bytes(content);
  if (total > budgetBytes) throw Object.assign(new Error('MAX3_CONTEXT_TOO_LARGE'), { code: 'MAX3_CONTEXT_TOO_LARGE' });
  return { model: MAX3_MODEL, content, total_bytes: total, budget_bytes: budgetBytes, manifest, complete: manifest.every(row => row.kind === 'file' ? row.mode === 'full' : row.truncated === false) };
}
