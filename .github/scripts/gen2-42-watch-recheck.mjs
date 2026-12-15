import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// A new watch is allowed only after an observed refusal without a created job
// and a subsequent successful canonical tick that finished the occupied lane.
// Never retry ambiguous transport, a pending Teacher request, or an active job.
export function shouldRecheckDiscovery(watch, tick, pending) {
  const h = watch?.result?.discoveries?.handoff;
  const t = tick?.tick ?? tick;
  return watch?.ok === true && watch.result?.status === 'RAN'
    && h?.status === 'FAILED' && h.code === 'AUTONOMY_OBJECTIVE_ALREADY_ACTIVE'
    && h.created === false && !h.job_id && !h.teacher_request_id
    && tick?.ok !== false && t?.ok !== false && t?.advanced === true
    && t?.job?.status === 'COMPLETED'
    && Array.isArray(pending?.pending) && pending.pending.length === 0;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [watch,tick,pending] = await Promise.all(process.argv.slice(2).map(async p => JSON.parse(await readFile(p,'utf8'))));
  console.log(shouldRecheckDiscovery(watch,tick,pending) ? 'RECHECK' : 'NO_RECHECK');
}