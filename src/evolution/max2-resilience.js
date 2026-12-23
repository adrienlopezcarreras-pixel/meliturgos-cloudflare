const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const wait = code => ({ kind: 'WAIT', code, releaseAuthorized: false });

export function persistMax2ResilienceCheckpoint({jobId,candidateSha,phase,receipt,nextCheckpoint,ownerStopped=false}={}) {
  if (!jobId || !candidateSha || !/^[a-f0-9]{40}$/.test(candidateSha) ||
      !['PLAN','IMPLEMENT','VERIFY'].includes(phase) || ownerStopped ||
      !nextCheckpoint || !digest(nextCheckpoint.integrityDigest))
    return wait('MAX2_RESILIENCE_CHECKPOINT_INVALID');
  if (receipt !== undefined && (!receipt || !digest(receipt.resultDigest) ||
      typeof receipt.receiptId !== 'string'))
    return wait('MAX2_RESILIENCE_RECEIPT_INVALID');
  return { kind: 'MAX2_RESILIENCE_CHECKPOINT_READY',
    checkpoint: structuredClone(nextCheckpoint), releaseAuthorized: false };
}

export function resumeMax2ResilienceCheckpoint({current,inFlight,resumedFrom}={}) {
  if (!current || typeof current !== 'object' || !digest(current.integrityDigest))
    return wait('MAX2_RESILIENCE_CHECKPOINT_INVALID');
  if (inFlight && JSON.stringify(inFlight) === JSON.stringify(resumedFrom))
    return { kind: 'MAX2_RESILIENCE_RECONCILED', replay: false,
      checkpoint: structuredClone(current), releaseAuthorized: false };
  if (inFlight) return wait('MAX2_RESILIENCE_INFLIGHT_CONFLICT');
  return { kind: 'MAX2_RESILIENCE_RESUMED', replay: false,
    checkpoint: structuredClone(current), releaseAuthorized: false };
}

export function classifyMax2RepeatedFailure({code,details,history=[],round=1,maxRounds=5,ownerStopped=false}={}){
  if (ownerStopped) return wait('MAX2_OWNER_STOP');
  if (typeof code !== 'string' || !code || !Array.isArray(history) ||
      !Number.isSafeInteger(round) || round < 1 || !Number.isSafeInteger(maxRounds) ||
      maxRounds < 1 || round > maxRounds)
    return wait('MAX2_RESILIENCE_RETRY_INVALID');
  const fingerprint=[code,String(details?.nodeId || ''),String(details?.model || '')].join(':');
  const repeats=history.filter(item=>item?.fingerprint===fingerprint).length+1;
  if (repeats < 2) return { kind:'MAX2_RESILIENCE_RETRY_ALLOWED', round,
    backoffMs:250*2**Math.max(0,round-1), fingerprint, releaseAuthorized:false };
  if (round>=maxRounds) return wait('MAX2_RESILIENCE_RETRIES_EXHAUSTED');
  return { kind:'MAX2_RESILIENCE_ALTERNATIVE_REQUIRED', round,
    backoffMs:250*2**Math.max(0,round-1), fingerprint, releaseAuthorized:false };
}

export function selectMax2AuthorizedAlternative({authorizedStrategies=[],currentStrategy,ownerStopped=false}={}){
  if (ownerStopped) return wait('MAX2_OWNER_STOP');
  if (!Array.isArray(authorizedStrategies) || !authorizedStrategies.length ||
      authorizedStrategies.some(value=>typeof value!== 'string'||!value))
    return wait('MAX2_RESILIENCE_STRATEGY_INVALID');
  const alternatives=[...new Set(authorizedStrategies)].filter(value=>value!==currentStrategy);
  if (!alternatives.length) return wait('MAX2_RESILIENCE_ALTERNATIVE_EXHAUSTED');
  return { kind:'MAX2_RESILIENCE_ALTERNATIVE_SELECTED',
    strategy:alternatives[0], releaseAuthorized:false };
}
