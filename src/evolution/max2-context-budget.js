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
    tokenization.modelDigest!==expected.modelDigest||tokenization.promptDigest!==expected.promptDigest||
    tokenization.model!==expected.model||tokenization.deviceId!==expected.deviceId||
    !Number.isSafeInteger(tokenization.promptTokens)||tokenization.promptTokens<=0)
  return wait('MAX2_CONTEXT_TOKENIZATION_UNVERIFIED');
 return {...evaluateMax2ContextBudget({contextTokens:allocation.observedContextTokens,
  promptTokens:tokenization.promptTokens,outputTokens,overheadTokens,promptBytes,transportLimitBytes}),
  admissionAuthorized:false};
}
