import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Only the historical mission identified by #4406 is within scope. The
// SQL never returns prompts, raw command plans/results, device/session IDs
// or owner secrets. This is an inventory, not cryptographic receipt proof.
export const HISTORICAL_MISSION_ID='mel-autonomy-mel-ui-audit-03-e1798038051925-50';
// Mirror the retired runtime's bounded ASCII identifier contract. SQLite
// TEXT affinity can otherwise match a JSON number to a stored command ID;
// embedded NUL can also truncate length/GLOB validation.
const sqlId=expr=>`typeof(${expr})='text' AND length(${expr}) BETWEEN 1 AND 180
 AND instr(${expr},char(0))=0 AND ${expr} NOT GLOB '*[^A-Za-z0-9_.:-]*'`;
export const HISTORICAL_MISSION_SQL=`WITH mission AS (
 SELECT id,status,updated_at,CASE WHEN json_valid(result_json) THEN result_json ELSE '{}' END AS r,
 json_valid(result_json) AS valid FROM dev_jobs WHERE id=? AND requested_by='mel-autonomy'
), journals AS (
 SELECT 'LOCAL' AS kind, CAST(j.key AS INTEGER) AS ordinal,j.type AS receipt_type,j.value AS receipt
 FROM mission,json_each(CASE WHEN json_type(r,'$.max2_local_journal')='array'
 AND json_array_length(r,'$.max2_local_journal')<=32 THEN json_extract(r,'$.max2_local_journal') ELSE '[]' END) j
 UNION ALL
 SELECT 'TEACHER',CAST(j.key AS INTEGER),j.type,j.value
 FROM mission,json_each(CASE WHEN json_type(r,'$.max2_local_teacher_receipts')='array'
 AND json_array_length(r,'$.max2_local_teacher_receipts')<=8 THEN json_extract(r,'$.max2_local_teacher_receipts') ELSE '[]' END) j
), normalized AS (
 SELECT kind,ordinal,CASE WHEN receipt_type='object' THEN receipt ELSE '{}' END AS r FROM journals
), refs AS (
 SELECT kind,ordinal,r,json_extract(r,'$.commandId') AS command_id,
 CASE kind WHEN 'TEACHER' THEN json_extract(r,'$.identity.deviceId') ELSE json_extract(r,'$.deviceId') END AS device_id,
 json_extract(r,'$.sessionId') AS session_id,json_extract(r,'$.deadlineAt') AS deadline
 FROM normalized
), observations AS (
 SELECT refs.kind,refs.ordinal,
 CASE WHEN refs.kind='TEACHER' THEN 'TEACHER' WHEN json_extract(refs.r,'$.nodeId')='max2-plan-1' THEN 'FIRST_PLAN'
 WHEN json_extract(refs.r,'$.nodeId')='max2-plan-2' THEN 'SECOND_PLAN'
 WHEN json_extract(refs.r,'$.nodeId')='max2-implement-1' THEN 'IMPLEMENTATION' ELSE 'OTHER' END AS step,
 CASE WHEN (refs.kind='TEACHER' AND json_extract(refs.r,'$.schema')='mel.max2.local-teacher-receipt/v1'
 AND json_extract(refs.r,'$.identity.jobId')=(SELECT id FROM mission)
 AND json_extract(refs.r,'$.identity.requestId')=json_extract(refs.r,'$.requestId')
 AND ${sqlId("json_extract(refs.r,'$.requestId')")}
 AND ${sqlId("json_extract(refs.r,'$.identity.requestId')")})
 OR (refs.kind='LOCAL' AND json_extract(refs.r,'$.schema')='mel.max2.local-receipt/v1') THEN 1 ELSE 0 END AS schema_match,
 CASE WHEN ${sqlId('refs.command_id')} AND ${sqlId('refs.device_id')} AND ${sqlId('refs.session_id')}
 AND typeof(json_extract(refs.r,'$.planDigest'))='text'
 AND instr(json_extract(refs.r,'$.planDigest'),char(0))=0
 AND length(json_extract(refs.r,'$.planDigest'))=64
 AND json_extract(refs.r,'$.planDigest') NOT GLOB '*[^a-f0-9]*'
 AND (refs.kind='TEACHER' OR (typeof(json_extract(refs.r,'$.operationId'))='text'
 AND instr(json_extract(refs.r,'$.operationId'),char(0))=0
 AND length(json_extract(refs.r,'$.operationId'))=70
 AND substr(json_extract(refs.r,'$.operationId'),1,6)='local-'
 AND substr(json_extract(refs.r,'$.operationId'),7) NOT GLOB '*[^a-f0-9]*'))
 AND typeof(deadline)='integer' AND deadline>0 THEN 1 ELSE 0 END AS shape_match,
 (SELECT count(*) FROM refs AS other WHERE other.command_id=refs.command_id) AS journal_command_count,
 (SELECT count(*) FROM computer_commands c WHERE c.id=refs.command_id) AS command_count,
 CASE WHEN c.id IS NULL THEN 'ABSENT' WHEN c.status IN ('PENDING','CLAIMED','RUNNING','FAILED','SUCCEEDED','CANCELLED')
 THEN c.status ELSE 'UNKNOWN' END AS command_status,
 CASE WHEN c.id IS NOT NULL AND c.device_id=refs.device_id AND c.session_id=refs.session_id THEN 1 ELSE 0 END AS identity_match,
 CASE WHEN c.id IS NOT NULL AND c.created_at>0 AND c.claimed_at>=c.created_at AND c.finished_at>=c.claimed_at
 AND c.finished_at<=refs.deadline AND c.status IN ('FAILED','SUCCEEDED') THEN 1 ELSE 0 END AS terminal_chronology
 FROM refs LEFT JOIN computer_commands c ON c.id=refs.command_id
), slot_keys(kind,id) AS (VALUES
 ('SOURCE_CONTROL','companion-source-control-prevalidation:remote-receipt'),
 ('INFRASTRUCTURE','companion-infrastructure-prevalidation:remote-receipt'),
 ('AI','companion-ai-prevalidation:remote-receipt')
), slot_state AS (
 SELECT k.kind,CASE WHEN s.id IS NULL THEN 'ABSENT' WHEN NOT json_valid(s.state_json) THEN 'INVALID'
 WHEN json_extract(s.state_json,'$.status') IN ('PREPARED','SETTLED') THEN json_extract(s.state_json,'$.status') ELSE 'UNKNOWN' END AS state,
 CASE WHEN s.id IS NOT NULL AND json_valid(s.state_json) THEN CASE
 WHEN EXISTS(SELECT 1 FROM refs WHERE refs.command_id=json_extract(s.state_json,'$.receipt.command_id')
 AND refs.device_id=json_extract(s.state_json,'$.receipt.device_id')) THEN 1 ELSE 0 END ELSE 0 END AS linked
 FROM slot_keys k LEFT JOIN mel_sovereignty_runtime_state s ON s.id=k.id
)
SELECT CASE WHEN mission.status IN ('QUEUED','WAITING_TEACHER','TEACHER_APPROVED','FAILED','CANCELLED','COMPLETED','COMMITTED','READY_FOR_REVIEW') THEN mission.status ELSE 'OTHER' END AS mission_status,
 updated_at,valid,
 CASE WHEN json_type(r,'$.max2_local_journal') IS NULL THEN 0
 WHEN json_type(r,'$.max2_local_journal')='array' THEN json_array_length(r,'$.max2_local_journal') ELSE -1 END AS local_count,
 CASE WHEN json_type(r,'$.max2_local_teacher_receipts') IS NULL THEN 0
 WHEN json_type(r,'$.max2_local_teacher_receipts')='array' THEN json_array_length(r,'$.max2_local_teacher_receipts') ELSE -1 END AS teacher_count,
 CASE WHEN json_type(r,'$.teacher_bridge_history')='array' THEN json_array_length(r,'$.teacher_bridge_history')
 WHEN json_type(r,'$.teacher_bridge_history') IS NULL THEN 0 ELSE -1 END AS teacher_history_count,
 CASE WHEN json_extract(r,'$.bridge_preparation_diagnostic.code')='MAX2_HANDOFF_IMPLEMENTATION_INVALID'
 THEN 'MAX2_HANDOFF_IMPLEMENTATION_INVALID' ELSE 'OTHER_OR_UNRECORDED' END AS stored_handoff_code,
 (SELECT json_group_array(json_object('kind',kind,'ordinal',ordinal,'step',step,'schema_match',schema_match,'shape_match',shape_match,
 'journal_command_count',journal_command_count,'command_count',command_count,'command_status',command_status,'identity_match',identity_match,
 'terminal_chronology',terminal_chronology)) FROM (SELECT * FROM observations ORDER BY kind,ordinal LIMIT 41)) AS receipt_inventory,
 (SELECT json_group_array(json_object('kind',kind,'state',state,'linked',linked)) FROM (SELECT * FROM slot_state ORDER BY kind LIMIT 4)) AS slot_inventory
 FROM mission LIMIT 2`;

const fail=code=>({ok:false,code,replay_safe:false,archive_authorized:false,release_authorized:false});
const count=v=>Number.isSafeInteger(v)&&v>=0;
const bit=v=>v===0||v===1;
const parseArray=value=>{try{const a=JSON.parse(value);return Array.isArray(a)?a:null;}catch{return null;}};
const statuses=['ABSENT','PENDING','CLAIMED','RUNNING','FAILED','SUCCEEDED','CANCELLED','UNKNOWN'];
function project(rows){
 if(!Array.isArray(rows)||rows.length!==1)return fail('HISTORICAL_MISSION_MISSING_OR_AMBIGUOUS');
 const r=rows[0];if(r.valid!==1||!count(r.updated_at)||!count(r.local_count)||r.local_count>32||
 !count(r.teacher_count)||r.teacher_count>8||!count(r.teacher_history_count))return fail('HISTORICAL_JOURNAL_INVALID_OR_UNBOUNDED');
 const receipts=parseArray(r.receipt_inventory),slots=parseArray(r.slot_inventory);
 if(!receipts||receipts.length!==r.local_count+r.teacher_count||!slots||slots.length!==3||
 !['QUEUED','WAITING_TEACHER','TEACHER_APPROVED','FAILED','CANCELLED','COMPLETED','COMMITTED','READY_FOR_REVIEW','OTHER'].includes(r.mission_status)||
 !['MAX2_HANDOFF_IMPLEMENTATION_INVALID','OTHER_OR_UNRECORDED'].includes(r.stored_handoff_code))return fail('HISTORICAL_INVENTORY_INVALID');
 if(receipts.some(v=>!['LOCAL','TEACHER'].includes(v.kind)||!count(v.ordinal)||v.ordinal>=(v.kind==='LOCAL'?r.local_count:r.teacher_count)||
 !['TEACHER','FIRST_PLAN','SECOND_PLAN','IMPLEMENTATION','OTHER'].includes(v.step)||
 ![v.schema_match,v.shape_match,v.identity_match,v.terminal_chronology].every(bit)||
 !count(v.journal_command_count)||!count(v.command_count)||!statuses.includes(v.command_status))||
 new Set(receipts.map(v=>v.kind+':'+v.ordinal)).size!==receipts.length||
 slots.some(s=>!['SOURCE_CONTROL','INFRASTRUCTURE','AI'].includes(s.kind)||!['ABSENT','INVALID','PREPARED','SETTLED','UNKNOWN'].includes(s.state)||!bit(s.linked))||
 new Set(slots.map(s=>s.kind)).size!==3)return fail('HISTORICAL_INVENTORY_INVALID');
 const inventory=receipts.map(v=>({kind:v.kind,ordinal:v.ordinal,step:v.step,status:v.command_status,
  identity_shape_match:v.schema_match===1&&v.shape_match===1&&v.identity_match===1&&v.command_count===1&&v.journal_command_count===1,
  terminal_chronology:v.terminal_chronology===1}));
 return {ok:true,schema:'mel.max2.historical-mission-inventory/v1',mission_id:HISTORICAL_MISSION_ID,
  mission_status:r.mission_status,updated_at:r.updated_at,stored_handoff_code:r.stored_handoff_code,
  teacher_history_count:r.teacher_history_count,receipts:inventory,
  slots:slots.map(s=>({kind:s.kind,state:s.state,linked_to_journal:s.linked===1})),
  cryptographic_receipts_verified:false,complete_reconciliation:false,snapshot_only:true,
  replay_safe:false,archive_authorized:false,release_authorized:false};
}
export async function readHistoricalMax2Mission({accountId,apiToken,databaseId,fetchImpl=fetch}={}){
 if(!/^[a-f0-9]{32}$/i.test(accountId||'')||!/^[-A-Za-z0-9._~+\/]+=*$/.test(apiToken||'')||
 !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId||''))return fail('DEDICATED_D1_READ_ACCESS_REQUIRED');
 try{
  const response=await fetchImpl('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/d1/database/'+databaseId+'/query',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+apiToken,'content-type':'application/json'},
   body:JSON.stringify({sql:HISTORICAL_MISSION_SQL,params:[HISTORICAL_MISSION_ID]})
  });
  if(!response.ok)return fail(response.status===401||response.status===403?'D1_READ_ACCESS_DENIED':'D1_READ_FAILED');
  const body=await response.json(),r=body?.result?.[0];
  if(body?.success!==true||body.result.length!==1||r?.success!==true||r.meta?.rows_written!==0||r.meta?.changed_db===true)return fail('D1_READ_ONLY_UNPROVEN');
  return {...project(r.results),rows_written:0};
 }catch{return fail('D1_READ_TRANSPORT_OR_RESPONSE_FAILED');}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let proof;
 try{
  if(process.argv.length!==2)throw Error('invalid args');
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const bindings=config.d1_databases?.filter(b=>b.binding==='DB')||[];
  proof=await readHistoricalMax2Mission({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,
   apiToken:process.env.MAX2_CLOUDFLARE_READONLY_TOKEN,databaseId:bindings.length===1?bindings[0].database_id:null});
 }catch{proof=fail('HISTORICAL_DIAGNOSTIC_CONFIGURATION_INVALID');}
 console.log(JSON.stringify(proof));if(!proof.ok)process.exitCode=1;
}
