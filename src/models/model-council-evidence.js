// Canonical, side-effect-free Model Council proof: used by production release
// and the runtime self-audit supervisor. Never log critiques or source prompts.
const codeOnly = value => {
  const code = String(value ?? '');
  return /^[A-Z][A-Z0-9_:-]{0,95}$/.test(code) ? code : 'PROVIDER_FAILURE_REDACTED';
};
const count = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
const publicModelIdentity = value => {
  const identity = String(value ?? '').trim();
  // Public provider/model IDs are useful for routing diagnostics, but never
  // print arbitrary text obtained from a provider error or request payload.
  return identity.includes('::') && /^[A-Za-z0-9@._:/+-]{1,160}$/.test(identity)
    ? identity : 'MODEL_ID_REDACTED';
};


// All consumers require two independent zero-cost critiques and a real
// synthesis. Failed proofs expose bounded codes and counts, never prompt text.
export function evaluateCouncilReleaseProof(body) {
  const r = body?.result && typeof body.result === 'object' ? body.result : {};
  const critiques = Array.isArray(r.critiques) ? r.critiques : [];
  const identityPairs = critiques.map(c => [
    String(c?.provenance?.provider || '').trim(),
    String(c?.provenance?.model || '').trim(),
  ]);
  const uniquePairs = new Set(identityPairs.filter(pair => pair[0] && pair[1]).map(pair => pair.join('::'))).size;
  const summary = {
    critique_count: critiques.length,
    reported_independent_count: count(r.independent_response_count),
    reported_unique_model_count: count(r.unique_model_count),
    independently_identified_pairs: uniquePairs,
    provider_failure_count: count(r.provider_failure_count),
    failure_codes: (Array.isArray(r.failures) ? r.failures : []).slice(0, 8)
      .map(row => codeOnly(row?.code || row?.error_code)),
    failed_provider_models: (Array.isArray(r.failures) ? r.failures : []).slice(0, 8)
      .map(row => ({
        identity: publicModelIdentity(row?.identity),
        code: codeOnly(row?.code || row?.error_code),
      })),
    successful_provider_models: critiques.slice(0, 8)
      .map(row => publicModelIdentity(row?.identity)),
    rejection_codes: (Array.isArray(r.rejections) ? r.rejections : []).slice(0, 8)
      .map(row => codeOnly(row?.code)),
  };
  const verdict = code => ({ ok: code === 'MEL_COUNCIL_02_VERIFIED', code, summary });
  if (body?.ok !== true || body?.capability !== 'model.council') return verdict('MEL_COUNCIL_02_CAPABILITY_NOT_OK');
  if (r.status !== 'COMPLETE') return verdict('MEL_COUNCIL_02_STATUS_NOT_COMPLETE');
  if (critiques.length < 2) return verdict('MEL_COUNCIL_02_INDEPENDENT_CRITIQUES_MISSING');
  if (critiques.some(c => !c?.identity || !c?.provenance?.provider || !c?.provenance?.model))
    return verdict('MEL_COUNCIL_02_PROVENANCE_MISSING');
  if (summary.reported_independent_count !== critiques.length
      || summary.reported_unique_model_count !== uniquePairs
      || uniquePairs !== critiques.length)
    return verdict('MEL_COUNCIL_02_UNIQUENESS_FAILED');
  if (critiques.some(c => String(c.identity) !==
      String(c.provenance.provider).trim() + '::' + String(c.provenance.model).trim()))
    return verdict('MEL_COUNCIL_02_IDENTITY_PROVENANCE_MISMATCH');
  if (r?.synthesis?.status !== 'COMPLETE' || !String(r?.synthesis?.text || '').trim())
    return verdict('MEL_COUNCIL_02_SYNTHESIS_FAILED');
  for (const c of critiques) {
    if (c?.cost?.allowed !== true || c?.cost?.policy !== 'MEL_ZERO_EURO_V1')
      return verdict('MEL_COUNCIL_02_ZERO_COST_PROOF_FAILED');
  }
  return verdict('MEL_COUNCIL_02_VERIFIED');
}


// HTTP error diagnostics are deliberately narrower than internal audit data.
// Provider-controlled uppercase strings may be secrets. Only reviewed codes
// and bounded arrays cross this boundary, never identities or raw payloads.
const HTTP_COUNCIL_FAILURE_DETAILS = new Set([
 'PROVIDER_FAILED','PROVIDER_POOL_UNAVAILABLE','PROVIDER_TIMEOUT','PROVIDER_ABORTED',
 'PROVIDER_CIRCUIT_OPEN','SCHEDULER_ABORTED','SCHEDULER_DEADLOCK',
 'EMPTY_PROVIDER_RESPONSE','EMPTY_WORKERS_AI_RESPONSE','COUNCIL_EMPTY_SYNTHESIS',
 'AI_PROVIDER_RESPONSE_TOO_LARGE','AI_BINDING_MISSING','WORKERS_AI_BINDING_UNAVAILABLE',
 'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED','WORKERS_AI_NEURON_BUDGET_UNAVAILABLE',
 'WORKERS_AI_METER_MODE_INVALID','WORKERS_AI_METER_CUTOVER_BONUS_UNSUPPORTED',
 'WORKERS_AI_METER_CUTOVER_BLOCKED','WORKERS_AI_METER_SETTLEMENT_UNCONFIRMED',
 'WORKERS_AI_MODEL_REQUIRED',
 'COUNCIL_LOCAL_SUBSTITUTE_REFUSED','COUNCIL_DUPLICATE_PROVIDER_MODEL',
 'AUGMENTIO_PROVIDER_DISABLED','AUGMENTIO_PROVIDER_IDENTITY_CHANGED',
 'COUNCIL_PROVIDER_IDENTITY_CHANGED',
 'ZERO_EURO_PROVENANCE_REQUIRED','ZERO_EURO_ADDED_COST_UNKNOWN',
 'ZERO_EURO_ADDED_COST_NOT_ZERO','ZERO_EURO_AUTHORIZATION_REQUIRED',
 'ZERO_EURO_COST_UNKNOWN','ZERO_EURO_BUDGET_EXCEEDED',
]);
const HTTP_DETAIL_CODES = new Set([
 'COUNCIL_PROVIDER_POOL_UNAVAILABLE','COUNCIL_NO_ELIGIBLE_PROVIDER',
 'COUNCIL_ALL_PROVIDERS_FAILED','COUNCIL_SYNTHESIS_FAILED',
]);
const safeHttpDetail = value => typeof value === 'string' && HTTP_COUNCIL_FAILURE_DETAILS.has(value)
 ? value : 'PROVIDER_FAILURE_REDACTED';
const boundedDetails = (rows, getCode) => Array.isArray(rows)
 ? rows.slice(0,8).map(row=>safeHttpDetail(getCode(row))) : [];
export function councilHttpFailureDetails(error) {
 if(!HTTP_DETAIL_CODES.has(error?.code))return {};
 const failure_codes=boundedDetails(error.failures,row=>row?.code);
 const rejection_codes=boundedDetails(error.rejections,row=>row?.code);
 const diagnostic_codes=boundedDetails(error.diagnostic_codes,code=>code).slice(0,4);
 return {
  ...(failure_codes.length?{failure_codes}:{}),
  ...(rejection_codes.length?{rejection_codes}:{}),
  ...(diagnostic_codes.length?{diagnostic_codes}:{}),
 };
}
// The release reader must not trust an HTTP response merely because the
// server was intended to sanitize it.
export function sanitizeCouncilHttpFailureDetails(body, code) {
 if(!HTTP_DETAIL_CODES.has(code))return {};
 return councilHttpFailureDetails({
  code,
  failures:Array.isArray(body?.failure_codes)?body.failure_codes.slice(0,8).map(code=>({code})):[],
  rejections:Array.isArray(body?.rejection_codes)?body.rejection_codes.slice(0,8).map(code=>({code})):[],
  diagnostic_codes:body?.diagnostic_codes,
 });
}
