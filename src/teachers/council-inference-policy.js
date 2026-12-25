export const COUNCIL_INFERENCE_POLICY = 'COUNCIL_REMOVED';
export function staleCouncilDeferral(job) {
  return String(job?.result_json?.autonomy_deferral?.phase || '').toLowerCase() === 'council';
}
