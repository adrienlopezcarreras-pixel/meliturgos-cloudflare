import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readMax2CutoverEvidence,ACTIVE_MISSION_SQL,CLAIM_SQL} from '../scripts/read-max2-cutover-evidence.mjs';
const sha='a'.repeat(40),version='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const base={accountId:'a'.repeat(32),apiToken:'fixture',databaseId:version};
function transport({phase='SHARED_READY',writes=0,changed=false,absent=false,ownerChanged=false,paused=false,approvedSha=sha,uninitialized=false,receiptCount=0,partialSchema=false,stateChanged=false,openCount=0,unresolvedCount=0,activeMissionRows=[],missionChanged=false,missionPayloadChanged=false,leaseState='ACTIVE',leaseExpiry=200000,maintenanceState='CLEAR',maintenanceRawStatus=null,maintenanceExpiry=300000,budgetState='OBSERVED',budgetRow={day:'2026-12-05',neurons:100,calls:2,refused:0},workerCap=null,workerCapType='plain_text',checkpointState='ABSENT',checkpointRow={status:'STARTED',metadata_json:JSON.stringify({job_id:'job-1',step:'IMPLEMENT',status:'STARTED',started_at:90000,attempts:2}),last_seen:90001},runtimeChanged=false,receiptSlotRows=[],receiptSlotTable=true,receiptSlotsChanged=false,aiReceiptRaw=null,aiCommandRow=null}={}){
 let versionReads=0,stateReads=0,ownerReads=0,missionReads=0,leaseReads=0,maintenanceReads=0,budgetReads=0,checkpointReads=0,slotReads=0;
 return async(url,init)=>{
  if(url.endsWith('/deployments')){assert.equal(init.method,'GET');versionReads++;return Response.json({success:true,result:{deployments:[{versions:[{version_id:changed&&versionReads>2?'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb':version,percentage:100}]}]}});}
  if(url.endsWith('/launch-readiness')){assert.equal(init.method,'GET');return Response.json({ok:true,status:'NO_GO',candidate_sha:sha,proof_source:'internal-exact-sha-cache'});}
  if(url.endsWith('/versions/'+version)){assert.equal(init.method,'GET');return Response.json({success:true,result:{id:version,resources:{bindings:workerCap===null?[]:[{name:'MEL_AI_DAILY_NEURON_CAP',type:workerCapType,text:String(workerCap)}]}}});}
  assert.ok(url.endsWith('/query'));const {sql}=JSON.parse(init.body);assert.match(sql,/^(SELECT|WITH control)/);
  let rows;
  if(sql.includes("name='mel_sovereignty_runtime_state'"))rows=receiptSlotTable?[{name:'mel_sovereignty_runtime_state'}]:[];
  else if(sql.includes("WHERE id='companion-ai-prevalidation:remote-receipt'"))rows=aiReceiptRaw===null?[]:[{state_json:aiReceiptRaw}];
  else if(sql.includes('FROM computer_commands WHERE id=? AND device_id=?'))rows=aiCommandRow===null?[]:[aiCommandRow];
  else if(sql.includes('FROM mel_sovereignty_runtime_state WHERE id IN')){slotReads++;rows=receiptSlotsChanged&&slotReads>1?[]:receiptSlotRows;}
  else if(sql.includes('sqlite_master')&&!sql.includes("name='mel_ai_neuron_budget'"))rows=absent?[]:partialSchema?[{name:'mel_neuron_meter_cutover'}]:[{name:'mel_neuron_legacy_inflight'},{name:'mel_neuron_meter_cutover'}];
  else if(sql.includes('AS receipt_count'))rows=[{receipt_count:receiptCount}];
  else if(sql.includes('WITH control')){ownerReads++;rows=[{pause_class:paused?'OWNER_CONTROL':'RUNNING',paused:paused?1:0,max_autonomy:paused?0:1,max_remembered:1,owner_control_version:ownerChanged&&ownerReads>1?2:1,control_version:1,launch_approved_sha:approvedSha}];}
  else if(sql.includes('FROM capability_stress_runs'))rows=[{completed_at:123,tool:'work.status',outcome:'WORK_DAG_NOT_FOUND'}];
  else if(sql.includes('FROM dev_jobs WHERE id=(')){missionReads++;rows=activeMissionRows.length&&missionReads>1&&missionChanged?[{...activeMissionRows[0],updated_at:activeMissionRows[0].updated_at+1}]:activeMissionRows.length&&missionReads>1&&missionPayloadChanged?[{...activeMissionRows[0],result_json:'{\"payload_changed\":true}'}]:activeMissionRows;}
  else if(sql.includes("bridge_id='runtime-lease:autonomy-heartbeat'")){leaseReads++;rows=leaseState==='ABSENT'?[]:[{status:leaseState==='RELEASED'?'RELEASED':'LEASED:fixture',last_seen:runtimeChanged&&leaseReads>1?leaseExpiry+1:leaseExpiry,observed_now:100000}];}
  else if(sql.includes("bridge_id='mel-global-maintenance-fence'")){maintenanceReads++;const state=runtimeChanged&&maintenanceReads>1?'IN_PROGRESS':maintenanceState;rows=maintenanceRawStatus!==null?[{status:maintenanceRawStatus,metadata_json:JSON.stringify({lease_id:'fixture',expires_at:maintenanceExpiry}),observed_now:100000}]:state==='CLEAR'? [{status:'RUNNING',metadata_json:'{}',observed_now:100000}]:state==='UNVERIFIED'?[{status:'PAUSED',metadata_json:'{}',observed_now:100000}]:[{status:'PAUSED',metadata_json:JSON.stringify({lease_id:'fixture',expires_at:maintenanceExpiry}),observed_now:100000}];}
  else if(sql.includes("name='mel_ai_neuron_budget'")){rows=budgetState==='SCHEMA_ABSENT'?[]:[{name:'mel_ai_neuron_budget'}];}
  else if(sql.includes("bridge_id='runtime-watchdog:max-progress'"))rows=[];
  else if(sql.includes("bridge_id='runtime-checkpoint:autonomy'")){checkpointReads++;rows=checkpointState==='ABSENT'?[]:[{...checkpointRow,...(runtimeChanged&&checkpointReads>1?{last_seen:checkpointRow.last_seen+1}:{})}];}
  else if(sql.includes('FROM mel_ai_neuron_budget WHERE day=')){budgetReads++;rows=budgetState==='NO_ROW'?[]:[{...budgetRow,...(runtimeChanged&&budgetReads>1?{neurons:budgetRow.neurons+1}:{})}];}
  else{stateReads++;rows=uninitialized?[]:[{phase,revision:stateChanged&&stateReads>1?4:3,worker_sha:sha,open_count:openCount,unresolved_count:unresolvedCount}];}
  return Response.json({success:true,result:[{success:true,meta:{rows_written:writes},results:rows}]});
 };
}
test('read-only cutover report never grants activation even at shared-ready',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport()});
 assert.equal(p.ok,true);assert.equal(p.cutover.phase,'SHARED_READY');assert.equal(p.activation_authorized,false);assert.equal(p.rows_written,0);
 assert.deepEqual(p.last_completed_stress,{state:'OBSERVED',completed_at:123,tools:{'work.status':'WORK_DAG_NOT_FOUND'}});
 assert.ok(p.blockers.includes('INDEPENDENT_OLD_WORKER_DRAIN_PROOF_REQUIRED'));
});
test('read-only cutover report identifies absent schema without creating it',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({absent:true})});
 assert.equal(p.ok,true);assert.equal(p.cutover.phase,'SCHEMA_ABSENT');assert.equal(p.activation_authorized,false);
});
test('read-only cutover report refuses changing deployment or nonzero writes',async()=>{
 for(const opts of [{changed:true},{writes:1}]){
  const p=await readMax2CutoverEvidence({...base,fetchImpl:transport(opts)});
  assert.equal(p.ok,false);assert.equal(p.activation_authorized,false);
 }
});

test('cutover diagnostic refuses a change of owner revision during observation',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({ownerChanged:true})});
 assert.equal(p.ok,false);assert.equal(p.code,'CUTOVER_OWNER_CONTROL_CHANGED');assert.equal(p.activation_authorized,false);
});
test('cutover diagnostic preserves owner stop and exact-SHA approval blockers',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({paused:true,approvedSha:'b'.repeat(40)})});
 assert.equal(p.ok,true);assert.equal(p.owner_control.paused,true);assert.equal(p.activation_authorized,false);
 assert.ok(p.blockers.includes('OWNER_CONTROL_NOT_RUNNING'));assert.ok(p.blockers.includes('OWNER_EXACT_SHA_APPROVAL_UNPROVEN'));
});

 test('cutover workflow uses a dedicated read-only credential and checks both actors',()=>{
 const w=readFileSync(new URL('../.github/workflows/max2-cutover-readonly-evidence.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const s=readFileSync(new URL('../scripts/read-max2-cutover-evidence.mjs',import.meta.url),'utf8');
 assert.match(w,/permissions:\n  contents: read/);
 assert.equal((w.match(/github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/g)||[]).length,2);
 assert.equal((w.match(/ref: \$\{\{ github\.sha \}\}/g)||[]).length,2);
 assert.match(w,/MAX2_CLOUDFLARE_READONLY_TOKEN: \$\{\{ secrets\.MAX2_CLOUDFLARE_READONLY_TOKEN \}\}/);
 assert.match(w,/if \[ -z "\$MAX2_CLOUDFLARE_READONLY_TOKEN" \]; then/);
 assert.doesNotMatch(w,/secrets\.CLOUDFLARE_API_TOKEN|contents: write/);
 assert.match(s,/apiToken:process\.env\.MAX2_CLOUDFLARE_READONLY_TOKEN/);
 assert.doesNotMatch(s,/process\.env\.CLOUDFLARE_API_TOKEN/);
 });
 test('missing dedicated read access fails before network observation',async()=>{
 const p=await readMax2CutoverEvidence({...base,apiToken:'',fetchImpl:()=>assert.fail('unexpected network request')});
 assert.equal(p.code,'CUTOVER_READ_ACCESS_UNAVAILABLE');assert.equal(p.activation_authorized,false);
 });


test('workflow exposes explicit LOCAL_ONLY without weakening read-only authorization',()=>{
 const w=readFileSync(new URL('../.github/workflows/max2-cutover-readonly-evidence.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.match(w,/diagnostic_policy:\n[\s\S]*?type: choice\n[\s\S]*?default: METERED_CLOUD\n[\s\S]*?- LOCAL_ONLY/);
 assert.ok(w.includes('MAX2_DIAGNOSTIC_POLICY: ${{ inputs.diagnostic_policy }}'));
 assert.ok(w.includes('case "$MAX2_DIAGNOSTIC_POLICY" in'));
 assert.ok(w.includes('METERED_CLOUD) args=() ;;'));
 assert.ok(w.includes('LOCAL_ONLY) args=(--local-only) ;;'));
 assert.ok(w.includes('"code":"CUTOVER_DIAGNOSTIC_POLICY_INVALID"'));
 assert.ok(w.includes('node scripts/read-max2-cutover-evidence.mjs "${args[@]}"'));
 assert.equal((w.match(/github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/g)||[]).length,2);
 assert.doesNotMatch(w,/contents: write|secrets\.CLOUDFLARE_API_TOKEN/);
});

test('uninitialized cutover requires an empty receipt registry',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({uninitialized:true})});
 assert.equal(p.ok,true);assert.equal(p.cutover.phase,'NOT_INITIALIZED');assert.equal(p.activation_authorized,false);
 for(const [receiptCount,code] of [[1,'CUTOVER_ORPHAN_RECEIPTS'],[10,'CUTOVER_ORPHAN_RECEIPTS'],[-1,'CUTOVER_STATE_INVALID'],['0','CUTOVER_STATE_INVALID']]){
  const rejected=await readMax2CutoverEvidence({...base,fetchImpl:transport({uninitialized:true,receiptCount})});
  assert.equal(rejected.ok,false);assert.equal(rejected.code,code);assert.equal(rejected.activation_authorized,false);
 }
});
test('partial cutover schema fails closed',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({partialSchema:true})});
 assert.equal(p.ok,false);assert.equal(p.code,'CUTOVER_SCHEMA_INCOMPLETE');assert.equal(p.activation_authorized,false);
});
test('cutover state revision changes invalidate the observation',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({stateChanged:true})});
 assert.equal(p.ok,false);assert.equal(p.code,'CUTOVER_OBSERVATION_CHANGED');assert.equal(p.activation_authorized,false);
});
test('pending and unresolved receipts remain explicit blockers',async()=>{
 for(const counts of [{openCount:2},{unresolvedCount:1}]){
  const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({...counts,phase:'DRAINING'})});
  assert.equal(p.ok,true);assert.ok(p.blockers.includes('UNRESOLVED_TRACKED_CALLS'));assert.ok(p.blockers.includes('TRACKED_DRAIN_NOT_COMPLETE'));assert.equal(p.activation_authorized,false);
 }
});


test('PR contract checks exact head without credentials or live observation',()=>{
 const w=readFileSync(new URL('../.github/workflows/max2-cutover-readonly-evidence.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.match(w,/^  pull_request:/m);
 const job=w.split('  pr-contract:\n')[1].split('  contract:\n')[0];
 assert.ok(job.includes("github.event_name == 'pull_request'"));
 assert.ok(job.includes('github.event.pull_request.head.sha'));
 assert.ok(job.includes('node --test tests/max2-cutover-readonly-evidence.test.mjs'));
 assert.doesNotMatch(job,/secrets\.|npm ci|read-max2-cutover-evidence\.mjs/);
 assert.equal((w.match(/github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/g)||[]).length,2);
});

test('read-only report validates bridge handoff shape but never exposes the stored package',async()=>{
 const requestId='teacher-request-01',candidateSha='b'.repeat(40);
 const result_json={
  private_goal:'PRIVATE_GOAL',
  mentor_proposal_checkpoint:{mentor:{selected:{text:'PRIVATE_PLAN_TEXT'}}},
  teacher_bridge:{status:'ANSWERED',request:{request_id:requestId,candidate:{branch:'candidate/mel-clean-autonomy'}},review:{request_id:requestId,verdict:'APPROVE_PLAN',development_allowed:true}},
  implementation_proposal:{status:'READY',schema:'mel.approved-implementation-proposal',version:2,teacher_request_id:requestId,
   candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:candidateSha,production_touched:false,candidate_write_performed:false,
   inspected_files:[{path:'src/source.js',sha:'c'.repeat(40)}]},
  bridge_preparation:{status:'READY',schema:'mel.dev-bridge-package',version:1,teacher_request_id:requestId,
   candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:candidateSha,source_files:['src/source.js'],
   files:['src/worker.js'],tests:['MAX2 regression'],production_deploy_allowed:false,human_release_approval_required:true,
   mentor:{selected:{text:'PRIVATE_BRIDGE_TEXT'}}}
 };
 const activeMissionRows=[{id:'mel-autonomy-mel-founder-01-demo',created_at:100,updated_at:120,status:'TEACHER_APPROVED',
  requested_by:'mel-autonomy',candidate_branch:'candidate/mel-clean-autonomy',goal:'PRIVATE_GOAL',result_json:JSON.stringify(result_json),
  files_json:JSON.stringify([{path:'src/worker.js',content:'PRIVATE_SOURCE_TEXT'}]),
  tests_json:JSON.stringify([{name:'MAX2 regression',command:'node --test tests/example.test.mjs'}])}];
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows})});
 assert.equal(p.ok,true);
 assert.deepEqual(p.active_mission,{id:'mel-autonomy-mel-founder-01-demo',status:'TEACHER_APPROVED',created_at:100,updated_at:120,
  candidate_branch_is_canonical:true,handoff_contract:{state:'SHAPE_VALIDATED',file_count:1,test_count:1,
   candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:candidateSha,lab_only:true,production_readiness:false},
  handoff_payload_digest:p.active_mission.handoff_payload_digest});
 assert.match(p.active_mission.handoff_payload_digest,/^[a-f0-9]{64}$/);
 assert.equal(p.rows_written,0);assert.equal(p.activation_authorized,false);
 assert.doesNotMatch(JSON.stringify(p),/PRIVATE_GOAL|PRIVATE_PLAN_TEXT|PRIVATE_BRIDGE_TEXT|PRIVATE_SOURCE_TEXT|goal|result_json|files_json|tests_json/);
 // The same verified handoff can be eligible for a LOCAL_ONLY preflight even
 // with zero remaining Cloudflare budget; this is not a local execution proof.
 for(const opts of [{budgetRow:{day:'2026-12-05',neurons:9000,calls:9,refused:5}},{budgetState:'SCHEMA_ABSENT'}]){
  const q=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows,...opts})});
  assert.equal(q.ok,true);
  assert.equal(q.policy_views.cloud.cloud_budget_applicable,true);
  assert.equal(q.policy_views.cloud.admission_preflight.kind,'WAIT');
  assert.deepEqual(q.policy_views.cloud.blockers,q.blockers);
  assert.equal(q.policy_views.local_only.cloud_budget_applicable,false);
  assert.deepEqual(q.policy_views.local_only.blockers,[]);
  assert.equal(q.policy_views.local_only.local_runtime_verified,false);
  const local=q.policy_views.local_only.admission_preflight;
  assert.equal(local.kind,'MAX2_ADMISSION_PREFLIGHT_VALIDATED');
  assert.equal(local.budgetDay,null);
  assert.equal(local.providerInvocationAllowed,false);
  assert.equal(local.activationAuthorized,false);
  assert.equal(local.productionReadiness,false);
  assert.equal(q.rows_written,0);
 }
});
test('LOCAL_ONLY diagnostic preserves non-cloud blockers even when the quota is exhausted',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({paused:true,approvedSha:'b'.repeat(40),leaseState:'RELEASED',unresolvedCount:1,budgetRow:{day:'2026-12-05',neurons:9000,calls:9,refused:5}})});
 assert.equal(p.ok,true);
 assert.ok(p.policy_views.cloud.blockers.includes('BACKGROUND_NEURON_SHARE_EXHAUSTED'));
 assert.ok(!p.policy_views.local_only.blockers.includes('BACKGROUND_NEURON_SHARE_EXHAUSTED'));
 for(const code of ['OWNER_CONTROL_NOT_RUNNING','OWNER_EXACT_SHA_APPROVAL_UNPROVEN','AUTONOMY_RUNTIME_LEASE_NOT_ACTIVE','UNRESOLVED_TRACKED_CALLS'])assert.ok(p.policy_views.local_only.blockers.includes(code));
 assert.equal(p.policy_views.local_only.admission_preflight.kind,'WAIT');
 assert.equal(p.policy_views.local_only.admission_preflight.providerInvocationAllowed,false);
 assert.equal(p.policy_views.local_only.admission_preflight.activationAuthorized,false);
});
test('read-only mission handoff diagnostic fails closed on malformed stored JSON without exposing it',async()=>{
 const activeMissionRows=[{id:'job-malformed',created_at:100,updated_at:120,status:'TEACHER_APPROVED',
  requested_by:'mel-autonomy',candidate_branch:'candidate/mel-clean-autonomy',result_json:'PRIVATE_MALFORMED_PACKAGE',
  files_json:'[]',tests_json:'[]'}];
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows})});
 assert.equal(p.ok,true);
 assert.deepEqual(p.active_mission.handoff_contract,{state:'NOT_READY',code:'MAX2_HANDOFF_STORED_JSON_INVALID',lab_only:true,production_readiness:false});
 assert.doesNotMatch(JSON.stringify(p),/PRIVATE_MALFORMED_PACKAGE/);
});
test('canonical mission absence is reported as null and a changing mission invalidates observation',async()=>{
 const absent=await readMax2CutoverEvidence({...base,fetchImpl:transport()});
 assert.equal(absent.ok,true);assert.equal(absent.active_mission,null);
 const changing=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows:[{id:'job-1',created_at:100,updated_at:120,status:'PLANNING',requested_by:'mel-autonomy',candidate_branch:'candidate/mel-clean-autonomy'}],missionChanged:true})});
 assert.equal(changing.ok,false);assert.equal(changing.code,'CUTOVER_MISSION_CHANGED');assert.equal(changing.activation_authorized,false);
});
test('canonical mission double-read detects payload drift even when job revision is unchanged',async()=>{
 const activeMissionRows=[{id:'job-payload-drift',created_at:100,updated_at:120,status:'PLANNING',requested_by:'mel-autonomy',
  candidate_branch:'candidate/mel-clean-autonomy',result_json:'{}',files_json:'[]',tests_json:'[]'}];
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows,missionPayloadChanged:true})});
 assert.equal(p.ok,false);assert.equal(p.code,'CUTOVER_MISSION_CHANGED');assert.equal(p.activation_authorized,false);
});
test('canonical mission diagnostic rejects unexpected identity and status',async()=>{
 for(const patch of [{id:'invalid mission id'},{status:'UNKNOWN_STATE'},{updated_at:-1}]){
  const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows:[{id:'job-1',created_at:100,updated_at:120,status:'PLANNING',requested_by:'mel-autonomy',candidate_branch:'candidate/mel-clean-autonomy',...patch}]})});
  assert.equal(p.ok,false);assert.equal(p.code,'MAX2_MISSION_INVALID');assert.equal(p.activation_authorized,false);
 }
});
test('canonical mission SQL reuses the runtime single-flight selector and is read-only',()=>{
 assert.ok(ACTIVE_MISSION_SQL.startsWith('SELECT id,created_at,updated_at,status,requested_by,candidate_branch,result_json,files_json,tests_json'));
 assert.ok(ACTIVE_MISSION_SQL.includes('FROM dev_jobs WHERE id=('));
 assert.ok(ACTIVE_MISSION_SQL.includes('result_json,files_json,tests_json'));
 assert.doesNotMatch(ACTIVE_MISSION_SQL,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|ATTACH|REPLACE|PRAGMA)\b|;/i);
});

test('runbook documents canonical mission evidence and non-authorization boundary',()=>{
 const d=readFileSync(new URL('../docs/MAX2-READONLY-OBSERVATION-RUNBOOK.md',import.meta.url),'utf8');
 assert.match(d,/active_mission/);
 assert.match(d,/sélecteur single-flight du runtime/);
 assert.match(d,/ne prouve pas que la file entière est vide/);
 assert.match(d,/n'admet, ne réserve, ne démarre et ne modifie aucune mission/);
 assert.match(d,/n'autorise ni MAX2, ni la migration du compteur partagé/);
});

test('runtime read-only report includes heartbeat lease, maintenance fence and shared neuron budget',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport()});
 assert.equal(p.ok,true);
 assert.deepEqual(p.runtime_state.lease,{state:'ACTIVE',expires_at:200000});
 assert.deepEqual(p.runtime_state.maintenance,{state:'CLEAR'});
 assert.equal(p.runtime_state.budget.state,'OBSERVED');
 assert.equal(p.runtime_state.budget.neurons,100);
 assert.equal(p.runtime_state.budget.default_background_cap,5400);
 assert.equal(p.activation_authorized,false);
});
test('runtime evidence blocks on absent or expired lease, active maintenance and unknown budget',async()=>{
 const absentLease=await readMax2CutoverEvidence({...base,fetchImpl:transport({leaseState:'ABSENT'})});
 assert.ok(absentLease.blockers.includes('AUTONOMY_RUNTIME_LEASE_NOT_ACTIVE'));
 const expiredLease=await readMax2CutoverEvidence({...base,fetchImpl:transport({leaseExpiry:50000})});
 assert.equal(expiredLease.runtime_state.lease.state,'EXPIRED');
 assert.ok(expiredLease.blockers.includes('AUTONOMY_RUNTIME_LEASE_NOT_ACTIVE'));
 const pausedMaintenance=await readMax2CutoverEvidence({...base,fetchImpl:transport({maintenanceState:'IN_PROGRESS'})});
 assert.ok(pausedMaintenance.blockers.includes('MAINTENANCE_FENCE_NOT_CLEAR'));
 const unknownBudget=await readMax2CutoverEvidence({...base,fetchImpl:transport({budgetState:'SCHEMA_ABSENT'})});
 assert.ok(unknownBudget.blockers.includes('NEURON_BUDGET_NOT_OBSERVED'));
 assert.equal(unknownBudget.runtime_state.budget.state,'SCHEMA_ABSENT');
});
test('expired maintenance remains a recovery blocker and no-row budget is not invented as zero',async()=>{
 const expired=await readMax2CutoverEvidence({...base,fetchImpl:transport({maintenanceState:'EXPIRED',maintenanceExpiry:50000})});
 assert.equal(expired.runtime_state.maintenance.state,'EXPIRED_REQUIRES_RECOVERY');
 assert.ok(expired.blockers.includes('MAINTENANCE_FENCE_NOT_CLEAR'));
 const noRow=await readMax2CutoverEvidence({...base,fetchImpl:transport({budgetState:'NO_ROW'})});
 assert.equal(noRow.runtime_state.budget.state,'NO_TODAY_ROW');
 assert.ok(noRow.blockers.includes('NEURON_BUDGET_NOT_OBSERVED'));
});
test('budget and runtime evidence changes invalidate the double-read snapshot',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({runtimeChanged:true})});
 assert.equal(p.ok,false);assert.equal(p.code,'CUTOVER_RUNTIME_STATE_CHANGED');
 assert.equal(p.activation_authorized,false);
});

test('read-only report always exposes a non-authorizing MAX2 admission preflight',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({})});
 assert.equal(p.ok,true);
 assert.equal(p.admission_preflight.providerInvocationAllowed,false);
 assert.equal(p.admission_preflight.activationAuthorized,false);
 assert.equal(p.admission_preflight.productionReadiness,false);
 assert.equal(p.admission_preflight.kind,'WAIT');
});
test('runtime cap is read from the exact 100-percent deployed version, not the default estimate',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({workerCap:12000,budgetRow:{day:'2026-12-05',neurons:6000,calls:8,refused:0}})});
 assert.equal(p.ok,true);
 assert.equal(p.runtime_state.budget.runtime_cap_verified,true);
 assert.equal(p.runtime_state.budget.cap_source,'WORKER_VERSION_PLAIN_TEXT');
 assert.equal(p.runtime_state.budget.worker_version_id,version);
 assert.equal(p.runtime_state.budget.effective_daily_cap,12000);
 assert.equal(p.runtime_state.budget.effective_cap,7200);
 assert.equal(p.runtime_state.budget.above_default_background_share,true);
 assert.equal(p.runtime_state.budget.above_effective_background_cap,false);
 assert.ok(!p.blockers.includes('BACKGROUND_NEURON_SHARE_EXHAUSTED'));
});
test('secret or unreadable Worker cap binding fails closed without exposing binding data',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({workerCap:12000,workerCapType:'secret_text'})});
 assert.equal(p.ok,false);
 assert.equal(p.code,'EFFECTIVE_BACKGROUND_CAP_UNVERIFIED');
 assert.doesNotMatch(JSON.stringify(p),/12000|MEL_AI_DAILY_NEURON_CAP/);
});
test('explicit LOCAL_ONLY observation never reads cloud cap or neuron tables',async()=>{
 const fetchImpl=transport({workerCap:12000,workerCapType:'secret_text',budgetState:'SCHEMA_ABSENT'});
 const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:(url,init)=>{
  if(url.endsWith('/versions/'+version))assert.fail('cloud quota binding read in LOCAL_ONLY');
  if(url.endsWith('/query'))assert.doesNotMatch(JSON.parse(init.body).sql,/mel_ai_neuron_budget/);
  return fetchImpl(url,init);
 }});
 assert.equal(p.ok,true);assert.equal(p.diagnostic_policy,'LOCAL_ONLY');
 assert.deepEqual(p.runtime_state.budget,{state:'NOT_OBSERVED_LOCAL_ONLY'});
 assert.equal(p.policy_views.cloud.admission_preflight.kind,'WAIT');
 assert.ok(p.policy_views.cloud.blockers.includes('NEURON_BUDGET_NOT_OBSERVED'));
 assert.ok(!p.policy_views.local_only.blockers.includes('NEURON_BUDGET_NOT_OBSERVED'));
 assert.equal(p.policy_views.local_only.local_runtime_verified,false);
 assert.equal(p.policy_views.local_only.admission_preflight.providerInvocationAllowed,false);
 assert.equal(p.activation_authorized,false);assert.equal(p.rows_written,0);
});
test('explicit LOCAL_ONLY observation still rejects changed common state, writes and unknown policy',async()=>{
 for(const opts of [{runtimeChanged:true},{ownerChanged:true},{changed:true},{writes:1}]){
  const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport(opts)});
  assert.equal(p.ok,false);assert.equal(p.activation_authorized,false);
 }
 const invalid=await readMax2CutoverEvidence({...base,executionPolicy:'UNKNOWN',fetchImpl:()=>assert.fail('network on invalid policy')});
 assert.equal(invalid.code,'CUTOVER_DIAGNOSTIC_POLICY_INVALID');
});
test('runtime report preserves measured fractional neurons and exposes exhausted background share',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({budgetRow:{day:'2026-12-05',neurons:5767.005075,calls:17,refused:130}})});
 assert.equal(p.ok,true);assert.equal(p.runtime_state.budget.neurons,5767.005075);
 assert.equal(p.runtime_state.budget.above_default_background_share,true);
 assert.ok(p.blockers.includes('BACKGROUND_NEURON_SHARE_EXHAUSTED'));
});
test('runbook documents lease, maintenance and non-mutating budget observations',()=>{
 const d=readFileSync(new URL('../docs/MAX2-READONLY-OBSERVATION-RUNBOOK.md',import.meta.url),'utf8');
 assert.match(d,/runtime-lease:autonomy-heartbeat/);
 assert.match(d,/mel-global-maintenance-fence/);
 assert.match(d,/SELECT` directs/);
 assert.ok(d.includes('ne pas appeler `readNeuronBudget()`'));
 assert.match(d,/surcharge de configuration runtime/);
});

test('runtime report exposes the canonical unfinished checkpoint without resuming it',async()=>{
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({checkpointState:'STARTED'})});
 assert.equal(p.ok,true);
 assert.deepEqual(p.runtime_state.checkpoint,{state:'STARTED',job_id:'job-1',step:'IMPLEMENT',attempts:2,last_seen:90001});
 assert.ok(p.blockers.includes('AUTONOMY_CHECKPOINT_REQUIRES_RESUME_RECONCILIATION'));
 assert.equal(p.activation_authorized,false);
});
test('completed checkpoint is distinguished from absent or interrupted work',async()=>{
 const done={status:'DONE',metadata_json:JSON.stringify({job_id:'job-2',step:'QUALIFY',status:'DONE',started_at:100,attempts:1,done_at:150}),last_seen:151};
 const p=await readMax2CutoverEvidence({...base,fetchImpl:transport({checkpointState:'DONE',checkpointRow:done})});
 assert.equal(p.ok,true);assert.equal(p.runtime_state.checkpoint.state,'DONE');
 assert.equal(p.runtime_state.checkpoint.done_at,150);
 assert.ok(!p.blockers.includes('AUTONOMY_CHECKPOINT_REQUIRES_RESUME_RECONCILIATION'));
 const absent=await readMax2CutoverEvidence({...base,fetchImpl:transport({checkpointState:'ABSENT'})});
 assert.equal(absent.ok,true);assert.equal(absent.runtime_state.checkpoint.state,'ABSENT');
});
test('malformed checkpoints and checkpoint changes fail closed',async()=>{
 const bad={status:'STARTED',metadata_json:'{"job_id":"private"}',last_seen:10};
 const invalid=await readMax2CutoverEvidence({...base,fetchImpl:transport({checkpointState:'STARTED',checkpointRow:bad})});
 assert.equal(invalid.ok,false);assert.equal(invalid.code,'MAX2_CHECKPOINT_INVALID');
 const changed=await readMax2CutoverEvidence({...base,fetchImpl:transport({runtimeChanged:true})});
 assert.equal(changed.ok,false);assert.equal(changed.code,'CUTOVER_RUNTIME_STATE_CHANGED');
});

test('runbook defines checkpoint observation as diagnostic and never a resume command',()=>{
 const d=readFileSync(new URL('../docs/MAX2-READONLY-OBSERVATION-RUNBOOK.md',import.meta.url),'utf8');
 assert.ok(d.includes('runtime-checkpoint:autonomy'));
 assert.ok(d.includes('checkpoint `STARTED`'));
 assert.ok(d.includes('ne relance rien'));
 assert.ok(d.includes("ne prouve pas qu'un effet externe a été annulé"));
});

test('missing dedicated credential retains an explicit failed observation without fallback',()=>{
 const w=readFileSync(new URL('../.github/workflows/max2-cutover-readonly-evidence.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const branch=w.split('if [ -z "$MAX2_CLOUDFLARE_READONLY_TOKEN" ]; then')[1].split('fi')[0];
 const payload=branch.match(/'({[^\n]+})' \| tee "\$RUNNER_TEMP\/max2-cutover-readonly-evidence\.json"/)?.[1];
 assert.ok(payload);
 assert.deepEqual(JSON.parse(payload),{ok:false,code:'MAX2_READONLY_CREDENTIAL_REQUIRED',observation_attempted:false,activation_authorized:false,production_readiness:false});
 assert.match(branch,/exit 1/);
 assert.doesNotMatch(branch,/node scripts\/read-max2-cutover-evidence/);
 assert.match(w,/if: always\(\)/);
});

 test('MAX2 read-only maintenance evidence normalizes persisted case and rejects unknown states',async()=>{
 for(const [status,expected] of [['paused','IN_PROGRESS'],['PaUsEd','IN_PROGRESS'],['running','CLEAR'],['UNKNOWN','UNVERIFIED'],['','UNVERIFIED']]){
  const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({maintenanceRawStatus:status})});
  assert.equal(p.ok,true,status);assert.equal(p.runtime_state.maintenance.state,expected,status);
  assert.equal(p.policy_views.local_only.blockers.includes('MAINTENANCE_FENCE_NOT_CLEAR'),expected!=='CLEAR',status);
  assert.equal(p.activation_authorized,false);
 }
});

test('MAX2 read-only receipt slots identify occupied authority without exporting raw data',async()=>{
 const rows=[{id:'companion-ai-prevalidation:remote-receipt',state:'PREPARED',dispatch_phase:'DISPATCHING',deadline_state:'EXPIRED',private:'NEVER_EXPORT_ME'}];
 const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({receiptSlotRows:rows})});
 assert.equal(p.ok,true);assert.equal(p.rows_written,0);
 assert.deepEqual(p.receipt_slot_observation.slots.find(x=>x.authority==='ai'),{authority:'ai',state:'PREPARED',dispatch_phase:'DISPATCHING',deadline_state:'EXPIRED'});
 assert.doesNotMatch(JSON.stringify(p),/NEVER_EXPORT_ME/);
 const changing=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({receiptSlotRows:rows,receiptSlotsChanged:true})});
 assert.deepEqual(changing.receipt_slot_observation,{state:'CHANGED_DURING_OBSERVATION',slots:[]});
 const absent=await readMax2CutoverEvidence({...base,fetchImpl:transport({receiptSlotTable:false})});
 assert.deepEqual(absent.receipt_slot_observation,{state:'SCHEMA_ABSENT',slots:[]});
 const invalid=await readMax2CutoverEvidence({...base,fetchImpl:transport({receiptSlotRows:[{...rows[0],state:'UNEXPECTED'}]})});
 assert.equal(invalid.ok,false);assert.equal(invalid.code,'MAX2_RECEIPT_SLOT_EVIDENCE_INVALID');
});

test('expired AI receipt diagnostic verifies original command without exposing identity or payload',async()=>{
 const rows=[{id:'companion-ai-prevalidation:remote-receipt',state:'PREPARED',dispatch_phase:'DISPATCHING',deadline_state:'EXPIRED'}];
 const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,steps:[{action:'sovereignty.ai.invoke',payload:{private:'PRIVATE_COMMAND_PAYLOAD'}}]});
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(plan))),v=>v.toString(16).padStart(2,'0')).join('');
 const state={schema:'mel.ai.remote-receipt/v1',status:'PREPARED',dispatch_phase:'DISPATCHING',session_id:'PRIVATE_SESSION',plan_sha256:digest,receipt:{command_id:'PRIVATE_COMMAND',device_id:'PRIVATE_DEVICE',action:'sovereignty.ai.invoke'}};
 const row={status:'FAILED',session_id:'PRIVATE_SESSION',plan_json:plan,result_json:null,error_code:'PRIVATE_ERROR'};
 for(const [patch,reason,outcome] of [[{},'TERMINAL_FAILURE_RECORDED','FAILED'],[{status:'RUNNING'},'COMMAND_NOT_TERMINAL','UNKNOWN'],[{session_id:'wrong'},'RECEIPT_CORRELATION_MISMATCH','UNKNOWN'],[null,'RECEIPT_NOT_FOUND','UNKNOWN']]){
  const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({receiptSlotRows:rows,aiReceiptRaw:JSON.stringify(state),aiCommandRow:patch===null?null:{...row,...patch}})});
  assert.equal(p.ok,true);assert.equal(p.receipt_slot_observation.ai_receipt_diagnosis.reason,reason);
  assert.equal(p.receipt_slot_observation.ai_receipt_diagnosis.outcome,outcome);
  assert.equal(p.receipt_slot_observation.ai_receipt_diagnosis.replay_safe,false);
  assert.match(p.receipt_slot_observation.ai_receipt_diagnosis.command_fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(p.receipt_slot_observation.ai_receipt_diagnosis.deadline_at,null);
  assert.doesNotMatch(JSON.stringify(p),/PRIVATE_/);
 }
 const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({receiptSlotRows:rows,aiReceiptRaw:JSON.stringify({...state,session_id:null})})});
 assert.equal(p.receipt_slot_observation.ai_receipt_diagnosis.reason,'RECEIPT_CORRELATION_MISSING');
});

test('receipt correlation handle is stable for the same device and command and changes for a different identity',async()=>{
 const rows=[{id:'companion-ai-prevalidation:remote-receipt',state:'PREPARED',dispatch_phase:'DISPATCHING',deadline_state:'EXPIRED'}];
 const state={schema:'mel.ai.remote-receipt/v1',status:'PREPARED',dispatch_phase:'DISPATCHING',session_id:'fixture-session',plan_sha256:'a'.repeat(64),receipt:{command_id:'fixture-command',device_id:'fixture-device',action:'sovereignty.ai.invoke',deadline_at:100000}};
 const read=async s=>(await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({receiptSlotRows:rows,aiReceiptRaw:JSON.stringify(s)})})).receipt_slot_observation.ai_receipt_diagnosis;
 const a=await read(state),b=await read(state),c=await read({...state,receipt:{...state.receipt,command_id:'different-command'}});
 assert.equal(a.command_fingerprint,b.command_fingerprint);assert.notEqual(a.command_fingerprint,c.command_fingerprint);
 assert.equal(a.deadline_at,100000);assert.equal(a.replay_safe,false);
 assert.doesNotMatch(JSON.stringify(a),/fixture-command|fixture-device|fixture-session/);
});

test('LOCAL_ONLY observes the exact last command without exposing plans or granting replay',async()=>{
 const {planSha256}=await import('../src/portability/atomic-dispatch.mjs');
 const deadlineAt=200000,plan_json=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,steps:[{action:'sovereignty.ai.invoke',payload:{local_only:true,required_compute_profile:'light',owner_inference_deadline_ms:deadlineAt,messages:[{role:'user',content:'PRIVATE_PROMPT'}]}}]});
 const record={schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-1',operationId:'local-'+'b'.repeat(64),deviceId:'PRIVATE_DEVICE',commandId:'PRIVATE_COMMAND',sessionId:'PRIVATE_SESSION',planDigest:await planSha256(plan_json),deadlineAt};
 const row={id:'job-1',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',created_at:100,updated_at:120,result_json:JSON.stringify({max2_local_journal:[record]}),files_json:'[]',tests_json:'[]'};
 const command={status:'FAILED',session_id:record.sessionId,plan_json,error_code:'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',created_at:100,claimed_at:110,finished_at:120};
 for(const [changes,expected] of [[{},'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE'],[{error_code:'PRIVATE_UNRECOGNIZED'},'UNCLASSIFIED_LOCAL_FAILURE'],[{session_id:'other'},null]]){
  const inner=transport({activeMissionRows:[row],aiCommandRow:{...command,...changes}});
  let reads=0;
  const fetchImpl=async(url,init)=>{
   if(url.endsWith('/query')){
    const {sql,params}=JSON.parse(init.body);
    if(sql.includes('SELECT status,session_id,plan_json,error_code')){
     assert.deepEqual(params,[record.commandId,record.deviceId]);reads++;
    }
   }
   return inner(url,init);
  };
  const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl});
  assert.equal(p.ok,true);assert.equal(reads,2);const d=p.active_mission.local_receipt_diagnosis;
  assert.equal(d.replay_safe,false);assert.equal(p.rows_written,0);assert.equal(p.activation_authorized,false);
  if(expected)assert.equal(d.failure_code,expected);else assert.equal(d.reason,'RECEIPT_CORRELATION_MISMATCH');
  assert.equal(d.step,expected?'FIRST_PLAN':undefined);
  assert.equal(d.planning_version,expected?'UNKNOWN':undefined);
  assert.doesNotMatch(JSON.stringify(p),/PRIVATE_/);
 }
 for(const [nodeId,step,v,version] of [['max2-plan-2','SECOND_PLAN',6,6],['max2-implement-1','IMPLEMENTATION',5,5],
  ['PRIVATE_OTHER','OTHER','PRIVATE_TEXT','UNKNOWN'],['max2-plan-1','FIRST_PLAN',undefined,'LEGACY']]){
  const result={teacher_bridge:{request:{spec:{local_planning_prompt_version:v}}},max2_local_journal:[{...record,nodeId}]};
  const fetchImpl=transport({activeMissionRows:[{...row,result_json:JSON.stringify(result)}],aiCommandRow:command});
  const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl});
  const d=p.active_mission.local_receipt_diagnosis;
  assert.equal(d.step,step);assert.equal(d.planning_version,version);
  assert.equal(d.replay_safe,false);assert.doesNotMatch(JSON.stringify(p),/PRIVATE_/);
 }
 for(const [changes,valid] of [[{},true],[{claimed_at:null},false],[{error_code:'PRIVATE'},false],
   [{finished_at:deadlineAt},false],[{claimed_at:99999},false],[{claimed_at:100010},false]]){
  const aiCommandRow={...command,status:'SUCCEEDED',error_code:null,created_at:100000,claimed_at:100001,finished_at:100002,...changes};
  const fetchImpl=transport({activeMissionRows:[row],aiCommandRow});
  const proof=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl});
  const receipt=proof.active_mission.local_receipt_diagnosis;
  assert.equal(receipt.state,valid?'OBSERVED':'UNKNOWN');
  assert.equal(receipt.status,valid?'SUCCEEDED':undefined);
  assert.equal(receipt.replay_safe,false);
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE/);
 }
 const cloud=await readMax2CutoverEvidence({...base,fetchImpl:transport({activeMissionRows:[row],aiCommandRow:command})});
 assert.equal(cloud.active_mission.local_receipt_diagnosis,undefined);
 const duplicate={...row,result_json:JSON.stringify({max2_local_journal:[record,record]})};
 const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({activeMissionRows:[duplicate],aiCommandRow:command})});
 assert.equal(p.active_mission.local_receipt_diagnosis.reason,'JOURNAL_INVALID');
});

test('overdue claim separates a later completed cycle from proof of the original outcome',async()=>{
 const action='sovereignty.ai.invoke';
 const plan_json=JSON.stringify({schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,
  steps:[{action,payload:{local_only:true,required_compute_profile:'light',model_digest:'b'.repeat(64),owner_inference_deadline_ms:110000,messages:[{content:'PRIVATE_PROMPT'}]}}]});
 const state={schema:'mel.ai.remote-receipt/v1',status:'PREPARED',dispatch_phase:'DISPATCHING',session_id:'PRIVATE_SESSION',
  source_sha:'c'.repeat(40),plan_sha256:Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(plan_json))).toString('hex'),
  receipt:{command_id:'PRIVATE_COMMAND',device_id:'PRIVATE_DEVICE',action,prepared_at:100000,deadline_at:110000}};
 const rows=[{id:'companion-ai-prevalidation:remote-receipt',state:'PREPARED',dispatch_phase:'DISPATCHING',deadline_state:'EXPIRED'}];
 const row={status:'RUNNING',session_id:state.session_id,plan_json,claimed_at:102000,created_at:100000,finished_at:null,error_code:null,result_json:null,later_success:1};
 for(const [patch,expected] of [[{},true],[{later_success:0},false],[{later_success:'PRIVATE_INVALID'},null],[{session_id:'wrong'},undefined]]){
  const p=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:transport({aiReceiptRaw:JSON.stringify(state),receiptSlotRows:rows,aiCommandRow:{...row,...patch}})});
  const d=p.receipt_slot_observation.ai_receipt_diagnosis;
  assert.equal(d.claim_observation?.later_success,expected);
  if(expected!==undefined)assert.deepEqual(d.claim_observation,{kind:'INFERENCE',local_only:true,light_profile:true,pinned_model:true,deadline_matches:true,claim_in_window:true,empty_result:true,later_success:expected,previous_revision:true});
  assert.equal(d.outcome,'UNKNOWN');assert.equal(d.replay_safe,false);
  assert.equal(p.activation_authorized,false);assert.equal(p.rows_written,0);
  assert.doesNotMatch(JSON.stringify(p),/PRIVATE_/);
 }
});

test('claim evidence SQL requires a completed post-deadline cycle on the same device',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,status TEXT,plan_json TEXT,
   result_json TEXT,error_code TEXT,session_id TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER);
   INSERT INTO computer_commands VALUES('prior','pc','RUNNING','{}',NULL,NULL,'s',1,2,NULL);`);
  const query=db.prepare(CLAIM_SQL);
  const check=()=>query.get(10,'prior','pc').later_success;
  const add=db.prepare("INSERT INTO computer_commands VALUES(?,?,'SUCCEEDED','{}','{}',NULL,'other',?,?,?)");
  add.run('other','other',11,12,13);add.run('early','pc',10,11,12);add.run('pending','pc',12,13,null);
  assert.equal(check(),0);
  add.run('later','pc',11,12,13);
  assert.equal(check(),1);
 }finally{db.close();}
});

test('latest completed audit exposes fixed tool outcomes only and cannot authorize a launch',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {WORK_STRESS_SQL,readStressObservation}=await import('../scripts/read-max2-cutover-evidence.mjs');
 assert.match(WORK_STRESS_SQL,/^SELECT /);
 assert.doesNotMatch(WORK_STRESS_SQL,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|ATTACH|REPLACE|PRAGMA)\b|;/i);
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE capability_stress_runs(id TEXT,status TEXT,completed_at INTEGER,report_json TEXT)');
  const put=(n,status,capabilities)=>db.prepare('INSERT INTO capability_stress_runs VALUES (?,?,?,?)').run('private-'+n,status,n,JSON.stringify({capabilities}));
  const read=sql=>db.prepare(sql).all();
  const ok={id:'work.list',tested_now:true,execution:{ok:true}};
  assert.deepEqual(await readStressObservation(read),{state:'UNVERIFIED'});
  put(1,'COMPLETE',[ok]);
  put(2,'COMPLETE_WITH_FAILURES',[ok,{id:'work.status',execution:{ok:false,code:'WORK_DAG_INTEGRITY_MISMATCH'}},
    {id:'work.artifacts',execution:{ok:false,code:'PRIVATE'}},{id:'code.read',execution:{ok:true}},
    {id:'code.search',execution:{ok:false,code:'D1_ERROR: PRIVATE'}},{id:'PRIVATE'}]);
  put(3,'RUNNING',[ok]);
  assert.doesNotMatch(JSON.stringify(read(WORK_STRESS_SQL)),/private/i);
  assert.deepEqual(await readStressObservation(read),{state:'OBSERVED',completed_at:2,tools:{
   'work.list':'SUCCEEDED','work.status':'WORK_DAG_INTEGRITY_MISMATCH','work.artifacts':'OTHER_FAILURE',
   'code.read':'UNVERIFIED','code.search':'D1_ERROR'}});
  put(4,'COMPLETE',[ok,ok]);
  assert.deepEqual(await readStressObservation(read),{state:'UNVERIFIED'});
  db.exec("UPDATE capability_stress_runs SET report_json='bad'");
  assert.deepEqual(await readStressObservation(read),{state:'UNVERIFIED'});
  assert.deepEqual(await readStressObservation(()=>[{tool:'work.status',outcome:'PRIVATE',completed_at:1}]),{state:'UNVERIFIED'});
  await assert.rejects(readStressObservation(()=>{throw Error('CUTOVER_READ_ONLY_UNPROVEN');}),/CUTOVER_READ_ONLY_UNPROVEN/);
 }finally{db.close();}
});

test('checkpoint diagnosis leaves corrupted contents in D1, excludes raw details and never repairs a digest',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {WORK_CHECKPOINT_SQL,readWorkCheckpointShape}=await import('../scripts/read-max2-cutover-evidence.mjs');
 assert.match(WORK_CHECKPOINT_SQL,/^SELECT /);
 assert.doesNotMatch(WORK_CHECKPOINT_SQL,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|ATTACH|REPLACE|PRAGMA)\b|;/i);
 const audit={state:'OBSERVED',completed_at:123,tools:{'work.status':'WORK_DAG_INTEGRITY_MISMATCH'}};
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE work_dags(id TEXT,job_id TEXT,status TEXT,updated_at INTEGER,record_json TEXT)');
  const read=(sql,params)=>db.prepare(sql).all(...params);
  assert.equal(await readWorkCheckpointShape(()=>assert.fail(),{}),null);
  const state={id:'private',job_id:'private-job',schema:'mel.work-dag',version:1,updated_at:120,status:'COMPLETED',integrity_sha256:'a'.repeat(64),nodes:[{kind:'AUGMENTIO'}]};
  db.prepare('INSERT INTO work_dags VALUES (?,?,?,?,?)').run(state.id,state.job_id,state.status,state.updated_at,JSON.stringify(state));
  assert.deepEqual(await readWorkCheckpointShape(read,audit),{state:'LATEST_INDEX_ONLY',phase:'COMPLETED',shape:'MODEL',timing:'PREDATES_CHECK'});
  db.exec("UPDATE work_dags SET updated_at=130,status='private',record_json='malformed'");
  assert.deepEqual(await readWorkCheckpointShape(read,audit),{state:'LATEST_INDEX_ONLY',phase:'UNKNOWN',shape:'CORRUPT',timing:'CHANGED_SINCE_CHECK'});
  assert.deepEqual(await readWorkCheckpointShape(()=>[{phase:'RUNNING',shape:'private',timing:'PREDATES_CHECK'}],audit),{state:'UNVERIFIED'});
 }finally{db.close();}
});

test('watchdog correlates one fresh observation with the same mission and phase without exposing arbitrary text',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {WATCHDOG_SQL,readCurrentProgress}=await import('../scripts/read-max2-cutover-evidence.mjs');
 assert.match(WATCHDOG_SQL,/^SELECT /);
 assert.doesNotMatch(WATCHDOG_SQL,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|ATTACH|REPLACE|PRAGMA)\b|;/i);
 const db=new DatabaseSync(':memory:'),now=1797763065224;
 const job={id:'private-id',status:'TEACHER_APPROVED',updated_at:now-1};
 const row={status:'BLOCKED',last_job_id:job.id,last_job_status:job.status,last_tick_at:new Date(now).toISOString(),
  last_block_reason:'MAX2_INCIDENT_PLAN_CONTENT',details:'private body'};
 const unknown={state:'UNVERIFIED'};
 try{
  db.exec('CREATE TABLE dev_bridge_state(bridge_id TEXT,last_seen INTEGER,status TEXT,metadata_json TEXT)');
  const put=x=>db.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)')
    .run('runtime-watchdog:max-progress',now,row.status,x);
  const read=(sql,params)=>db.prepare(sql).all(...params);
  const see=(jobView=job,ts=now)=>readCurrentProgress(read,jobView,ts);
  assert.deepEqual(await see(),unknown);
  put(JSON.stringify(row));
  assert.deepEqual(await see(),{state:'OBSERVED',status:'BLOCKED',tick_at:now,reason:'MAX2_INCIDENT_PLAN_CONTENT'});
  for(const reason of ['PC_PRIORITY','PC_CPU_BUSY','INSUFFICIENT_FREE_RAM','LOCAL_AI_ENGINE_OFFLINE',
    'MAX2_LOCAL_CODE_DEFERRED','MAX2_LOCAL_CODE_RETRY_LIMIT','MAX2_LOCAL_BRIDGE_VALIDATION_PENDING',
    'MAX2_LOCAL_PENDING_CLAIM','MAX2_IMPLEMENTATION_INTENT_CHANGED','MAX2_IMPLEMENTATION_PREPARATION_UNCONFIRMED',
    'MAX2_IMPLEMENTATION_RECONCILIATION_REQUIRED','MAX2_BRIDGE_FENCE_LOST','MAX2_BRIDGE_PREPARATION_UNCONFIRMED',
    'MAX2_TEACHER_PROOF_TURN_RESERVED','MAX2_TEACHER_PROOF_TURN_RETURNED','MAX2_TEACHER_PROOF_TURN_DEVICE_BUSY','MAX2_LOCAL_TEACHER_PARK_UNVERIFIED',
    'ROADMAP_RECERTIFICATION_PROOF_RECHECK_REQUIRED','ORIGINAL_RUNTIME_RECEIPTS_REQUIRED',
    'MAX2_PRETEACHER_JOB_CHANGED','MAX2_PRETEACHER_MISSION_STATE_REQUIRED','MAX2_PRETEACHER_LEASE_REQUIRED',
    'MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED','MAX2_PRETEACHER_OWNER_AUTHORITY_CHANGED','MAX2_PRETEACHER_RECEIPT_RECOVERY_REQUIRED',
    'MAX2_LOCAL_TEACHER_INSPECTION_REQUIRED','MAX2_LOCAL_TEACHER_ARCHIVE_INVALID','MAX2_LOCAL_TEACHER_STALE_WRITE_UNVERIFIED',
    'MAX2_LOCAL_TEACHER_AUTHORITY_REQUIRED','MAX2_LOCAL_TEACHER_HISTORY_FULL','MAX2_LOCAL_TEACHER_IDENTITY_INVALID',
    'MAX2_LOCAL_TEACHER_PERSISTENCE_UNVERIFIED','MAX2_LOCAL_TEACHER_RECEIPT_RECONCILIATION_REQUIRED',
    'MAX2_LOCAL_TEACHER_JOURNAL_CONFLICT','MAX2_LOCAL_TEACHER_JOURNAL_FULL','MAX2_LOCAL_TEACHER_JOURNAL_INVALID',
    'MAX2_LOCAL_TEACHER_RECEIPT_ABSENT','MAX2_LOCAL_TEACHER_RESULT_UNVERIFIED','MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED',
    'TEACHER_APPROVAL_OWNER_GRANT_ROTATED','TEACHER_CODE_EVIDENCE_INCOMPLETE','TEACHER_PLAN_TRANSPORT_CHANGED','TEACHER_REQUEST_STALE_SHA',
    'AUTONOMY_TICK_TIMEOUT','MAX2_LOCAL_TEACHER_CPU_COOLDOWN','MAX2_LOCAL_TEACHER_CPU_PARKED',
    'MAX2_TEACHER_CPU_REINSPECTION_QUEUED','MAX2_PARKED_TEACHER_REINSPECTION_QUEUED',
    'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE',
    'MAX2_PROOF_SCOPE_INVALID','MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_TEMPLATE_COPIED','MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE',
    'MAX2_LOCAL_TEACHER_NOT_SUBMITTED_ARCHIVED','MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',
    'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE','COMPUTE_TELEMETRY_STALE','LOCAL_AI_COMPUTE_BUSY']){
   db.prepare('UPDATE dev_bridge_state SET metadata_json=?').run(JSON.stringify({...row,last_block_reason:reason}));
   assert.equal((await see()).reason,reason);
   db.prepare('UPDATE dev_bridge_state SET metadata_json=?').run(JSON.stringify({...row,last_block_reason:reason+'_PRIVATE'}));
   assert.equal((await see()).reason,'UNCLASSIFIED');
  }
  db.prepare('UPDATE dev_bridge_state SET metadata_json=?').run(JSON.stringify(row));
  for(const view of [{...job,id:'other'},{...job,status:'WAITING_TEACHER'},{...job,updated_at:now+1}])
   assert.deepEqual(await see(view),unknown);
  for(const ts of [now-1,now+180001])assert.deepEqual(await see(job,ts),unknown);
  put(JSON.stringify(row));
  assert.deepEqual(await see(),unknown);
  db.exec('DELETE FROM dev_bridge_state');
  const corrupt={...row,last_block_reason:'PRIVATE_ERROR'};
  put(JSON.stringify(corrupt));
  assert.equal((await see()).reason,'UNCLASSIFIED');
  assert.doesNotMatch(JSON.stringify(read(WATCHDOG_SQL,[job.id,job.status])),/PRIVATE|private/i);
  for(const payload of ['{',JSON.stringify({...row,status:'ADVANCING'}),JSON.stringify({...row,last_tick_at:null})]){
   db.prepare('UPDATE dev_bridge_state SET metadata_json=?').run(payload);
   assert.deepEqual(await see(),unknown);
  }
  assert.deepEqual(await readCurrentProgress(()=>[{status:'BLOCKED',last_seen:now,reason:'PRIVATE'}],job,now),unknown);
  await assert.rejects(readCurrentProgress(()=>{throw Error('CUTOVER_READ_ONLY_UNPROVEN');},job,now),/READ_ONLY_UNPROVEN/);
 }finally{db.close();}
});

test('waiting Teacher diagnosis follows only its current receipt and never exposes input, identity or a verdict',async()=>{
 const {planSha256}=await import('../src/portability/atomic-dispatch.mjs');
 const digest=v=>planSha256(JSON.stringify(v));
 const request={request_id:'PRIVATE_REQ',target_sha:'5'.repeat(40),spec:{local_planning_prompt_version:6}};
 const input={messages:[{role:'user',content:'PRIVATE_INPUT'}],max_tokens:110};
 const identity={jobId:'job-1',requestId:request.request_id,workerSha:'4'.repeat(40),candidateSha:request.target_sha,
  ownerControlVersion:1,deviceId:'PRIVATE_DEVICE',model:'PRIVATE_MODEL',modelDigest:'a'.repeat(64),inputDigest:await digest(input)};
 const payload={...input,local_only:true,required_compute_profile:'light',owner_inference_deadline_ms:100100,
  model:identity.model,model_digest:identity.modelDigest};
 const plan={schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
  steps:[{action:'sovereignty.ai.invoke',payload}]};
 const r={schema:'mel.max2.local-teacher-receipt/v1',requestId:request.request_id,identity,deadlineAt:100100,
  requestDigest:await digest(request),planDigest:await digest(plan),commandId:'PRIVATE_COMMAND',sessionId:'PRIVATE_SESSION'};
 const run=async(records,changes={},reservation=null)=>{
  const result={teacher_bridge:{request},max2_local_journal:[],max2_local_teacher_receipts:records};
  const row={id:'job-1',requested_by:'mel-autonomy',status:'WAITING_TEACHER',created_at:100,updated_at:120,
   result_json:JSON.stringify(result),files_json:'[]',tests_json:'[]'};
  const command={status:'FAILED',session_id:r.sessionId,plan_json:JSON.stringify(plan),
   error_code:'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',created_at:100,claimed_at:110,finished_at:120,...changes};
  const out=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',
   fetchImpl:transport({activeMissionRows:[row],aiCommandRow:reservation?null:command,aiReceiptRaw:JSON.stringify(reservation)})});
  assert.equal(out.ok,true);assert.doesNotMatch(JSON.stringify(out),/PRIVATE_/);
  const proof=out.active_mission.local_receipt_diagnosis;
  assert.equal(proof.replay_safe,false);
  return proof;
 };
 const previous={...r,requestId:'old',commandId:'other'};
 const proof=await run([r,previous]);
 assert.equal(proof.step,'TEACHER');
 assert.equal(proof.failure_code,'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
 assert.equal(proof.claimed,true);
 assert.equal((await run([r],{error_code:'PRIVATE_FAILURE'})).failure_code,'UNCLASSIFIED_LOCAL_FAILURE');
 for(const code of ['COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED','COMPANION_SOVEREIGNTY_CANCELLED',
    'MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED','MAX2_LOCAL_COMMAND_COMPUTE_UNAVAILABLE','LOCAL_AI_REQUEST_EXPIRED',
    'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED','SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED',
    'SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM','SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED','SOVEREIGNTY_AI_LOCAL_EMPTY_RESPONSE',
    'SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED','SOVEREIGNTY_AI_MESSAGE_TOO_LARGE','SOVEREIGNTY_AI_LOCAL_HTTP_FAILED']){
   assert.equal((await run([r],{error_code:code})).failure_code,code);
   assert.equal((await run([r],{error_code:code+'_PRIVATE_SUFFIX'})).failure_code,'UNCLASSIFIED_LOCAL_FAILURE');
 }
 const reservation={schema:'mel.ai.remote-receipt/v1',status:'SETTLED',dispatch_phase:'RESERVED',source_sha:identity.workerSha,
  receipt:{command_id:r.commandId,device_id:identity.deviceId,action:'sovereignty.ai.invoke',prepared_at:100,deadline_at:r.deadlineAt},
  diagnosis:{command_id:r.commandId,device_id:identity.deviceId,status:'NOT_SUBMITTED',outcome:'NOT_SUBMITTED',
   reason:'EXPIRED_RESERVATION_NOT_DISPATCHED',replay_safe:false},settled_at:r.deadlineAt};
 assert.deepEqual(await run([r],{},reservation),{state:'OBSERVED',step:'TEACHER',status:'NOT_SUBMITTED',claimed:false,
  failure_code:'EXPIRED_RESERVATION_NOT_DISPATCHED',replay_safe:false});
 for(const change of [{status:'PREPARED'},{dispatch_phase:'DISPATCHING'},{settled_at:0},{output:'PRIVATE_OUTPUT'},
  {source_sha:'7'.repeat(40)},{diagnosis:{...reservation.diagnosis,command_id:'another'}}])
  assert.equal((await run([r],{},{...reservation,...change})).state,'UNKNOWN');
 assert.equal((await run([previous])).state,'EMPTY');
 for(const records of [[r,r],[{...r,requestDigest:'f'.repeat(64)}],
  ...['jobId','model','modelDigest','inputDigest','candidateSha','requestId'].map(key=>[{...r,identity:{...identity,[key]:'bad'}}])]){
  assert.equal((await run(records)).state,'UNKNOWN');
 }
 assert.equal((await run([r],{session_id:'other'})).state,'UNKNOWN');
});

test('fresh local diagnostic discards running heartbeat reads and returns only a new stable pair',async()=>{
 const {readStableLocalEvidence}=await import('../scripts/read-max2-cutover-evidence.mjs');
 const activeMissionRows=[{id:'job-1',created_at:100,updated_at:120,status:'PLANNING',requested_by:'mel-autonomy',candidate_branch:'candidate/mel-clean-autonomy'}];
 for(const opts of [{runtimeChanged:true},{activeMissionRows,missionChanged:true}]){
  let fetchImpl=transport(opts),starts=0;
  const delays=[];
  const result=await readStableLocalEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:(url,init)=>{
   if(url.endsWith('/deployments'))starts++;
   return fetchImpl(url,init);
  }},ms=>{delays.push(ms);fetchImpl=transport({phase:'DRAINING'});});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(starts,8); // four independent deployment observations per complete attempt
  assert.deepEqual(delays,[1500]);
  assert.equal(result.cutover.phase,'DRAINING');
  assert.equal(result.active_mission,null);
  assert.equal(result.rows_written,0);
  assert.equal(result.activation_authorized,false);
  assert.deepEqual(result.observation_retries,[opts.runtimeChanged?'CUTOVER_RUNTIME_STATE_CHANGED':'CUTOVER_MISSION_CHANGED']);
 }
});
test('fresh local diagnostic stops at two retries and never retries a control, version, meter or write conflict',async()=>{
 const {readStableLocalEvidence}=await import('../scripts/read-max2-cutover-evidence.mjs');
 const run=async(opts,policy='LOCAL_ONLY')=>{
  let fetchImpl=transport(opts);const delays=[];
  const proof=await readStableLocalEvidence({...base,executionPolicy:policy,fetchImpl:(...args)=>fetchImpl(...args)},
   ms=>{delays.push(ms);fetchImpl=transport(opts);});
  assert.equal(proof.ok,false);
  assert.equal(proof.activation_authorized,false);
  return {proof,delays};
 };
 const moved=await run({runtimeChanged:true});
 assert.equal(moved.proof.code,'CUTOVER_RUNTIME_STATE_CHANGED');
 assert.deepEqual(moved.delays,[1500,3000]);
 assert.equal(moved.proof.observation_retries.length,2);
 for(const opts of [{ownerChanged:true},{changed:true},{stateChanged:true},{writes:1},{partialSchema:true}]){
  assert.deepEqual((await run(opts)).delays,[]);
 }
 assert.deepEqual((await run({runtimeChanged:true},'METERED_CLOUD')).delays,[]);
});

test('the LOCAL_ONLY report joins prepared packages twice without trusting stale authority or exposing response data', async()=>{
 const result={work_dag:{max2_authority:{workerSha:sha,executionPolicy:'LOCAL_ONLY'}},max2_local_journal:[],
   bridge_preparation:{status:'READY',candidate_branch:'candidate/mel-clean-autonomy'},
   implementation_proposal:{selected:{text:'PRIVATE_PLAN'},candidate_branch:'candidate/mel-clean-autonomy'}};
 const row={id:'job-1',created_at:100,updated_at:120,status:'TEACHER_APPROVED',requested_by:'mel-autonomy',
   candidate_branch:null,result_json:JSON.stringify(result),files_json:'[]',tests_json:'[]'};
 const inner=transport({activeMissionRows:[row]});
 let reads=0;
 const read=async (executionPolicy,writes=0,changed=false)=>{
  reads=0;
  const fetchImpl=async(url,init)=>{
   if(url.endsWith('/query')){
    const {sql,params}=JSON.parse(init.body);
    if(sql==='SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?'){
     assert.deepEqual(params,['mel-autonomy-control']);reads++;
     const control={status:'PAUSED',last_seen:10,metadata_json:JSON.stringify({private:'PRIVATE_CONTROL'})};
     return Response.json({success:true,result:[{success:true,results:changed&&reads===2?[]:[control],meta:{rows_written:writes}}]});
    }
   }
   return inner(url,init);
  };
  return readMax2CutoverEvidence({...base,executionPolicy,fetchImpl});
 };
 const report=await read('LOCAL_ONLY');
 assert.equal(reads,2);
 assert.deepEqual(report.active_mission.local_package_receipts,{state:'UNVERIFIED',reason:'MAX2_OWNER_CUTOVER_REQUIRED',release_authorized:false,live_qualified:false});
 assert.doesNotMatch(JSON.stringify(report),/PRIVATE|metadata_json/);
 assert.equal((await read('LOCAL_ONLY',1)).code,'CUTOVER_READ_ONLY_UNPROVEN');
 assert.equal((await read('LOCAL_ONLY',0,true)).code,'CUTOVER_MISSION_CHANGED');
 assert.equal((await read('METERED_CLOUD')).active_mission.local_package_receipts,undefined);
 assert.equal(reads,0);
});

test('LOCAL_ONLY projects a recent single-file check in the same live epoch, never source, an activation or a broad test result',async()=>{
 const {CODE_SAMPLE_SQL}=await import('../scripts/read-max2-cutover-evidence.mjs');
 assert.match(CODE_SAMPLE_SQL,/^SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=\? LIMIT 1$/);
 const t=Date.now()-50;
 const flags={read:true,pinned:true,matching_line:true,search_complete:true,repository_live:true};
 const observe=async(data={},row={},opts={})=>{
  const inner=transport(opts);let reads=0;
  const report=await readMax2CutoverEvidence({...base,executionPolicy:'LOCAL_ONLY',fetchImpl:async(url,init)=>{
   if(init.body&&JSON.parse(init.body).sql===CODE_SAMPLE_SQL){
    reads++;assert.deepEqual(JSON.parse(init.body).params,['runtime-watchdog:core:code-sample']);
    const metadata_json=JSON.stringify({...flags,worker:sha,version:1,source:'PRIVATE',...data});
    return Response.json({success:true,result:[{success:true,meta:{rows_written:0},results:[{metadata_json,last_seen:t,status:'MATCHED',...row}]}]});
   }
   return inner(url,init);
  }});
  assert.equal(reads,1);assert.equal(report.activation_authorized,false);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
  return report.core_reader_sample;
 };
 assert.deepEqual(await observe(),{at:t,state:'MATCHED',scope:'single-file',...flags});
 assert.deepEqual(await observe({repository_live:false,repository_issue:'RATE_LIMIT',repository_snapshot:true},{status:'INCOMPLETE'}),
  {at:t,state:'INCOMPLETE',scope:'single-file',...flags,repository_live:false,repository_issue:'RATE_LIMIT',repository_snapshot:true});
 assert.deepEqual(await observe({repository_issue:'PRIVATE',repository_snapshot:true}),{at:t,state:'MATCHED',scope:'single-file',...flags});
 assert.deepEqual(await observe({repository_live:false,repository_issue:'PRIVATE',repository_snapshot:'PRIVATE'},{status:'INCOMPLETE'}),
  {at:t,state:'INCOMPLETE',scope:'single-file',...flags,repository_live:false});
 assert.deepEqual(await observe({matching_line:false},{status:'INCOMPLETE'}),{at:t,state:'INCOMPLETE',scope:'single-file',...flags,matching_line:false});
 for(const args of [[{worker:'b'.repeat(40)}],[{version:2}],[{read:1}],[{pinned:false}],
  [{},{status:'CHECKING'}],[{},{status:'INCOMPLETE'}],[{},{last_seen:t-1800000}],
  [{},{last_seen:t+60000}],[{},{metadata_json:'PRIVATE'}],[{},{},{paused:true}],[{},{},{approvedSha:'b'.repeat(40)}]]){
  assert.deepEqual(await observe(...args),{state:'UNVERIFIED'});
 }
 assert.equal((await readMax2CutoverEvidence({...base,fetchImpl:transport()})).core_reader_sample,undefined);
});
