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
