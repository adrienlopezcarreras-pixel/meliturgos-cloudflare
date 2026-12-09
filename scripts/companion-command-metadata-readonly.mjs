import { pathToFileURL } from 'node:url';
const endpoint = 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/computer/v1/status';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const devicePattern = /^[A-Za-z0-9_.-]{1,128}$/;
const statusSet = new Set(['PENDING','RUNNING','SUCCEEDED','FAILED','CANCELLED']);
const fail = code => { throw new Error(code); };
const stamp = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export async function readCommandMetadata({ computerId, commandId, oidc, fetchImpl = fetch }) {
  if (typeof computerId !== 'string' || !devicePattern.test(computerId)) fail('RECONCILE_DEVICE_INVALID');
  if (typeof commandId !== 'string' || !uuid.test(commandId)) fail('RECONCILE_COMMAND_INVALID');
  if (typeof oidc !== 'string' || oidc.split('.').length !== 3) fail('RECONCILE_OIDC_REQUIRED');
  const url = new URL(endpoint);
  url.searchParams.set('computer_id',computerId);
  url.searchParams.set('command_id',commandId);
  let response;
  try {
    response = await fetchImpl(url,{method:'GET',headers:{'x-mel-github-oidc':oidc},redirect:'error',signal:AbortSignal.timeout(15000)});
  } catch { fail('RECONCILE_TRANSPORT_FAILED'); }
  if (!response.ok) fail('RECONCILE_HTTP_'+String(response.status));
  let data;
  try { data = await response.json(); } catch { fail('RECONCILE_RESPONSE_INVALID'); }
  if (data?.ok !== true || data.selected_id !== computerId || !Array.isArray(data.commands) || data.commands.length > 1) fail('RECONCILE_RESPONSE_INVALID');
  const base = {schema:'via.companion.command-metadata.v1',computer_id:computerId,command_id:commandId,read_only:true,native_quiescence_proven:false,reconciliation_authorized:false};
  if (!data.commands.length) return {...base,found:false};
  const row = data.commands[0];
  if (row?.id !== commandId || row.device_id !== computerId || !statusSet.has(row.status)) fail('RECONCILE_ROW_MISMATCH');
  const errorCode = typeof row.error_code === 'string' && /^[A-Z0-9_]{1,100}$/.test(row.error_code) ? row.error_code : null;
  return {...base,found:true,status:row.status,error_code:errorCode,created_at:stamp(row.created_at),claimed_at:stamp(row.claimed_at),finished_at:stamp(row.finished_at),result_present:row.result != null};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await readCommandMetadata({computerId:process.env.MEL_RECONCILE_COMPUTER_ID,commandId:process.env.MEL_RECONCILE_COMMAND_ID,oidc:process.env.MEL_CLOUDFLARE_RELAY_OIDC});
    console.log('COMPANION_COMMAND_METADATA='+JSON.stringify(report));
  } catch (error) {
    const code = /^RECONCILE_[A-Z0-9_]{1,100}$/.test(error?.message) ? error.message : 'RECONCILE_FAILED';
    console.error(code);
    process.exitCode = 1;
  }
}
