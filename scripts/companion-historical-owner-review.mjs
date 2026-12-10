import { pathToFileURL } from 'node:url';

const ENDPOINT='https://meliturgos.adrien-lopezcarreras.workers.dev/api/computer/v1/status';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DEVICE=/^[A-Za-z0-9._:-]{1,128}$/;
const HEX=/^[a-f0-9]{64}$/;
const SCHEMA='via.companion.historical-plan-review.v1';
const CLASS='EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE';
const fail=code=>({ok:false,code});
const stamp=n=>Number.isSafeInteger(n)&&n>0;

// Read-only primary-owner proof. Do not retain response bodies or expose
// credentials, raw plans, prompts, model output or any recovery authority.
export async function readHistoricalOwnerReview({computerId,commandId,ownerPassword,fetchImpl=fetch}={}){
  if(typeof computerId!=='string'||!DEVICE.test(computerId)||typeof commandId!=='string'||!UUID.test(commandId))
    return fail('HISTORICAL_OWNER_REVIEW_ID_INVALID');
  if(typeof ownerPassword!=='string'||!ownerPassword||/[\r\n]/.test(ownerPassword))
    return fail('HISTORICAL_OWNER_REVIEW_AUTH_REQUIRED');
  const url=new URL(ENDPOINT);
  url.searchParams.set('historical_plan_review','1');
  url.searchParams.set('computer_id',computerId);
  url.searchParams.set('command_id',commandId);
  let response,body;
  try{
    response=await fetchImpl(url,{method:'GET',headers:{authorization:'Bearer '+ownerPassword},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)return fail('HISTORICAL_OWNER_REVIEW_HTTP_'+response.status);
    if(!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control')||''))return fail('HISTORICAL_OWNER_REVIEW_CACHE_UNSAFE');
    body=await response.json();
  }catch{return fail('HISTORICAL_OWNER_REVIEW_UNAVAILABLE');}
  if(body?.ok!==true||body.schema!==SCHEMA||body.read_only!==true||body.computer_id!==computerId||body.command_id!==commandId||
    body.status!=='FAILED'||!stamp(body.created_at)||!stamp(body.claimed_at)||!stamp(body.finished_at)||
    body.created_at>body.claimed_at||body.claimed_at>body.finished_at||typeof body.plan_sha256!=='string'||!HEX.test(body.plan_sha256)||
    body.native_quiescence_proven!==false||body.persistent_effects_reviewed!==false||body.reconciliation_authorized!==false||body.replay_fence_installed!==false)
    return fail('HISTORICAL_OWNER_REVIEW_PROOF_INVALID');
  if(body.classification!==CLASS)return fail('HISTORICAL_OWNER_REVIEW_PLAN_UNRECOGNIZED');
  return {ok:true,schema:SCHEMA,read_only:true,computer_id:computerId,command_id:commandId,status:'FAILED',
    created_at:body.created_at,claimed_at:body.claimed_at,finished_at:body.finished_at,plan_sha256:body.plan_sha256,classification:CLASS,
    native_quiescence_proven:false,persistent_effects_reviewed:false,reconciliation_authorized:false,replay_fence_installed:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const report=await readHistoricalOwnerReview({computerId:process.env.MEL_RECONCILE_COMPUTER_ID,commandId:process.env.MEL_RECONCILE_COMMAND_ID,ownerPassword:process.env.MELITURGOS_PASSWORD});
  delete process.env.MELITURGOS_PASSWORD;
  console.log('COMPANION_HISTORICAL_OWNER_REVIEW='+JSON.stringify(report));
  if(!report.ok)process.exitCode=1;
}
