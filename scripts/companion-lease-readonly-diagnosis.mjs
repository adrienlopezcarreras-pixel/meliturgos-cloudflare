import {pathToFileURL} from 'node:url';
import {isCompanionQueueState} from '../src/devices/companion-receipt-diagnostics.js';
// Single consistent snapshot. Never select capabilities, raw metadata or command contents.
export const LEASE_SQL=`WITH device AS (
 SELECT id,halted,CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END AS m
 FROM computer_devices WHERE id=?1 AND platform='windows'
), leases AS (
 SELECT mission_id,state,issued_at,expires_at,heartbeat_at
 FROM companion_mission_leases WHERE device_id=?1 AND state IN ('ACTIVE','RELEASING')
)
SELECT d.halted, json_extract(d.m,'$.command_queue_diag.state') AS queue_state,
 json_extract(d.m,'$.command_queue_diag.received_at') AS queue_at,
 (SELECT COUNT(*) FROM leases) AS locked_count,
 l.mission_id,l.state,l.issued_at,l.expires_at,l.heartbeat_at
FROM device d LEFT JOIN leases l ON 1=1 LIMIT 2`;
const fail=code=>({ok:false,code});
const stamp=n=>Number.isSafeInteger(n)&&n>0;
// Read-only probes are used only after the specific D1 SQL error. Never migrate.
const SCHEMA_PROBES=[
 ['connectivity','SELECT 1 AS probe',[]],
 ['device_schema',"SELECT name FROM pragma_table_info('computer_devices') WHERE name IN ('id','platform','halted','metadata')",['id','platform','halted','metadata']],
 ['lease_schema',"SELECT name FROM pragma_table_info('companion_mission_leases') WHERE name IN ('device_id','mission_id','state','issued_at','expires_at','heartbeat_at')",['device_id','mission_id','state','issued_at','expires_at','heartbeat_at']]
];
async function probeSchema(request){
 const probes={};
 for(const [key,sql,expected] of SCHEMA_PROBES){
  try{
   const res=await request(sql,[]);
   if(!res.ok){probes[key]={status:'HTTP_FAILED',http_status:res.status>=300&&res.status<=599?res.status:null};if(key==='connectivity')break;continue;}
   const body=await res.json(),result=body?.result?.[0];
   if(body?.success!==true||result?.success!==true||result.meta?.rows_written!==0||!Array.isArray(result.results)){
    probes[key]={status:'UNPROVEN'};if(key==='connectivity')break;continue;
   }
   if(key==='connectivity'){
    probes[key]={status:result.results.length===1&&result.results[0]?.probe===1?'VERIFIED':'UNPROVEN'};
    if(probes[key].status!=='VERIFIED')break;
   }else{
    const names=result.results.map(x=>x?.name);
    if(names.some(x=>!expected.includes(x))||new Set(names).size!==names.length){probes[key]={status:'UNPROVEN'};continue;}
    const missing=expected.filter(x=>!names.includes(x));
    probes[key]={status:missing.length?'MISSING_EXPECTED_COLUMNS':'VERIFIED',missing};
   }
  }catch{probes[key]={status:'UNAVAILABLE'};if(key==='connectivity')break;}
 }
 return probes;
}

export async function readLeaseDiagnosis({accountId,apiToken,databaseId,deviceId,now=Date.now(),fetchImpl=fetch}={}){
 if(!/^[a-f0-9]{32}$/i.test(accountId||'')||!apiToken||
 !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId||'')||
 !/^[a-zA-Z0-9_-]{1,128}$/.test(deviceId||'')||!stamp(now))return fail('DIAGNOSTIC_INPUT_INVALID');
 try{
  const request=(sql,params)=>fetchImpl('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/d1/database/'+databaseId+'/query',{
   method:'POST',redirect:'error',headers:{authorization:'Bearer '+apiToken,'content-type':'application/json'},
   signal:AbortSignal.timeout(30000),body:JSON.stringify({sql,params})});
  const response=await request(LEASE_SQL,[deviceId]);
  if(!response.ok){
   const http_status=Number.isInteger(response.status)&&response.status>=300&&response.status<=599?response.status:null;
   // Cloudflare error text can contain SQL or account details. Only emit bounded numeric codes.
   let cloudflare_codes=[];
   try{
    const error=await response.json();
    if(Array.isArray(error?.errors))cloudflare_codes=[...new Set(error.errors.slice(0,8).map(x=>x?.code).filter(x=>Number.isSafeInteger(x)&&x>=1&&x<=999999))];
   }catch{}
   return {ok:false,code:'DIAGNOSTIC_HTTP_FAILED',http_status,cloudflare_codes,
    ...(http_status===400&&cloudflare_codes.includes(7500)?{schema_probes:await probeSchema(request)}:{})};
  }
  const body=await response.json(),result=body?.result?.[0];
  if(body?.success!==true||result?.success!==true||result.meta?.rows_written!==0||
   !Array.isArray(result.results)||result.results.length!==1)return fail('DIAGNOSTIC_SNAPSHOT_UNPROVEN');
  const row=result.results[0];
  if(![0,1].includes(row.halted)||![0,1].includes(row.locked_count))return fail('DIAGNOSTIC_SNAPSHOT_INVALID');
  let lease=null;
  if(row.locked_count===1){
   if(!['ACTIVE','RELEASING'].includes(row.state)||typeof row.mission_id!=='string'||!row.mission_id||
    !stamp(row.issued_at)||!stamp(row.expires_at)||!stamp(row.heartbeat_at)||
    row.expires_at<=row.issued_at||row.heartbeat_at<row.issued_at||row.heartbeat_at>row.expires_at)
    return fail('DIAGNOSTIC_LEASE_INVALID');
   lease={mission:/^0[0-6]$/.test(row.mission_id)?row.mission_id:'UNLISTED',state:row.state,
    issued_at:row.issued_at,expires_at:row.expires_at,heartbeat_at:row.heartbeat_at,
    status:row.state==='RELEASING'?'RELEASING_LOCKED':now<row.issued_at||now<row.heartbeat_at?'CLOCK_INVALID_LOCKED':
      now>=row.expires_at?'EXPIRED_LOCKED':now-row.heartbeat_at>35000?'STALE_LOCKED':'ACTIVE_LOCKED'};
  }else if([row.state,row.mission_id,row.issued_at,row.expires_at,row.heartbeat_at].some(x=>x!==null))return fail('DIAGNOSTIC_LEASE_INCONSISTENT');
  const fresh=stamp(row.queue_at)&&row.queue_at<=now&&now-row.queue_at<=20000&&isCompanionQueueState(row.queue_state);
  return {ok:true,schema:'via.companion.lease-diagnosis.v1',observed_at:now,rows_written:0,
   owner_halted:row.halted===1,locked_count:row.locked_count,lease,
   queue_state:fresh?row.queue_state:'UNKNOWN_OR_STALE',native_quiescence_proven:false,reassignment_authorized:false};
 }catch{return fail('DIAGNOSTIC_UNAVAILABLE');}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let proof;
 try{
  const {unstable_readConfig}=await import('wrangler');
  const db=unstable_readConfig({config:'wrangler.jsonc'}).d1_databases?.find(x=>x.binding==='DB')?.database_id;
  proof=await readLeaseDiagnosis({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN,
    databaseId:db,deviceId:process.env.COMPANION_DIAGNOSTIC_DEVICE});
 }catch{proof=fail('DIAGNOSTIC_CONFIG_UNAVAILABLE');}
 console.log('COMPANION_LEASE_DIAGNOSIS='+JSON.stringify(proof));
 if(!proof.ok)process.exitCode=1;
}
