// Owner release lifecycle. This module never supplies owner authorization or
// a GitHub transport itself: both must be wired by an independently reviewed UI.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const REPOSITORY = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
export const WORKFLOW = 'deploy-cloudflare-release.yml';
export const MODE = 'companion_desktop';
export const TTL = 15 * 60_000;
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const STATES = new Set(['prepared', 'approved', 'revoked', 'submission_uncertain', 'submitted']);
function fail(code) { throw Object.assign(new Error(code), { code }); }
function validBranch(s) {
  return typeof s === 'string' && /^release\/[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(s)
    && !s.includes('..') && !s.includes('//') && !s.endsWith('/')
    && !s.split('/').some(x => x.startsWith('.') || x.endsWith('.lock') || x.endsWith('.'));
}
function fingerprint(p) {
  return createHash('sha256').update(JSON.stringify([p.id,p.repository,p.workflow,p.branch,p.sha,p.mode,p.createdAt,p.expiresAt])).digest('hex');
}
function checkPlan(p) {
  if (!p || !ID.test(p.id) || p.repository !== REPOSITORY || p.workflow !== WORKFLOW || p.mode !== MODE
    || !validBranch(p.branch) || !SHA.test(p.sha) || !Number.isSafeInteger(p.createdAt)
    || p.expiresAt !== p.createdAt + TTL || p.fingerprint !== fingerprint(p)) fail('RELEASE_PLAN_INVALID');
  return p;
}
// GitHub's head_sha is the workflow ref (main), not the release candidate.
// The immutable workflow run title binds the actual dispatch inputs to this
// plan. Never manufacture this evidence from the expected plan alone.
export function expectedOwnerRunName(p) {
  checkPlan(p);
  return 'MEL owner '+p.id+' '+p.sha+' '+p.branch+' d1a0s0b0m0o0p1';
}
function exactRun(p, run) {
  if (!run || !Number.isSafeInteger(run.id) || run.id <= 0) return false;
  const createdAt = Date.parse(run.created_at);
  const workflowPath = '.github/workflows/'+p.workflow;
  return run.repository?.full_name === p.repository
    && [workflowPath,workflowPath+'@refs/heads/main'].includes(run.path)
    && run.head_branch === 'main' && run.event === 'workflow_dispatch'
    && run.display_title === expectedOwnerRunName(p)
    && Number.isFinite(createdAt) && createdAt >= Math.floor(p.createdAt/1000)*1000;
}

function live(p, now) {
  if (!Number.isSafeInteger(now) || now < p.createdAt || now >= p.expiresAt) fail('RELEASE_PLAN_EXPIRED');
}

// Store contract: create(row), get(id), cas(id, version, nextRow). CAS must be
// atomic and durable. No production submission is possible with a missing adapter.
export function createOwnerReleaseService({ store, verifyPointer, authenticateOwner, dispatch, findRun, now = Date.now, newId = randomUUID }) {
  if (!store || !['create','get','cas'].every(k => typeof store[k] === 'function') || typeof verifyPointer !== 'function') fail('RELEASE_STORE_REQUIRED');
  async function load(id) {
    if (!ID.test(id)) fail('RELEASE_PLAN_ID_INVALID');
    const row = await store.get(id);
    if (!row) fail('RELEASE_PLAN_NOT_FOUND');
    checkPlan(row.plan);
    if (!STATES.has(row.state) || !Number.isSafeInteger(row.version)) fail('RELEASE_JOURNAL_INVALID');
    return {...row,plan:Object.freeze({...row.plan})};
  }
  async function move(row, patch) {
    const next = { ...row, ...patch, version: row.version + 1, updatedAt: now() };
    if (!await store.cas(row.plan.id, row.version, next)) fail('RELEASE_PLAN_CONCURRENT_CHANGE');
    return next;
  }
  async function verify(p) {
    if (await verifyPointer(p.branch,p.sha) !== true) fail('RELEASE_POINTER_MISMATCH');
  }
  async function owner(row, decision, assertion, suppliedFingerprint) {
    if (suppliedFingerprint !== row.plan.fingerprint) fail('RELEASE_FINGERPRINT_MISMATCH');
    if (typeof authenticateOwner !== 'function' || await authenticateOwner({decision, assertion, plan:row.plan}) !== true) fail('RELEASE_OWNER_APPROVAL_REQUIRED');
  }
  async function prepare(branch, sha) {
    if (!validBranch(branch) || !SHA.test(sha)) fail('RELEASE_CANDIDATE_INVALID');
    const createdAt = now();
    const plan = {id:newId(),repository:REPOSITORY,workflow:WORKFLOW,branch,sha,mode:MODE,createdAt,expiresAt:createdAt+TTL};
    plan.fingerprint = fingerprint(plan);
    Object.freeze(plan);
    checkPlan(plan); await verify(plan); live(plan,now());
    const row = {plan,state:'prepared',version:0,updatedAt:now(),runId:null,runHint:null,workflowResult:null};
    await store.create(row);
    return row;
  }
  async function approve(id, suppliedFingerprint, assertion) {
    const row = await load(id);
    if (row.state !== 'prepared') fail('RELEASE_PLAN_NOT_PREPARED');
    live(row.plan,now()); await owner(row,'approve',assertion,suppliedFingerprint);
    await verify(row.plan); live(row.plan,now());
    return move(row,{state:'approved',approvedAt:now()});
  }
  async function revoke(id, suppliedFingerprint, assertion) {
    const row = await load(id);
    if (!['prepared','approved'].includes(row.state)) fail('RELEASE_PLAN_NOT_REVOCABLE');
    await owner(row,'revoke',assertion,suppliedFingerprint);
    return move(row,{state:'revoked',revokedAt:now()});
  }
  async function submit(id, suppliedFingerprint, assertion) {
    const row = await load(id);
    if (row.state !== 'approved') fail('RELEASE_PLAN_NOT_APPROVED');
    if (typeof dispatch !== 'function' || typeof findRun !== 'function') fail('RELEASE_TRANSPORT_NOT_READY');
    live(row.plan,now()); await owner(row,'submit',assertion,suppliedFingerprint);
    await verify(row.plan); live(row.plan,now());
    // Write-ahead claim. A timeout, crash, or ambiguous result is never a retry grant.
    let claimed = await move(row,{state:'submission_uncertain',submissionStartedAt:now()});
    let receipt;
    try {
      live(row.plan,now());
      receipt = await dispatch({plan:row.plan,ref:'main',inputs:{release_branch:row.plan.branch,expected_sha:row.plan.sha,approval:'DEPLOY_APPROVED',companion_desktop_release:true,autonomous_release:false,companion_mcp_status_only:false,full_r2_backup:false,owner_max_autorelease:false,owner_start_after_verified_release:false,expected_owner_control_version:'',owner_release_plan_id:row.plan.id}});
    } catch { return claimed; }
    if (Number.isSafeInteger(receipt?.workflow_run_id) && receipt.workflow_run_id > 0) {
      claimed = await move(claimed,{runHint:receipt.workflow_run_id});
    }
    return reconcile(id);
  }
  async function reconcile(id) {
    const row = await load(id);
    if (!['submission_uncertain','submitted'].includes(row.state)) return row;
    if (typeof findRun !== 'function') return row;
    let found;
    try { found = await findRun({plan:row.plan,runHint:row.runId || row.runHint}); } catch { return row; }
    if (!Array.isArray(found)) return row;
    const matched = found.filter(run => exactRun(row.plan,run));
    if (matched.length !== 1) return row;
    const run = matched[0];
    if ((row.runId && row.runId !== run.id) || (row.runHint && row.runHint !== run.id)) return row;
    return move(row,{state:'submitted',runId:run.id,workflowResult:{status:run.status || 'unknown',conclusion:run.conclusion || null}});
  }
  return Object.freeze({prepare,approve,revoke,submit,reconcile,status:load});
}

// Local durable journal for the existing owner CLI. An abandoned lock is
// deliberately fail-closed: inspect the journal and GitHub before recovery.
export function createLocalReleaseJournal(directory) {
  mkdirSync(directory,{recursive:true,mode:0o700});
  function path(id) {
    if (!ID.test(id)) fail('RELEASE_PLAN_ID_INVALID');
    return join(directory,id+'.jsonl');
  }
  function get(id) {
    let raw;
    try {raw=readFileSync(path(id),'utf8');} catch(e) {if(e.code==='ENOENT')return null;throw e;}
    if (!raw.endsWith('\n')) fail('RELEASE_JOURNAL_TRUNCATED');
    let rows;
    try {rows=raw.trimEnd().split('\n').map(JSON.parse);} catch {fail('RELEASE_JOURNAL_INVALID');}
    const first=rows[0];
    if (!first || first.state!=='prepared') fail('RELEASE_JOURNAL_INVALID');
    for (const [i,row] of rows.entries()) {
      checkPlan(row.plan);
      if (row.plan.id!==id || row.plan.fingerprint!==first.plan.fingerprint || row.version!==i || !STATES.has(row.state)) fail('RELEASE_JOURNAL_INVALID');
    }
    return rows.at(-1);
  }
  function create(row) {
    checkPlan(row.plan);
    if(row.state!=='prepared'||row.version!==0)fail('RELEASE_JOURNAL_INVALID');
    writeFileSync(path(row.plan.id),JSON.stringify(row)+'\n',{flag:'wx',mode:0o600,flush:true});
  }
  function cas(id,version,next) {
    const filename=path(id),lock=filename+'.lock';
    try {mkdirSync(lock,{mode:0o700});} catch(e) {if(e.code==='EEXIST')return false;throw e;}
    try {
      const current=get(id);
      if (!current || current.version!==version) return false;
      checkPlan(next.plan);
      if (next.plan.id!==id || next.plan.fingerprint!==current.plan.fingerprint || next.version!==version+1 || !STATES.has(next.state)) fail('RELEASE_JOURNAL_INVALID');
      appendFileSync(filename,JSON.stringify(next)+'\n',{encoding:'utf8',flush:true});
      return true;
    } finally {rmdirSync(lock);}
  }
  return Object.freeze({get,create,cas});
}
