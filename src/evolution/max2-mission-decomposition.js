import { validateWorkDag } from '../work/work-dag.js';

// Validate untrusted decomposition proposals before any execution or grant.
// This is a pure admission check, not an authorization or completion proof.
export function validateMax2MissionDecomposition(tasks) {
  const fail = () => { throw Object.assign(new Error('MAX2_DECOMPOSITION_INVALID'), { code: 'MAX2_DECOMPOSITION_INVALID' }); };
  if (!Array.isArray(tasks) || tasks.length < 2 || tasks.length > 16) fail();
  const validText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
  const nodes = [];
  for (const task of tasks) {
    if (!task || typeof task.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(task.id)
      || !validText(task.goal, 1000) || !validText(task.acceptance, 1000)
      || !Array.isArray(task.depends_on) || task.depends_on.length > 15
      || task.depends_on.some(id => typeof id !== 'string')
      || new Set(task.depends_on).size !== task.depends_on.length) fail();
    nodes.push({ id: task.id, kind: 'TASK', depends_on: [...task.depends_on],
      goal: task.goal.trim(), acceptance: task.acceptance.trim() });
  }
  validateWorkDag({ schema: 'mel.work-dag', version: 1, id: 'decomposition-validation',
    job_id: 'decomposition-validation', nodes });
  return nodes;
}

// Structural signals only: long prose alone is not evidence of complexity.
// The caller must supply inspected scope and explicit verification targets.
export function assessMax2MissionComplexity({ paths = [], objectives = [], verificationTargets = [] } = {}) {
  const count = values => {
    if (!Array.isArray(values) || values.length > 100 ||
        values.some(value => typeof value !== 'string' || !value.trim() || value.length > 1000))
      throw Object.assign(new Error('MAX2_COMPLEXITY_INPUT_INVALID'), { code: 'MAX2_COMPLEXITY_INPUT_INVALID' });
    return new Set(values.map(value => value.trim())).size;
  };
  const signals = { paths: count(paths), objectives: count(objectives), verificationTargets: count(verificationTargets) };
  const reasons = [];
  if (signals.paths >= 3) reasons.push('MULTI_FILE_SCOPE');
  if (signals.objectives >= 2) reasons.push('MULTIPLE_OBJECTIVES');
  if (signals.verificationTargets >= 3) reasons.push('MULTIPLE_VERIFICATION_TARGETS');
  return { decompositionRecommended: reasons.length > 0, signals, reasons };
}
