// Only the pinned GitHub job can consume a signed draft. No owner password,
// raw lesson, corpus, token or API key travels through this route.
import { sha256Hex } from '../max3/sha256.js';
import { authorizeGitHubActionsOidcRequest } from '../security/github-actions-oidc.js';
import { decideMimoKaggleCycle, mimoFeedbackEnabled } from './mimo-feedback-loop.js';
import { readDailyMimoReviewDraft } from './mimo-feedback-review.js';

const WORKFLOW='mimo-kaggle-reviewed.yml';
const REPO='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const SHA=/^sha256:[a-f0-9]{64}$/;
const HOLDOUT='sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492';
const controlHash=values=>sha256Hex(JSON.stringify(values));
const DAY=86400000;
const result=(status,ok=false)=>({ok,status,training_verified:false,activation_authorized:false});

async function snapshot(db) {
  const {readAutonomyControl,isLegacyOwnerMaxStop,autonomyControlCasValues}=await import('../evolution/autonomy-control.js');
  const {readMaintenanceFence}=await import('../maintenance/maintenance-gate.js');
  const c=await readAutonomyControl(db);
  if (!c || c.paused || c.owner_stopped || isLegacyOwnerMaxStop(c) || c.repair || c.repair_invalid ||
      !Number.isSafeInteger(c.owner_control_version) || c.owner_control_version<1 ||
      (await readMaintenanceFence(db)).paused) return null;
  const [id,ts,status,,metadata]=autonomyControlCasValues(c,{exact:true});
  if (!['RUNNING','MAX_AUTONOMY'].includes(status) || !JSON.parse(metadata)?.source) return null;
  return [id,ts,status,metadata];
}

// Internal helper after verified OIDC. The job enforces independent signature,
// input zip digests and live provider metadata. D1 independently checks the
// approved source, signer pin, sealed Teacher draft, STOP and global cadence.
export async function recordKaggleCycle(env,identity,body,{now=Date.now(),readDraft=readDailyMimoReviewDraft,control=snapshot}={}) {
  const db=env.DB;
  if (!db?.prepare || !Number.isSafeInteger(now) || now<1 ||
      identity?.repository!==REPO || identity.ref!=='refs/heads/main' ||
      identity.workflow_ref!==REPO+'/.github/workflows/'+WORKFLOW+'@refs/heads/main' ||
      !['schedule','workflow_dispatch'].includes(identity.event_name) ||
      !Number.isSafeInteger(identity.run_id) || identity.run_id<1 ||
      !/^[0-9a-f]{40}$/.test(identity.sha||'') || identity.sha!==env.MEL_MIMO_KAGGLE_SOURCE_SHA)
    return result('MIMO_KAGGLE_SOURCE_DENIED');
  const {run_id:runId,sha}=identity;
  if (['SUBMITTED','COMPLETE','ERROR','CANCELLED'].includes(body?.action)) {
    // STOP always allows recording a terminal observation, never a new launch.
    const from=body.action==='SUBMITTED'?'CLAIMED':'SUBMITTED';
    const write=await db.prepare(`UPDATE mimo_kaggle_cycles SET status=?,observed_at=?
      WHERE run_id=? AND source_sha=? AND kernel_id=? AND status=? AND started_at<=?`)
      .bind(body.action,now,runId,sha,body.kernel_id,from,now).run();
    return Number(write?.meta?.changes)===1?result(body.action,true):result('MIMO_KAGGLE_OBSERVATION_DENIED');
  }
  if (!['RESERVE','CLAIM'].includes(body?.action) || !mimoFeedbackEnabled(env) || env.MEL_MIMO_KAGGLE_ENABLED!=='true'
    || env.MEL_MIMO_FEEDBACK_DAILY_PREPARE==='false') return result('MIMO_KAGGLE_DISABLED');
  if (body.action==='CLAIM') {
    // Consume this exact reservation once, immediately before kernels_push.
    // A STOP followed by rearm also invalidates the original control digest.
    const current=await control(db);
    if (!current || current.length!==4) return result('MIMO_KAGGLE_STOPPED');
    const write=await db.prepare(`UPDATE mimo_kaggle_cycles SET status='CLAIMED',observed_at=?
      WHERE run_id=? AND source_sha=? AND kernel_id=? AND status='RESERVED'
      AND started_at BETWEEN ? AND ? AND control_sha256=?
      AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=? AND status=? AND metadata_json=?)
      AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence' AND upper(status)='PAUSED')`)
      .bind(now,runId,sha,body.kernel_id,now-120000,now,controlHash(current),...current).run();
    return Number(write?.meta?.changes)===1?result('CLAIMED',true):result('MIMO_KAGGLE_CLAIM_DENIED');
  }
  const b=body.bundle;
  const owner=env.MEL_MIMO_KAGGLE_OWNER;
  if (typeof owner!=='string' || !/^[a-z0-9_-]{1,64}$/.test(owner) ||
      !/^mimo-daily-draft:[a-f0-9]{64}$/.test(body.draft_id||'') ||
      !SHA.test(b?.approval_request_sha256||'') || !SHA.test(b.review_key_sha256||'') ||
      b.review_key_sha256!==env.MEL_MIMO_KAGGLE_BUNDLE_KEY_SHA256 ||
      b.activation_authorized!==false || b.holdout_sha256!==HOLDOUT ||
      typeof b.dataset_slug!=='string' || b.dataset_slug.split('/')[0]!==owner ||
      body.kernel_id!==owner+'/mel-mimo-'+b.approval_request_sha256.slice(7,23))
    return result('MIMO_KAGGLE_APPROVAL_DENIED');
  if (body.private!==true || !Number.isSafeInteger(body.remaining_seconds) ||
      body.remaining_seconds<3600 || body.remaining_seconds>108000 ||
      body.dataset_version!==b.dataset_version || !Number.isSafeInteger(body.observed_at) ||
      body.observed_at>now+5000 || body.observed_at<now-120000)
    return result('MIMO_KAGGLE_PROVIDER_UNVERIFIED');
  const before=await control(db);
  if (!before) return result('MIMO_KAGGLE_STOPPED');
  const draft=await readDraft(env,{draftId:body.draft_id});
  if (draft?.status!=='MIMO_DAILY_DRAFT_PRIVATE_JSONL' || draft.draft_id!==body.draft_id ||
      !SHA.test(draft.lessons_sha256||'') || draft.lessons_sha256!==body.lessons_sha256 ||
      draft.count!==b.new_verified_examples || draft.count>100) return result('MIMO_KAGGLE_DRAFT_MISMATCH');
  const last=await db.prepare('SELECT manifest_sha256,started_at,status FROM mimo_kaggle_cycles ORDER BY started_at DESC LIMIT 1').first();
  const decision=decideMimoKaggleCycle({bundle:b,priorRun:last,now,ownerEnabled:true,
    activeRun:['RESERVED','CLAIMED','SUBMITTED'].includes(last?.status),gpuQuotaVerified:true});
  if (!decision.dispatch) return result(decision.status);
  const after=await control(db);
  if (!after || after.length!==4 || JSON.stringify(after)!==JSON.stringify(before))
    return result('MIMO_KAGGLE_STOPPED');
  // The same SQL statement fences owner changes, maintenance and stale
  // eligibility reads. Never unlock an uncertain provider submission on time.
  const write=await db.prepare(`INSERT OR IGNORE INTO mimo_kaggle_cycles
    (draft_id,manifest_sha256,approval_sha256,dataset_sha256,run_id,control_sha256,source_sha,kernel_id,started_at,status,observed_at)
    SELECT ?,?,?,?,?,?,?,?,?,'RESERVED',?
    WHERE NOT EXISTS (SELECT 1 FROM mimo_kaggle_cycles WHERE started_at>? OR status IN ('RESERVED','CLAIMED','SUBMITTED'))
    AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=? AND status=? AND metadata_json=?)
    AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence' AND upper(status)='PAUSED')`)
    .bind(body.draft_id,b.manifest_sha256,b.approval_request_sha256,b.dataset_sha256,runId,controlHash(after),sha,body.kernel_id,
      now,now,now-DAY,...after).run();
  return Number(write?.meta?.changes)===1?result('RESERVED',true):result('MIMO_KAGGLE_ALREADY_RESERVED_OR_STOPPED');
}

export async function handleKaggleCycle(request,env) {
  const reply=(value,status)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
  if(request.method!=='POST')return reply(result('METHOD_NOT_ALLOWED'),405);
  const auth=await authorizeGitHubActionsOidcRequest(request,env,{audience:'mel-mimo-kaggle-v1',
    requiredFirstAttemptEnvironment:'preview',allowedWorkflows:[WORKFLOW],allowedWorkflowBranches:['main'],allowedEvents:['schedule','workflow_dispatch']});
  if(!auth.ok)return reply(result('MIMO_KAGGLE_OIDC_DENIED'),auth.status||403);
  try {
    const n=Number(request.headers.get('content-length'));
    if(!Number.isSafeInteger(n)||n<2||n>8192)return reply(result('MIMO_KAGGLE_LENGTH'),413);
    const raw=await request.arrayBuffer();
    if(raw.byteLength!==n)return reply(result('MIMO_KAGGLE_LENGTH'),413);
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    const r=await recordKaggleCycle(env,auth.identity,body);
    return reply(r,r.ok?200:409);
  } catch {return reply(result('MIMO_KAGGLE_UNAVAILABLE'),503);}
}
