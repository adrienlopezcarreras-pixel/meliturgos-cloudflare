import { evaluateMax2ContextBudget } from './max2-context-budget.js';

// Inputs must be approved, independently measured task units. Never truncate
// signed evidence or invent smaller tasks when an atomic unit cannot fit.
export function partitionMax2ApprovedTasks(tasks, limits) {
  const wait = code => ({kind:'WAIT',code,batches:[]});
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 256 ||
      !tasks.every(t => t && typeof t.id === 'string' && t.id.length > 0 &&
        Array.isArray(t.dependsOn) && Number.isSafeInteger(t.promptTokens) && t.promptTokens >= 0 &&
        Number.isSafeInteger(t.promptBytes) && t.promptBytes >= 0)) return wait('MAX2_TASK_MEASUREMENTS_INVALID');
  const ids = new Set(tasks.map(t => t.id));
  if (ids.size !== tasks.length || tasks.some(t => t.dependsOn.some(id => !ids.has(id)))) return wait('MAX2_TASK_DEPENDENCIES_INVALID');
  const fixed = evaluateMax2ContextBudget(limits);
  if (fixed.kind !== 'FITS') return wait(fixed.code);
  const pending = [...tasks], completed = new Set(), batches = [];
  while (pending.length) {
    const ready = pending.filter(t => t.dependsOn.every(id => completed.has(id)));
    if (!ready.length) return wait('MAX2_TASK_DEPENDENCY_CYCLE');
    const batch = [];
    let tokens = limits.promptTokens, bytes = limits.promptBytes;
    for (const task of ready) {
      const result = evaluateMax2ContextBudget({...limits,promptTokens:tokens+task.promptTokens,promptBytes:bytes+task.promptBytes});
      if (result.kind !== 'FITS') continue;
      batch.push(task.id);
      tokens += task.promptTokens;
      bytes += task.promptBytes;
    }
    if (!batch.length) return wait('MAX2_ATOMIC_TASK_REQUIRES_REVIEW');
    batches.push({taskIds:batch,promptTokens:tokens,promptBytes:bytes});
    for (const id of batch) {
      completed.add(id);
      pending.splice(pending.findIndex(t => t.id === id),1);
    }
  }
  return {kind:'PARTITIONED',batches};
}

export function routeMax2ContextOverflow({budget,partitionedTaskCount=0,repeated=false}={}){
 if(!budget || budget.code===undefined) return {kind:'WAIT',code:'MAX2_CONTEXT_MEASUREMENT_REQUIRED'};
 if(budget.code!=='MAX2_ROADMAP_PLAN_CONTEXT') return {kind:'WAIT',code:budget.code};
 if(repeated!==false) return {kind:'WAIT',code:'MAX2_CONTEXT_DECOMPOSITION_REPEAT_FORBIDDEN'};
 if(!Number.isSafeInteger(partitionedTaskCount)||partitionedTaskCount<2)
  return {kind:'WAIT',code:'MAX2_CONTEXT_DECOMPOSITION_REQUIRED'};
 return {kind:'DECOMPOSE',code:'MAX2_ROADMAP_PLAN_CONTEXT',taskCount:partitionedTaskCount};
}
