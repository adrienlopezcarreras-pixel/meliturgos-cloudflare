// A browser launch is a decision against an observed owner-control snapshot.
// STOP remains available without this launch binding. Server-side CAS and
// launch evidence are still required; this is not an authorization by itself.
export function max3ObservedLaunchControl(control) {
  const version=control?.owner_control_version, revision=control?.updated_at;
  if(!Number.isSafeInteger(version)||version<=0||!Number.isSafeInteger(revision)||revision<=0)return null;
  return {observed_owner_control_version:version,observed_control_revision:revision};
}

export function max3ObservedLaunchControlMatches(body,control) {
  const observed=max3ObservedLaunchControl(control);
  return Boolean(observed&&body?.observed_owner_control_version===observed.observed_owner_control_version&&
    body?.observed_control_revision===observed.observed_control_revision);
}
