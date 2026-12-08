// MAX 2.0 laboratory policy. Pure proposals only: no admission, lease acquisition,
// inference, writes, deployment or authorization. The future executor must recheck
// the authoritative snapshot, lease and CAS revision before each side effect.
export function decideMax2Step(s) {
  const wait = reason => ({kind:"WAIT",reason});
  const validId = v => typeof v === "string" && v.length > 0 && v.trim() === v;
  const sha = v => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
  const nonnegative = v => Number.isSafeInteger(v) && v >= 0;
  if (!s || s.ownerStop !== false) return wait("OWNER_STOP_OR_UNKNOWN");
  if (s.launchApproved !== true || !sha(s.authorizedSha) || s.authorizedSha !== s.runningSha) return wait("LAUNCH_NOT_QUALIFIED");
  if (s.leaseAvailable !== true) return wait("LEASE_UNAVAILABLE");
  if (s.scope !== "normal" && s.scope !== "repair") return wait("UNKNOWN_SCOPE");
  if (s.scope === "repair" && !validId(s.repairJobId)) return wait("REPAIR_SCOPE_UNKNOWN");
  if (s.activeJobId === null && s.scope === "normal") return wait("NO_ACTIVE_JOB_ADMISSION_SEPARATE");
  if (!validId(s.activeJobId) || !s.job || s.job.id !== s.activeJobId || !nonnegative(s.job.revision)) return wait("CANONICAL_JOB_UNKNOWN");
  if (s.scope === "repair" && s.repairJobId !== s.job.id) return wait("OUTSIDE_REPAIR_SCOPE");
  const {job} = s;
  if (!["INSPECT","PLAN","IMPLEMENT","QUALIFY","RECONCILE"].includes(job.phase)) return wait("UNKNOWN_PHASE");
  const next = kind => ({kind,jobId:job.id,revision:job.revision,phase:job.phase,authorizedSha:s.authorizedSha});
  if (job.execution === "deterministic") return next("PROPOSE_DETERMINISTIC_STEP");
  if (job.phase === "RECONCILE") return wait("RECONCILIATION_MUST_BE_DETERMINISTIC");
  if (job.execution === "local") return s.localAuthorized === true && s.localReady === true ? next("PROPOSE_LOCAL_STEP") : wait("LOCAL_UNAVAILABLE_OR_UNAUTHORIZED");
  if (job.execution !== "cloud") return wait("UNKNOWN_EXECUTION");
  if (s.executionPolicy === "LOCAL_ONLY" || job.executionPolicy === "LOCAL_ONLY") return wait("LOCAL_ONLY_CLOUD_DENIED");
  if (s.cloudAuthorized !== true) return wait("CLOUD_UNAUTHORIZED");
  const b = s.budget;
  if (!b || !nonnegative(b.remaining) || !nonnegative(b.completionReserve) || !nonnegative(b.stepEstimate) || b.stepEstimate === 0) return wait("BUDGET_UNKNOWN");
  if (b.remaining < b.completionReserve || b.remaining - b.completionReserve < b.stepEstimate) return wait("INSUFFICIENT_COMPLETION_BUDGET");
  return next("PROPOSE_CLOUD_STEP");
}
