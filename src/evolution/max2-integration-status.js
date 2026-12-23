const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function composeMax2ProductionIntegrationStatus({candidateSha,contextBudget,decomposition,evidence,recovery,github,consultation,windowsRuntime=false,ownerStopped=false}={}) {
  if (!sha(candidateSha)) return {kind:'WAIT',code:'MAX2_INTEGRATION_CANDIDATE_SHA_REQUIRED',mergeAuthorized:false};
  if (ownerStopped) return {kind:'WAIT',code:'MAX2_OWNER_STOP',mergeAuthorized:false};
  const blockers=[];
  for (const [name,value] of Object.entries({contextBudget,decomposition,github,consultation})) {
    if (typeof value?.kind!=='string'||!value.kind.trim()) blockers.push('MAX2_INTEGRATION_'+name.replace(/([a-z])([A-Z])/g,'$1_$2').toUpperCase()+'_EVIDENCE_MISSING');
  }
  // A nonempty status alone is not a successful integration result.
  const accepted={
    contextBudget:['FITS'],
    decomposition:['PARTITIONED','MAX2_DECOMPOSITION_GLOBAL_VERIFIED'],
    github:['MATCHED'],
    consultation:['MAX2_EXTERNAL_CONSULTATION_AUTHORIZED','MAX2_EXTERNAL_ADVICE_VERIFIED'],
  };
  for (const [name,value] of Object.entries({contextBudget,decomposition,github,consultation})) {
    if (typeof value?.kind==='string'&&value.kind.trim()&&value.kind!=='WAIT'&&!accepted[name].includes(value.kind))
      blockers.push('MAX2_INTEGRATION_'+name.replace(/([a-z])([A-Z])/g,'$1_$2').toUpperCase()+'_STATUS_UNVERIFIED');
  }
  if (contextBudget?.kind==='WAIT') blockers.push(contextBudget.code||'MAX2_CONTEXT_BUDGET_UNVERIFIED');
  if (decomposition?.kind==='WAIT') blockers.push(decomposition.code||'MAX2_DECOMPOSITION_UNVERIFIED');
  for (const [name,value] of Object.entries({contextBudget,decomposition,evidence,recovery,github,consultation})) {
    if (value?.candidateSha!==undefined&&value.candidateSha!==candidateSha)
      blockers.push('MAX2_INTEGRATION_'+name.replace(/([a-z])([A-Z])/g,'$1_$2').toUpperCase()+'_CANDIDATE_MISMATCH');
  }
  if (evidence?.kind==='WAIT') blockers.push(evidence.code||'MAX2_EVIDENCE_UNVERIFIED');
  if (recovery?.kind==='WAIT') blockers.push(recovery.code||'MAX2_RECOVERY_UNVERIFIED');
  if (evidence?.completionAuthorized!==false) blockers.push('MAX2_EVIDENCE_NOT_CORRELATED');
  if (recovery?.releaseAuthorized!==false) blockers.push('MAX2_RESILIENCE_EVIDENCE_MISSING');
  if (github?.kind==='WAIT') blockers.push(github.code||'MAX2_GITHUB_UNVERIFIED');
  if (consultation?.kind==='WAIT') blockers.push(consultation.code||'MAX2_CONSULTATION_UNVERIFIED');
  if (consultation?.kind?.includes?.('LOCAL_ONLY')) blockers.push(consultation.kind);
  if (windowsRuntime!==true) blockers.push('MAX2_WINDOWS_RUNTIME_NOT_QUALIFIED');
  return blockers.length
    ? {kind:'WAIT',code:'MAX2_PRODUCTION_INTEGRATION_INCOMPLETE',blockers:[...new Set(blockers)],mergeAuthorized:false}
    : {kind:'MAX2_PRODUCTION_INTEGRATION_READY',candidateSha,mergeAuthorized:false};
}

// Strict qualification entry. The runtime supplies an independent verifier
// backed by canonical receipts, not by flags in the evidence itself.
export async function verifyMax2ProductionIntegration(input={}, {verifyEvidence,signal}={}){
 const fail=code=>({kind:'WAIT',code,mergeAuthorized:false});
 if(typeof verifyEvidence!=='function')return fail('MAX2_INTEGRATION_VERIFIER_REQUIRED');
 try{
  signal?.throwIfAborted();
  const snapshot=structuredClone(input);
  const diagnostic=composeMax2ProductionIntegrationStatus(snapshot);
  if(diagnostic.kind!=='MAX2_PRODUCTION_INTEGRATION_READY')return diagnostic;
  const {candidateSha}=snapshot;
  for(const name of ['contextBudget','decomposition','evidence','recovery','github','consultation','windowsEvidence']){
   signal?.throwIfAborted();
   const proof=snapshot[name];
   if(!proof||proof.candidateSha!==candidateSha||
      await verifyEvidence({name,candidateSha,proof:structuredClone(proof),signal})!==true)
    return fail('MAX2_INTEGRATION_AUTHENTICATED_EVIDENCE_REQUIRED');
  }
  signal?.throwIfAborted();
  return {...diagnostic,authenticatedEvidence:true,mergeAuthorized:false};
 }catch{return fail('MAX2_INTEGRATION_VERIFICATION_UNAVAILABLE');}
}
