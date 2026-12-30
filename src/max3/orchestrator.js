import { admitContext, MAX3_MODEL } from './context-budget.js';
import { analyzeFailure, decideNextStep } from './repair-loop.js';
import { buildMissionReport } from './mission-report.js';
import { sha256Hex } from './sha256.js';

// MEL CORE decides; MAX3 orchestrates through injected, authority-checked
// executors (Companion for files/tests/git, the one local coder, ChatGPT).
// Git, files, tests and proofs stay deterministic: the model only proposes text.

const clean = value => String(value ?? '').replace(/^```[a-z]*\n?|\n?```$/gi, '').trim();
const inScope = (paths, allowed) => Array.isArray(paths) && paths.length > 0 && paths.every(path => typeof path === 'string' && allowed.includes(path));

/**
 * deps: readFiles(paths) -> [{path,content,focusLine?}]; generate({model,content}) -> text;
 * apply(proposal) -> {changedPaths} or {blocked:true,status}; revert(); runTests() -> {ok,output}; commit() -> {sha,paths};
 * consult({question,context,key}) -> {id,status,answer?}; saveCheckpoint(cp); ownerStopped() -> bool;
 * journal(state, detail) records REPAIRING / CONSULTING_GPT / etc.
 * checkpoint: { attempts:[{strategy,fingerprint,result,...}], consultation:{id,key}|null, lastFailure }.
 */
export async function runMax3Mission({ mission, deps, checkpoint = null, simulated = false, maxAttempts = 4 }) {
  let cp = checkpoint ? structuredClone(checkpoint) : { attempts: [], consultation: null, lastFailure: null };
  let durableCp = structuredClone(cp);
  // Only an explicit false from the live STOP adapter authorizes progress.
  // An absent, malformed or failed authority check must not become consent.
  const stopped = async () => {
    try { return typeof deps.ownerStopped !== 'function' || await deps.ownerStopped() !== false; }
    catch { return true; }
  };
  const save = async () => { await deps.saveCheckpoint(cp); durableCp = structuredClone(cp); };
  // Consultation identity and bounded advisory context survive process restarts.
  const consultations = Array.isArray(cp.consultations) ? cp.consultations : [];
  let advice = typeof cp.advice === 'string' ? cp.advice.slice(0, 1500) : '';
  const remember = (row, key) => {
    if (!row || typeof row.id !== 'string' || !row.id || !['PENDING', 'ANSWERED', 'EXPIRED'].includes(row.status)) return false;
    if (row.status === 'ANSWERED' && (typeof row.answer !== 'string' || !row.answer.trim())) return false;
    const item = { id: row.id, key, status: row.status };
    const known = consultations.findIndex(entry => entry.id === row.id);
    if (known >= 0 && consultations[known].key !== key) return false;
    if (known < 0) consultations.push(item); else consultations[known] = item;
    cp.consultations = consultations;
    return true;
  };
  const acceptAdvice = row => { advice = String(row.answer || '').slice(0, 1500); cp.advice = advice; cp.consultation = null; };
  // Repair/consult events live in the checkpoint: the runtime journal is a strict linear ledger.
  const note = async (state, detail) => { (cp.events ??= []).push({ state, ...detail }); await deps.journal?.(state, detail); };
  const terminal = (outcome, commit = null, waitingOn = null) => ({ outcome, commit, waitingOn, at: Date.now() });
  const report = ({ outcome, commit = null, waitingOn = null, at = Date.now() }) => ({ outcome, waitingOn, checkpoint: cp,
    report: buildMissionReport({ mission, attempts: cp.attempts, outcome, commit, consultations: cp.consultations || [], simulated, at }) });
  const finish = async (outcome, commit = null, waitingOn = null) => {
    if (outcome === 'STOPPED' || await stopped()) {
      cp = structuredClone(durableCp);
      return report({ outcome: 'STOPPED' });
    }
    if (outcome === 'COMMITTED' || outcome === 'ESCALATED' || (outcome === 'BLOCKED' && !cp.consultation))
      cp.terminal ??= terminal(outcome, commit, waitingOn);
    await save();
    return report(cp.terminal || { outcome, commit, waitingOn });
  };
  // Once a scoped commit or definitive failure has been recorded, subsequent
  // ticks only return the same evidence. Older checkpoints lacking that
  // evidence require reconciliation rather than executing again.
  if (await stopped()) return report({ outcome: 'STOPPED' });
  if (cp.terminal) return report(cp.terminal);
  if (['COMMITTED', 'BLOCKED', 'CONTEXT_REJECTED'].includes(cp.attempts.at(-1)?.result))
    return finish('BLOCKED', null, 'MAX3_TERMINAL_CHECKPOINT_RECONCILIATION_REQUIRED');

  if (cp.consultation) {
    if (await stopped()) return finish('STOPPED');
    // A previous submit may have reached ChatGPT before its ID was recorded.
    // Never submit again on uncertainty; the transport must reconcile the key.
    if (!cp.consultation.id) return finish('BLOCKED', null, 'MAX3_CHATGPT_RECONCILIATION_REQUIRED');
    if (typeof deps.consult !== 'function') return finish('BLOCKED', null, 'MAX3_CHATGPT_TRANSPORT_UNAVAILABLE');
    let answer;
    try { answer = await deps.consult({ id: cp.consultation.id, key: cp.consultation.key, poll: true }); }
    catch (error) {
      if (['MAX3_CHATGPT_RECEIPT_MISMATCH', 'MAX3_CHATGPT_AUTHORITY_REVOKED',
        'MAX3_CHATGPT_KEY_INVALID', 'MAX3_CHATGPT_REQUEST_INVALID'].includes(error?.code))
        return finish('BLOCKED', null, error.code);
      return finish('WAITING_CHATGPT', null, 'MAX3_CHATGPT_POLL_UNAVAILABLE');
    }
    if (await stopped()) return finish('STOPPED');
    if (answer?.id !== cp.consultation.id || !remember(answer, cp.consultation.key)) return finish('BLOCKED', null, 'MAX3_CHATGPT_RECEIPT_MISMATCH');
    if (answer.status === 'EXPIRED') {
      cp.consultation = null;
      return finish('BLOCKED', null, 'MAX3_CHATGPT_CONSULTATION_EXPIRED');
    }
    if (answer.status !== 'ANSWERED') return finish('WAITING_CHATGPT');
    acceptAdvice(answer);
    await save();
  }

  // A previous call may have stopped on a pending Companion/MiMo step: resume that attempt, never open a second one.
  const resuming = () => cp.attempts[cp.attempts.length - 1]?.result === 'PENDING';
  let strategy = resuming() ? cp.attempts[cp.attempts.length - 1].strategy
    : cp.attempts.length ? cp.nextStrategy || 'RETRY_WITH_ERROR' : 'MINIMAL_EDIT';
  while (cp.attempts.length < maxAttempts || resuming()) {
    if (await stopped()) return finish('STOPPED');
    let attempt, generated;
    // A persisted command receipt owns the original admitted prompt. Poll it
    // without fetching a potentially different HEAD or requiring GitHub to
    // be available. The driver's resume adapter is strictly observation-only.
    if (resuming() && typeof deps.resumeGenerate === 'function') {
      const resumed = await deps.resumeGenerate();
      if (await stopped()) return finish('STOPPED');
      if (resumed?.reserved === true) {
        attempt = cp.attempts.at(-1);
        generated = resumed.result;
      }
    }
    if (!attempt) {
      const widen = strategy === 'WIDEN_CONTEXT';
      let files;
      try {
        files = await deps.readFiles(widen ? mission.contextPaths || mission.files : mission.files);
      } catch {
        // No new dispatch or terminal failure on unavailable source. Preserve
        // the checkpoint and allow a later tick to try the read again.
        return finish('WAITING', null, 'MAX3_CONTEXT_SOURCE_UNAVAILABLE');
      }
      if (await stopped()) return finish('STOPPED');
      let admission;
      try {
        admission = admitContext({
          instruction: `${mission.goal}\nCritères : ${mission.successCriteria.join(' ; ')}\n${mission.outputInstruction || 'Retourne uniquement le contenu corrigé du fichier ciblé.'}` +
            (advice ? `\nAVIS EXTERNE (non vérifié, à confirmer par les tests) :\n${advice.slice(0, 1500)}` : ''),
          files, outputFooter: mission.outputFooter || '', errors: strategy === 'MINIMAL_EDIT' ? '' : cp.lastFailure?.excerpt || '',
        });
      } catch (error) {
        const rejected = { strategy, result: 'CONTEXT_REJECTED', failure_kind: error.code, fingerprint: error.code };
        if (resuming()) Object.assign(cp.attempts.at(-1), rejected);
        else cp.attempts.push(rejected);
        return finish('ESCALATED');
      }
      // Only the unreserved path can admit a new prompt. Persist the exact
      // admission manifest and hash (not raw source) before dispatch, including
      // after a restart where the source changed before any command reservation.
      const context = { bytes: admission.total_bytes, complete: admission.complete,
        prompt_sha256: sha256Hex(admission.content), manifest: admission.manifest };
      if (resuming()) {
        attempt = cp.attempts.at(-1);
        if (JSON.stringify(attempt.context) !== JSON.stringify(context)) {
          attempt.context = context;
          await save();
        }
      } else {
        attempt = { strategy, result: 'PENDING', context };
        cp.attempts.push(attempt);
        await save(); // an interruption after this point resumes this very attempt
      }
      if (await stopped()) return finish('STOPPED');
      generated = await deps.generate({ model: MAX3_MODEL, content: admission.content, attempt: cp.attempts.length });
    }
    if (await stopped()) return finish('STOPPED');
    let failureOutput = '';
    if (generated?.pending) return finish('WAITING', null, generated.status);
    if (generated?.blocked) { attempt.result = 'BLOCKED'; attempt.failure_kind = generated.status; return finish('BLOCKED', null, generated.status); }
    const proposal = clean(generated?.failure ? '' : generated);
    if (!proposal) failureOutput = generated?.failure ? String(generated.failure) : '';
    else {
      if (await stopped()) return finish('STOPPED');
      const applied = await deps.apply(proposal);
      if (await stopped()) return finish('STOPPED');
      if (applied?.blocked) {
        attempt.result = 'BLOCKED';
        attempt.failure_kind = applied.status || 'MAX3_APPLY_RECEIPT_INVALID';
        return finish('BLOCKED', null, attempt.failure_kind);
      }
      if (!Array.isArray(applied?.changedPaths) || !applied.changedPaths.length) {
        attempt.result = 'BLOCKED';
        attempt.failure_kind = 'MAX3_APPLY_RECEIPT_INVALID';
        return finish('BLOCKED', null, attempt.failure_kind);
      }
      if (!inScope(applied.changedPaths, mission.files)) { failureOutput = 'scope violation: path outside the allowed set'; }
      else {
        if (await stopped()) return finish('STOPPED');
        const tests = await deps.runTests();
        if (await stopped()) return finish('STOPPED');
        if (tests?.pending) return finish('WAITING', null, tests.status);
        if (tests?.blocked) { attempt.result = 'BLOCKED'; attempt.failure_kind = tests.status; return finish('BLOCKED', null, tests.status); }
        // A missing or non-boolean test receipt is uncertain, not a
        // passing test and not a proven failure eligible for another attempt.
        if (tests?.ok !== true && tests?.ok !== false) {
          attempt.result = 'BLOCKED';
          attempt.failure_kind = 'MAX3_TEST_RECEIPT_INVALID';
          return finish('BLOCKED', null, attempt.failure_kind);
        }
        attempt.tests_ok = tests.ok === true;
        if (tests.ok === true) {
          const commit = await deps.commit();
          if (await stopped()) return finish('STOPPED');
          if (!/^[a-f0-9]{40}$/.test(commit?.sha || '') || !Array.isArray(commit?.paths) || !commit.paths.length || !inScope(commit.paths, mission.files)) {
            attempt.result = 'BLOCKED';
            attempt.failure_kind = 'MAX3_COMMIT_RECEIPT_INVALID';
            return finish('BLOCKED', null, attempt.failure_kind);
          }
          attempt.result = 'COMMITTED';
          return finish('COMMITTED', commit);
        }
        failureOutput = String(tests.output || 'tests failed');
      }
    }
    const failure = analyzeFailure(failureOutput);
    Object.assign(attempt, { result: 'FAILED', failure_kind: failure.kind, fingerprint: failure.fingerprint });
    cp.lastFailure = failure;
    const decision = decideNextStep({ history: cp.attempts.slice(0, -1), current: { strategy }, failure, maxAttempts, chatgptAvailable: typeof deps.consult === 'function', ownerStopped: false });
    await note('REPAIRING', { strategy, kind: failure.kind, next: decision.strategy });
    if (decision.action === 'ESCALATE_OWNER') cp.terminal = terminal('ESCALATED');
    cp.nextStrategy = decision.strategy === 'CONSULT_CHATGPT' ? 'RETRY_WITH_ERROR' : decision.strategy;
    if (await stopped()) return finish('STOPPED');
    if (decision.strategy === 'CONSULT_CHATGPT') {
      const key = `${mission.id}:${cp.attempts.length}`;
      // Commit the request identity BEFORE invoking the external adapter.
      // An interrupted submit remains unresolved, never retried blindly.
      cp.consultation = { id: null, key };
    }
    // Persist the failed attempt and retire its command receipts together.
    // In production revert(cp) uses a single compare-and-swap SQL update.
    await deps.revert(cp);
    // The driver's revert atomically archives the attempt and checkpoint.
    // No new external operation is admitted until authority is rechecked.
    await save();
    if (decision.action === 'ESCALATE_OWNER') return finish('ESCALATED');
    if (decision.strategy === 'CONSULT_CHATGPT') {
      if (await stopped()) return finish('STOPPED');
      const key = cp.consultation.key;
      let consult;
      try { consult = await deps.consult({ question: `Mission MAX3 « ${mission.goal} » : tentative ${cp.attempts.length} échouée (${failure.kind}).`, context: failure.excerpt, key }); }
      catch { return finish('BLOCKED', null, 'MAX3_CHATGPT_RECONCILIATION_REQUIRED'); }
      if (await stopped()) return finish('STOPPED');
      if (!remember(consult, key)) return finish('BLOCKED', null, 'MAX3_CHATGPT_RECONCILIATION_REQUIRED');
      cp.consultation.id = consult.id;
      await note('CONSULTING_GPT', { id: consult.id });
      if (consult.status === 'EXPIRED') {
        cp.consultation = null;
        return finish('BLOCKED', null, 'MAX3_CHATGPT_CONSULTATION_EXPIRED');
      }
      if (consult.status !== 'ANSWERED') return finish('WAITING_CHATGPT');
      acceptAdvice(consult);
      await save();
      strategy = 'RETRY_WITH_ERROR';
    } else strategy = decision.strategy;
    cp.nextStrategy = strategy;
  }
  return finish('ESCALATED');
}
