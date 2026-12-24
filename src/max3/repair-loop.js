import { createHash } from 'node:crypto';

// Deterministic failure analysis and strategy selection. It decides; it never
// executes, edits or contacts a model. The orchestrator applies the decision.

export const FAILURE_KINDS = ['SYNTAX', 'MISSING_MODULE', 'ASSERTION', 'TIMEOUT', 'SCOPE_VIOLATION', 'EMPTY_PROPOSAL', 'UNKNOWN'];
// Ordered ladder: cheap local retries first, then ChatGPT, then the owner.
export const STRATEGIES = ['RETRY_WITH_ERROR', 'MINIMAL_EDIT', 'WIDEN_CONTEXT', 'CONSULT_CHATGPT', 'ESCALATE_OWNER'];

export function analyzeFailure(output) {
  const text = String(output ?? '');
  const kind =
    /scope|outside (?:the )?allowed|chemin non autoris/i.test(text) ? 'SCOPE_VIOLATION' :
    /SyntaxError|Unexpected token|Unexpected identifier|Parse error/i.test(text) ? 'SYNTAX' :
    /ERR_MODULE_NOT_FOUND|Cannot find module|Cannot find package/i.test(text) ? 'MISSING_MODULE' :
    /AssertionError|assert\.|expected .* (?:to|but)|not ok \d+/i.test(text) ? 'ASSERTION' :
    /timed? ?out|ETIMEDOUT|ERR_TEST_FAILURE.*timeout/i.test(text) ? 'TIMEOUT' :
    !text.trim() ? 'EMPTY_PROPOSAL' : 'UNKNOWN';
  // Volatile parts (timings, temp paths, hex ids) are removed so identical failures collide.
  const normalized = text.replace(/\d+(?:\.\d+)?\s?ms/g, '').replace(/\/tmp\/[\w./-]+/g, '/tmp/X').replace(/\b[0-9a-f]{7,64}\b/g, 'H').replace(/\s+/g, ' ').trim().slice(0, 2000);
  return { kind, fingerprint: createHash('sha256').update(`${kind}:${normalized}`).digest('hex'), excerpt: text.slice(-1500) };
}

/**
 * history: previous failed attempts [{ strategy, fingerprint }]; current: the attempt that just failed.
 * A strategy is never repeated against an identical failure; the budget is hard.
 */
export function decideNextStep({ history = [], current = null, failure, maxAttempts = 4, chatgptAvailable = true, ownerStopped = false }) {
  if (ownerStopped) return { action: 'STOP', reason: 'OWNER_STOPPED' };
  if (failure.kind === 'SCOPE_VIOLATION') return { action: 'ESCALATE_OWNER', strategy: 'ESCALATE_OWNER', reason: 'SCOPE_VIOLATION_NEVER_RETRIED' };
  if (history.length + (current ? 1 : 0) >= maxAttempts) return { action: 'ESCALATE_OWNER', strategy: 'ESCALATE_OWNER', reason: 'ATTEMPT_BUDGET_EXHAUSTED' };
  const failedWith = new Set([...history, ...(current ? [{ ...current, fingerprint: failure.fingerprint }] : [])].filter(row => row.fingerprint === failure.fingerprint).map(row => row.strategy));
  const repeated = history.length > 0 && history[history.length - 1].fingerprint === failure.fingerprint;
  const start = failure.kind === 'MISSING_MODULE' ? 'WIDEN_CONTEXT' : failure.kind === 'SYNTAX' ? 'MINIMAL_EDIT' : 'RETRY_WITH_ERROR';
  const ladder = [start, ...STRATEGIES.filter(s => s !== start)];
  for (const strategy of ladder) {
    if (failedWith.has(strategy)) continue;
    if (strategy === 'CONSULT_CHATGPT' && !chatgptAvailable) continue;
    // Identical failure twice in a row means local strategies are not working: skip ahead.
    if (repeated && ['RETRY_WITH_ERROR', 'MINIMAL_EDIT'].includes(strategy) && failedWith.size >= 1 && chatgptAvailable && !failedWith.has('CONSULT_CHATGPT')) continue;
    return { action: strategy === 'ESCALATE_OWNER' ? 'ESCALATE_OWNER' : 'RETRY', strategy, reason: repeated ? 'SAME_FAILURE_CHANGE_STRATEGY' : 'NEW_FAILURE' };
  }
  return { action: 'ESCALATE_OWNER', strategy: 'ESCALATE_OWNER', reason: 'NO_UNTRIED_STRATEGY' };
}
