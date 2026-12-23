// Context capacity and CPU admission are independent. This helper is passive:
 // it never dispatches inference or relaxes the existing transport ceiling.
export function evaluateMax2ContextBudget({contextTokens, promptTokens, outputTokens, overheadTokens, promptBytes, transportLimitBytes} = {}) {
  const values = [contextTokens, promptTokens, outputTokens, overheadTokens, promptBytes, transportLimitBytes];
  if (!values.every(v => Number.isSafeInteger(v) && v >= 0) ||
      contextTokens === 0 || outputTokens === 0 || transportLimitBytes === 0) {
    return { kind: 'WAIT', code: 'MAX2_CONTEXT_MEASUREMENT_REQUIRED' };
  }
  const availablePromptTokens = contextTokens - outputTokens - overheadTokens;
  if (availablePromptTokens < 0 || promptTokens > availablePromptTokens || promptBytes > transportLimitBytes) {
    return { kind: 'DECOMPOSE', code: 'MAX2_ROADMAP_PLAN_CONTEXT', availablePromptTokens: Math.max(0, availablePromptTokens) };
  }
  return { kind: 'FITS', availablePromptTokens, remainingTokens: availablePromptTokens - promptTokens };
}

// Identity correlation is necessary but does not authenticate evidence.
// The canonical caller must independently verify fresh allocation and exact
// rendered-prompt tokenization. Historical receipts are not admission proof.
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const wait = code => ({kind:'WAIT',code,admissionAuthorized:false});

export function evaluateMax2ExactContextBudget({allocation,tokenization,expected,
 outputTokens,overheadTokens,promptBytes,transportLimitBytes}={}) {
 if(!expected||!digest(expected.modelDigest)||!digest(expected.promptDigest)||
    typeof expected.deviceId!=='string'||!expected.deviceId||
    typeof expected.model!=='string'||!expected.model)
  return wait('MAX2_CONTEXT_IDENTITY_REQUIRED');
 if(!allocation||allocation.status!=='OBSERVED'||allocation.model!==expected.model||
    allocation.modelDigest!==expected.modelDigest||allocation.deviceId!==expected.deviceId)
  return wait('MAX2_CONTEXT_ALLOCATION_UNVERIFIED');
 if(!tokenization||tokenization.kind!=='EXACT_RENDERED_PROMPT'||
    tokenization.truncated===true||
    tokenization.modelDigest!==expected.modelDigest||tokenization.promptDigest!==expected.promptDigest||
    tokenization.model!==expected.model||tokenization.deviceId!==expected.deviceId||
    !Number.isSafeInteger(tokenization.promptTokens)||tokenization.promptTokens<=0)
  return wait('MAX2_CONTEXT_TOKENIZATION_UNVERIFIED');
 return {...evaluateMax2ContextBudget({contextTokens:allocation.observedContextTokens,
  promptTokens:tokenization.promptTokens,outputTokens,overheadTokens,promptBytes,transportLimitBytes}),
  admissionAuthorized:false};
}

// Preflight-only contract. The canonical caller must authenticate both
// observations and pin the rendered template and inference options.
// A successful budget calculation is not an execution authorization.
const MAX_PREFLIGHT_AGE_MS=15000;
const fresh=(at,now)=>Number.isSafeInteger(at)&&at>0&&at<=now&&now-at<=MAX_PREFLIGHT_AGE_MS;
const preflightId=value=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(value);

export function evaluateMax2PreflightContextBudget(input={}){
 const {allocation,tokenization,expected,now}=input;
 if(!expected||!preflightId(expected.preflightId)||!digest(expected.templateDigest)||
    !digest(expected.optionsDigest)||!Number.isSafeInteger(now)||now<=0||
    !Number.isSafeInteger(expected.requestedContextTokens)||expected.requestedContextTokens<=0)
  return wait('MAX2_CONTEXT_PREFLIGHT_IDENTITY_REQUIRED');
 if(!allocation||allocation.phase!=='PREFLIGHT'||allocation.preflightId!==expected.preflightId||
    !fresh(allocation.observedAt,now)||allocation.requestedContextTokens!==expected.requestedContextTokens||
    allocation.observedContextTokens!==expected.requestedContextTokens||
    allocation.optionsDigest!==expected.optionsDigest)
  return wait('MAX2_CONTEXT_PREFLIGHT_ALLOCATION_UNVERIFIED');
 if(!tokenization||tokenization.phase!=='PREFLIGHT'||tokenization.preflightId!==expected.preflightId||
    !fresh(tokenization.observedAt,now)||tokenization.templateDigest!==expected.templateDigest||
    tokenization.optionsDigest!==expected.optionsDigest||
    !Number.isSafeInteger(input.promptBytes)||input.promptBytes<=0||
    tokenization.promptBytes!==input.promptBytes)
  return wait('MAX2_CONTEXT_PREFLIGHT_TOKENIZATION_UNVERIFIED');
 return evaluateMax2ExactContextBudget(input);
}
