import { admitContext, MAX3_MODEL } from './context-budget.js';
import { analyzeFailure, decideNextStep } from './repair-loop.js';
import { buildMissionReport } from './mission-report.js';

// MEL CORE decides; MAX3 orchestrates through injected, authority-checked
// executors (Companion for files/tests/git, the one local coder, ChatGPT).
// Git, files, tests and proofs stay deterministic: the model only proposes text.

const clean = value => String(value ?? '').replace(/^```[a-z]*\n?|\n?```$/gi, '').trim();
const inScope = (paths, allowed) => paths.every(path => allowed.includes(path));

/**
 * deps: readFiles(paths) -> [{path,content,focusLine?}]; generate({model,content}) -> text;
 * apply(proposal) -> {changedPaths}; revert(); runTests() -> {ok,output}; commit() -> {sha,paths};
 * consult({question,context,key}) -> {id,status,answer?}; saveCheckpoint(cp); ownerStopped() -> bool;
 * journal(state, detail) records REPAIRING / CONSULTING_GPT / etc.
 * checkpoint: { attempts:[{strategy,fingerprint,result,...}], consultation:{id,key}|null, lastFailure }.
 */
export async function runMax3Mission({ mission, deps, checkpoint = null, simulated = false, maxAttempts = 4 }) {
  const cp = checkpoint ? structuredClone(checkpoint) : { attempts: [], consultation: null, lastFailure: null };
  const consultations = [];
  let advice = '';
  const finish = async (outcome, commit = null) => {
    await deps.saveCheckpoint(cp);
    return { outcome, checkpoint: cp, report: buildMissionReport({ mission, attempts: cp.attempts, outcome, commit, consultations, simulated }) };
  };

  if (cp.consultation) {
    const answer = await deps.consult({ id: cp.consultation.id, key: cp.consultation.key, poll: true });
    consultations.push(answer);
    if (answer.status !== 'ANSWERED') return finish('WAITING_CHATGPT');
    advice = String(answer.answer || '');
    cp.consultation = null;
  }

  let strategy = cp.attempts.length ? cp.nextStrategy || 'RETRY_WITH_ERROR' : 'MINIMAL_EDIT';
  while (cp.attempts.length < maxAttempts) {
    if (await deps.ownerStopped()) return finish('STOPPED');
    const widen = strategy === 'WIDEN_CONTEXT';
    const files = await deps.readFiles(widen ? mission.contextPaths || mission.files : mission.files);
    let admission;
    try {
      admission = admitContext({
        instruction: `${mission.goal}\nCritères : ${mission.successCriteria.join(' ; ')}\nRetourne uniquement le contenu corrigé du fichier ciblé.` +
          (advice ? `\nAVIS EXTERNE (non vérifié, à confirmer par les tests) :\n${advice.slice(0, 1500)}` : ''),
        files, errors: strategy === 'MINIMAL_EDIT' ? '' : cp.lastFailure?.excerpt || '',
      });
    } catch (error) {
      cp.attempts.push({ strategy, result: 'CONTEXT_REJECTED', failure_kind: error.code, fingerprint: error.code });
      return finish('ESCALATED');
    }
    const attempt = { strategy, result: 'PENDING', context: { bytes: admission.total_bytes, complete: admission.complete } };
    cp.attempts.push(attempt);
    await deps.saveCheckpoint(cp); // an interruption after this point resumes at the next attempt
    let failureOutput = '';
    const proposal = clean(await deps.generate({ model: MAX3_MODEL, content: admission.content }));
    if (!proposal) failureOutput = '';
    else {
      const applied = await deps.apply(proposal);
      if (!inScope(applied.changedPaths, mission.files)) { await deps.revert(); failureOutput = 'scope violation: path outside the allowed set'; }
      else {
        const tests = await deps.runTests();
        attempt.tests_ok = tests.ok === true;
        if (tests.ok) {
          const commit = await deps.commit();
          attempt.result = 'COMMITTED';
          return finish('COMMITTED', commit);
        }
        await deps.revert();
        failureOutput = String(tests.output || 'tests failed');
      }
    }
    const failure = analyzeFailure(failureOutput);
    Object.assign(attempt, { result: 'FAILED', failure_kind: failure.kind, fingerprint: failure.fingerprint });
    cp.lastFailure = failure;
    const decision = decideNextStep({ history: cp.attempts.slice(0, -1), current: { strategy }, failure, maxAttempts, chatgptAvailable: typeof deps.consult === 'function', ownerStopped: false });
    await deps.journal('REPAIRING', { strategy, kind: failure.kind, next: decision.strategy });
    if (decision.action === 'ESCALATE_OWNER') return finish('ESCALATED');
    if (decision.strategy === 'CONSULT_CHATGPT') {
      const key = `${mission.id}:${cp.attempts.length}`;
      const consult = await deps.consult({ question: `Mission MAX3 « ${mission.goal} » : tentative ${cp.attempts.length} échouée (${failure.kind}).`, context: failure.excerpt, key });
      consultations.push(consult);
      await deps.journal('CONSULTING_GPT', { id: consult.id });
      if (consult.status !== 'ANSWERED') { cp.consultation = { id: consult.id, key }; cp.nextStrategy = 'RETRY_WITH_ERROR'; return finish('WAITING_CHATGPT'); }
      advice = String(consult.answer || '');
      strategy = 'RETRY_WITH_ERROR';
    } else strategy = decision.strategy;
    cp.nextStrategy = strategy;
  }
  return finish('ESCALATED');
}
