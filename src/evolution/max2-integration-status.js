const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function composeMax2ProductionIntegrationStatus({candidateSha,contextBudget,decomposition,evidence,recovery,github,consultation,windowsRuntime=false,ownerStopped=false}={}) {
  if (!sha(candidateSha)) return {kind:'WAIT',code:'MAX2_INTEGRATION_CANDIDATE_SHA_REQUIRED',mergeAuthorized:false};
  if (ownerStopped) return {kind:'WAIT',code:'MAX2_OWNER_STOP',mergeAuthorized:false};
  const blockers=[];
  if (contextBudget?.kind==='WAIT') blockers.push(contextBudget.code);
  if (decomposition?.kind==='WAIT') blockers.push(decomposition.code);
  if (evidence?.completionAuthorized!==false) blockers.push('MAX2_EVIDENCE_NOT_CORRELATED');
  if (recovery?.releaseAuthorized!==false) blockers.push('MAX2_RESILIENCE_EVIDENCE_MISSING');
  if (github?.kind==='WAIT') blockers.push(github.code);
  if (consultation?.kind?.includes?.('LOCAL_ONLY')) blockers.push(consultation.kind);
  if (windowsRuntime!==true) blockers.push('MAX2_WINDOWS_RUNTIME_NOT_QUALIFIED');
  return blockers.length
    ? {kind:'WAIT',code:'MAX2_PRODUCTION_INTEGRATION_INCOMPLETE',blockers:[...new Set(blockers)],mergeAuthorized:false}
    : {kind:'MAX2_PRODUCTION_INTEGRATION_READY',candidateSha,mergeAuthorized:false};
}
