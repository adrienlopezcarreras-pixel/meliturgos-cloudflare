// Laboratory command authority adapter. No provisioning, no listener startup,
// no production bearer, no fallback. Only a qualified supervisor may supply
// an independently admitted database, lab-only configuration and live check.
import {GIT_ACTION,validLabGitPayload,labGitId,matchesEvidence,testTranscript} from './lab-git-contract.js';
import {evaluateMeasuredOptionalCompute,supportsMax2OwnerProfiles} from '../devices/companion-compute-admission.js';
import { readMax3CommandFence } from './command-authority.js';
import { evaluateQueuedOptionalComputeClaim, evaluateOptionalAiResultDeadline,
  evaluateOptionalAiResultProof } from '../devices/companion-compute-admission.js';
import { historicalFenceClaimGuard } from '../devices/companion-historical-fence-registry.js';
import { LAB_DEVICE_ID } from './lab-device-identity.js';

export const LAB_COMMAND_ADMISSION_SQL = `CREATE TABLE max3_lab_command_admission(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), lab_id TEXT NOT NULL, pairing_id TEXT NOT NULL,
 device_id TEXT NOT NULL, source_sha TEXT NOT NULL, key_id TEXT NOT NULL, owner_id TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), expires_at INTEGER NOT NULL
) STRICT`;
const nowSql="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const idPattern=/^[A-Za-z0-9._~-]{1,128}$/;
const hex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s)&&!/^0+$/.test(s);
const fail=()=>new Error('MAX3_LAB_COMMAND_ADMISSION_REQUIRED');
const reply=(status,value)=>({status,body:new TextEncoder().encode(JSON.stringify(value))});
const deny=()=>reply(409,{ok:false,code:'MAX3_LAB_COMMAND_AUTHORITY_REFUSED'});
const validPlan=p=>p?.origin_engine==='MAX3'&&p.schema==='mel.sovereignty.local-command/v1'&&
  p.internal_executor===true&&p.owner_authorized===true&&Array.isArray(p.steps)&&p.steps.length===1&&
  ['sovereignty.ai.invoke',GIT_ACTION].includes(p.steps[0]?.action);
const parse=s=>JSON.parse(s);
const changes=r=>r?.success!==false&&r?.meta?.changes===1;

export function createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted,approvedCommand,supervisorTelemetry,commitTestedTree}={}){
  if(!db||typeof db.prepare!=='function'||typeof supervisorAdmitted!=='function'||!binding||
    !hex(binding.lab_id,64)||!hex(binding.pairing_id,32)||
    typeof binding.device_id!=='string'||LAB_DEVICE_ID.exec(binding.device_id)?.[0]!==binding.device_id||
    !hex(binding.source_sha,40)||!hex(binding.key_id,32)||!configuration)throw fail();
  const scope=Object.freeze({...binding});
  const owner=configuration.MEL_PERMISSION_OWNER_ID;
  if(typeof owner!=='string'||!/^max3-lab-[a-z0-9-]{1,60}$/.test(owner)||
     owner!==configuration.MELITURGOS_USER||typeof configuration.MELITURGOS_PASSWORD!=='string'||
     configuration.MELITURGOS_PASSWORD.length<32||configuration.MEL_AUTONOMY_ENGINE!=='MAX3_ONLY'||
     configuration.MAX3_ASSIGNMENT_ENABLED!=='true'||configuration.MAX3_CODER_ENABLED!=='true')throw fail();
  // Do not forward arbitrary environment bindings or production service objects.
  const allowed=['MEL_PERMISSION_OWNER_ID','MELITURGOS_USER','MELITURGOS_PASSWORD','MEL_AUTONOMY_ENGINE',
    'MAX3_ASSIGNMENT_ENABLED','MAX3_CODER_ENABLED','MAX3_MIMO_MODEL_DIGEST','MAX3_ORCHESTRATOR_ENABLED',
    'MEL_GITHUB_REPOSITORY','MEL_GITHUB_BRANCH','MAX3_GIT_SIGNER_FINGERPRINT'];
  if(Object.keys(configuration).some(k=>!allowed.includes(k)))throw fail();
  const env=Object.freeze({...configuration,DB:db});
  const values=[scope.lab_id,scope.source_sha,scope.lab_id,scope.pairing_id,scope.device_id,scope.source_sha,scope.key_id,owner,owner,scope.device_id,scope.source_sha];
  const gate=` AND EXISTS (SELECT 1 FROM max3_lab_database_identity WHERE singleton=1
    AND lab_id=? AND source_sha=? AND scope='MAX3_LAB_COMMAND_ONLY')
    AND EXISTS (SELECT 1 FROM max3_lab_command_admission WHERE singleton=1 AND lab_id=? AND pairing_id=?
    AND device_id=? AND source_sha=? AND key_id=? AND owner_id=? AND enabled=1 AND expires_at>${nowSql})
    AND EXISTS (SELECT 1 FROM max3_authorizations a
      JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
      JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
      WHERE a.owner_id=? AND a.device_id=? AND a.status='ACTIVE' AND b.revoked_at IS NULL
      AND d.halted=0 AND json_valid(d.metadata) AND json_extract(d.metadata,'$.remote_access_enabled')=1
      AND json_extract(d.metadata,'$.local_compute_enabled')=1)
    AND EXISTS (SELECT 1 FROM dev_bridge_state c WHERE c.bridge_id='mel-autonomy-control'
      AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
      AND json_extract(c.metadata_json,'$.max_autonomy')=1
      AND json_extract(c.metadata_json,'$.launch_approved_sha')=?
      AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
      AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
      AND json_extract(c.metadata_json,'$.repair') IS NULL
      AND COALESCE(json_extract(c.metadata_json,'$.repair_invalid'),0)=0)`;
  const approvalSql=approvedCommand?` AND EXISTS (SELECT 1 FROM max3_lab_launch_approvals l WHERE l.approval_sha256=? AND l.command_id=? AND l.plan_sha256=? AND l.expires_at=? AND l.expires_at>${nowSql})`:'';
  const approvalValues=approvedCommand?[approvedCommand.id,approvedCommand.commandId,approvedCommand.planSha256,approvedCommand.expiresAt]:[];
  values.push(...approvalValues);
  const liveGate=gate+approvalSql;
  const deviceSql=" AND EXISTS (SELECT 1 FROM computer_devices d WHERE d.id=? AND d.halted=0 AND d.metadata=? AND json_valid(d.metadata) AND json_extract(d.metadata,'$.remote_access_enabled')=1)";
  const noHistorical=" AND NOT EXISTS (SELECT 1 FROM computer_historical_replay_fences hf WHERE hf.command_id=computer_commands.id COLLATE NOCASE)";
  const select=async(sql,v=[])=>db.prepare(sql).bind(...v).first();
  const write=async(sql,v=[])=>db.prepare(sql).bind(...v).run();
  async function isAdmitted(){
    try{return await supervisorAdmitted()===true&&
      (await select('SELECT 1 AS allowed WHERE 1=1'+liveGate,values))?.allowed===1;}catch{return false;}
  }
  async function historicalAllowed(id){
    // No production registry is read in the lab. Its own independently
    // provisioned tombstone table is mandatory, including after restore.
    const exists=await select("SELECT name FROM sqlite_schema WHERE name='computer_historical_replay_fences' AND type='table'");
    return exists?.name==='computer_historical_replay_fences'&&
      !(await select('SELECT command_id FROM computer_historical_replay_fences WHERE command_id=? COLLATE NOCASE',[id]))&&
      (await historicalFenceClaimGuard(env,id)).ok===true;
  }
  async function readRow(id,status,mode='running'){
    if(approvedCommand&&id!==approvedCommand.commandId)return null;
    const row=await select('SELECT * FROM computer_commands WHERE id=? AND device_id=? AND status=?'+liveGate,[id,scope.device_id,status,...values]);
    if(!row||(approvedCommand&&row.plan_json!==approvedCommand.planJson)||!await historicalAllowed(row.id))return null;
    const plan=parse(row.plan_json);
    if(!validPlan(plan)||plan.steps[0].payload?.max3_worker_sha!==scope.source_sha)return null;
    if(plan.steps[0].action===GIT_ACTION&&(!approvedCommand?.isLive?.()||!labGitId(id)||
       typeof supervisorTelemetry!=='function'||typeof commitTestedTree!=='function'||
       plan.steps[0].id!=='sovereignty-1'||plan.steps[0].payload.owner_inference_deadline_ms!==approvedCommand.expiresAt||
       !await validLabGitPayload(plan.steps[0].payload)))return null;
    const fence=await readMax3CommandFence({env,row,plan,mode});
    if(!fence.ok||fence.required!==true||typeof fence.sql!=='string'||!fence.sql.startsWith(' AND ')||!Array.isArray(fence.bindings))return null;
    const device=await select('SELECT id,halted,metadata FROM computer_devices WHERE id=?',[scope.device_id]);
    if(!device||device.halted!==0||parse(device.metadata)?.remote_access_enabled!==true)return null;
    return {row,plan,fence,device};
  }
  function precise(c){return [c.row.id,scope.device_id,c.row.session_id,c.row.plan_json,...values,...c.fence.bindings,scope.device_id,c.device.metadata];}
  const fenced=c=>" WHERE id=? AND device_id=? AND session_id=? AND plan_json=?"+liveGate+c.fence.sql+deviceSql+noHistorical;
  // Only a native, nonce-bound signed sample (not a worker HTTP body)
  // can refresh live resource measurements in the actual listener. Never
  // create or elevate consent, assignment, profile, capabilities or grants.
  async function measuredRow(c,status){
    if(!supervisorTelemetry)return c; // fixture-only composition path
    if(!c||!["PENDING","RUNNING"].includes(status)||!approvedCommand?.isLive?.()||!await isAdmitted())return null;
    const sample=await supervisorTelemetry();
    const now=Date.now();
    if(!sample||Object.keys(sample).length!==4||!Number.isSafeInteger(sample.observed_at)||
      sample.observed_at>now||now-sample.observed_at>=10000||
      !Number.isFinite(sample.cpu_percent)||sample.cpu_percent<0||sample.cpu_percent>100||
      !Number.isSafeInteger(sample.free_ram_mb)||sample.free_ram_mb<0||
      typeof sample.on_battery!=='boolean'||!await isAdmitted())return null;
    const telemetry={...sample,user_busy:true,gpu_available:false,active_jobs:status==="RUNNING"?1:0};
    // The pending exact plan, native approval, consent and absence of
    // running commands are rechecked in the same SQL write. The snapshot
    // remains bound to its true observation time, never rewritten as fresh.
    const out=await write("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_telemetry',json(?),'$.engine_heartbeat_at',?)"+
      " WHERE id=? AND metadata=? AND halted=0 AND EXISTS(SELECT id FROM computer_commands WHERE id=? AND device_id=? AND session_id=? AND plan_json=? AND status=?"+liveGate+noHistorical+
      ") AND NOT EXISTS(SELECT 1 FROM computer_commands running WHERE running.device_id=? AND running.status='RUNNING' AND running.id<>?)",
      [JSON.stringify(telemetry),sample.observed_at,scope.device_id,c.device.metadata,c.row.id,scope.device_id,c.row.session_id,c.row.plan_json,status,...values,scope.device_id,status==='RUNNING'?c.row.id:'']);
    if(!changes(out)||!await isAdmitted())return null;
    // The full canonical command fence is subsequently evaluated by the
    // normal readiness/claim/control action; telemetry is not admission.
    if(status==='RUNNING'&&(sample.on_battery||sample.cpu_percent>=80))return null;
    const refreshed=await readRow(c.row.id,status);
    if(refreshed?.plan.steps[0].action===GIT_ACTION){
      const m=parse(refreshed.device.metadata);
      if(!supportsMax2OwnerProfiles(m)||m.local_compute_profile!=='performance'||m.local_compute_enabled!==true||
        !evaluateMeasuredOptionalCompute({telemetry:m.local_compute_telemetry,max2Device:m,enabled:true,
          profile:'performance',online:true}).allowed)return null;
    }
    return refreshed;
  }
  // The actual native listener is bound to an independently reserved
  // approval. Readiness is an authenticated observation, not a claim.
  // Never authorize an actual claim until this instance has passed it.
  let readyForClaim=false;
  async function readiness(){
    readyForClaim=false;
    if(!approvedCommand||!approvedCommand.isLive?.())return deny();
    const c=await measuredRow(await readRow(approvedCommand.commandId,'PENDING'),'PENDING');
    if(!c||!evaluateQueuedOptionalComputeClaim({plan:c.plan,device:c.device}).ok||!await isAdmitted())return deny();
    const exact=await select('SELECT id FROM computer_commands'+fenced(c)+
      " AND status='PENDING' AND NOT EXISTS (SELECT 1 FROM computer_commands running WHERE running.device_id=? AND running.status='RUNNING')",
      [...precise(c),scope.device_id]);
    if(!exact||!await isAdmitted()||!approvedCommand.isLive())return deny();
    readyForClaim=true;
    return reply(200,{ok:true,ready:true,command_id:c.row.id,plan_sha256:approvedCommand.planSha256,
      source_sha:scope.source_sha,model_digest:c.plan.steps[0].action===GIT_ACTION?env.MAX3_MIMO_MODEL_DIGEST:c.plan.steps[0].payload.model_digest,expires_at:approvedCommand.expiresAt});
  }
  async function claim(){
    if(approvedCommand){
      if(!readyForClaim||!approvedCommand.isLive?.())return deny();
      // One attempt per readiness, even if the request/result is lost.
      readyForClaim=false;
    }
    const commandSql=approvedCommand?' AND id=? AND plan_json=?':'';
    const commandValues=approvedCommand?[approvedCommand.commandId,approvedCommand.planJson]:[];
    const next=await select("SELECT id FROM computer_commands WHERE device_id=? AND status='PENDING'"+commandSql+liveGate+" ORDER BY created_at,id LIMIT 1",[scope.device_id,...commandValues,...values]);
    if(!next)return approvedCommand?deny():reply(200,{ok:true,halted:false,command:null});
    const c=await measuredRow(await readRow(next.id,'PENDING'),'PENDING');
    if(!c||!evaluateQueuedOptionalComputeClaim({plan:c.plan,device:c.device}).ok||!await isAdmitted())return deny();
    const update=await write("UPDATE computer_commands SET status='RUNNING',claimed_at="+nowSql+fenced(c)+
      " AND status='PENDING' AND NOT EXISTS (SELECT 1 FROM computer_commands running WHERE running.device_id=? AND running.status='RUNNING')",
      [...precise(c),scope.device_id]);
    if(!changes(update)||!await isAdmitted())return deny();
    const live=await select('SELECT id FROM computer_commands'+fenced(c)+" AND status='RUNNING'",precise(c));
    if(!live||!await isAdmitted())return deny();
    return reply(200,{ok:true,halted:false,command:{id:c.row.id,session_id:c.row.session_id,plan:c.plan}});
  }
  async function control(id){
    const c=await measuredRow(await readRow(id,'RUNNING'),'RUNNING');
    const permitted=!!c&&!!await select('SELECT id FROM computer_commands'+fenced(c)+" AND status='RUNNING'",precise(c))&&await isAdmitted();
    return reply(200,{ok:true,permitted,code:permitted?'AUTHORIZED':'MAX3_LAB_COMMAND_AUTHORITY_REFUSED'});
  }
  let signing=false;
  async function result(body,connected){
    if(signing)return deny();
    if(!body||typeof body.command_id!=='string'||idPattern.exec(body.command_id)?.[0]!==body.command_id||
      typeof body.ok!=='boolean'||Object.keys(body).some(k=>!['command_id','ok','result','error_code','receipt_recovery'].includes(k))||
      (body.receipt_recovery!==undefined&&body.receipt_recovery!=='quarantine-v1')||
      (body.error_code!=null&&(typeof body.error_code!=='string'||!/^[A-Z0-9_]{1,128}$/.test(body.error_code))))return deny();
    let c=await readRow(body.command_id,'RUNNING');
    if(!c){
      // A lost verified success response can be acknowledged once again,
      // but never redispatch or rewrite a terminal receipt.
      if(body.ok!==true||body.error_code!=null)return deny();
      const saved=await readRow(body.command_id,'SUCCEEDED','result');
      if(!saved||saved.row.error_code!==null||!await isAdmitted())return deny();
      if(saved.plan.steps[0].action===GIT_ACTION){
        const p=saved.plan.steps[0].payload,stored=parse(saved.row.result_json);
        if(!matchesEvidence(body.result,saved.row.id,p)||body.result.outputs[0].tree_sha!==stored.outputs[0].tree_sha||
           testTranscript(body.result.outputs[0])!==testTranscript(stored.outputs[0]))return deny();
        await commitTestedTree({id:saved.row.id,p,result:stored,verifyOnly:true});
        if(!await isAdmitted())return deny();
      }else if(saved.row.result_json!==JSON.stringify(body.result??null)||
        !evaluateOptionalAiResultProof({plan:saved.plan,result:body.result}).ok)return deny();
      const exact=await select('SELECT id FROM computer_commands'+fenced(saved)+
        " AND status='SUCCEEDED' AND result_json=? AND finished_at=? AND error_code IS NULL",
        [...precise(saved),saved.row.result_json,saved.row.finished_at]);
      return exact?reply(200,{ok:true,already_recorded:true}):deny();
    }
    if(!await isAdmitted())return deny();
    let terminal=body.result;
    if(c.plan.steps[0].action===GIT_ACTION&&body.ok){
      const id=c.row.id,p=c.plan.steps[0].payload;
      if(signing||connected?.()!==true||body.error_code!=null||!matchesEvidence(body.result,id,p))return deny();
      signing=true;
      try{
        const authorize=async()=>{
          if(connected()!==true)return false;
          const live=await measuredRow(await readRow(id,'RUNNING'),'RUNNING');
          if(!live||!await select('SELECT id FROM computer_commands'+fenced(live)+" AND status='RUNNING'",precise(live))||
             !await isAdmitted()||!approvedCommand.isLive()||connected()!==true)return false;
          c=live;
          return true;
        };
        if(!await authorize())return deny();
        terminal=await commitTestedTree({id,p,result:body.result,authorize});
        if(!matchesEvidence(terminal,id,p,terminal?.outputs?.[0]?.commit_sha)||
           !terminal.outputs[0].commit_sha||terminal.outputs[0].tree_sha!==body.result.outputs[0].tree_sha||
           testTranscript(terminal.outputs[0])!==testTranscript(body.result.outputs[0])||
           !await authorize()||connected()!==true)return deny();
        const out=await write("UPDATE computer_commands SET status='SUCCEEDED',finished_at="+nowSql+
          ",result_json=?,error_code=NULL"+fenced(c)+" AND status='RUNNING'",[JSON.stringify(terminal),...precise(c)]);
        return changes(out)?reply(200,{ok:true}):deny();
      }finally{signing=false;}
    }
    if(signing)return deny();
    if(body.ok&&(!evaluateOptionalAiResultDeadline({plan:c.plan}).ok||!evaluateOptionalAiResultProof({plan:c.plan,result:body.result}).ok||body.error_code!=null))return deny();
    const out=await write("UPDATE computer_commands SET status=?,finished_at="+nowSql+",result_json=?,error_code=?"+fenced(c)+" AND status='RUNNING'",
      [body.ok?'SUCCEEDED':'FAILED',JSON.stringify(body.result??null),body.error_code??null,...precise(c)]);
    return changes(out)?reply(200,{ok:true}):deny();
  }
  async function heartbeat(body){
    if(typeof body.remote_access_enabled!=='boolean'||typeof body.local_compute_enabled!=='boolean')return deny();
    if(!body.remote_access_enabled||!body.local_compute_enabled){
      // A negative local report may only revoke the current admission; a
      // subsequent positive heartbeat cannot re-enable it.
      await write('UPDATE max3_lab_command_admission SET enabled=0 WHERE singleton=1'+liveGate,values);
      return deny();
    }
    // Presence only, never accept client claims of permission, profile,
    // telemetry, key identity or owner consent. Native admission owns them.
    const out=await write("UPDATE computer_devices SET last_seen_at="+nowSql+",metadata=json_set(metadata,'$.engine_heartbeat_at',"+nowSql+") WHERE id=? AND halted=0 AND json_valid(metadata) AND json_extract(metadata,'$.remote_access_enabled')=1"+liveGate,[scope.device_id,...values]);
    return changes(out)?reply(200,{ok:true,server_time:Date.now()}):deny();
  }
  async function dispatchAuthorized({method,path,body}={},connected){
    try{
      if(!await isAdmitted()||!(body instanceof Uint8Array)||body.byteLength>2097152)return deny();
      if(method==='GET'&&body.byteLength===0){
        if(path==='/api/computer/v1/lab-ready')return await readiness();
        if(path==='/api/computer/v1/commands')return await claim();
        const match=/^\/api\/computer\/v1\/control-state\?command_id=([A-Za-z0-9._~-]{1,128})$/.exec(path);
        if(match&&match[0]===path)return await control(match[1]);
      }
      if(method==='POST'&&body.byteLength>0){
        const decoded=parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
        if(!decoded||typeof decoded!=='object'||Array.isArray(decoded))return deny();
        if(path==='/api/computer/v1/heartbeat')return await heartbeat(decoded);
        if(path==='/api/computer/v1/result')return await result(decoded,connected);
      }
    }catch{}
    return deny();
  }
  return Object.freeze({isAdmitted,dispatchAuthorized});
}
