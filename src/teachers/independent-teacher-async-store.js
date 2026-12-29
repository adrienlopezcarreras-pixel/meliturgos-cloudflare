import { receiptSha256 } from '../security/independent-signed-receipt.js';
import { requestIndependentTeacherReview } from './independent-teacher-exchange.js';
import { captureIndependentInspectionTrust } from './independent-review-inspection.js';
const ID=/^[A-Za-z0-9_-]{1,120}$/;
const HEX=/^[a-f0-9]{64}$/;
const AGE=30*60_000, MAX=96*1024;
const enc=new TextEncoder();
const PREVIEW_BRANCH=/^candidate\/teacher-preview-[A-Za-z0-9._/-]{1,140}$/;
export function isTeacherPreviewBranch(branch){return typeof branch==='string'&&branch.startsWith('candidate/teacher-preview-');}
export function requireTeacherPreviewStaged(env,job){
  const branch=job?.candidate_branch;
  if(env.MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED!=='true'||!PREVIEW_BRANCH.test(branch||'')||
    branch.includes('..')||branch.includes('//')||env.MEL_GITHUB_BRANCH!==branch||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.MEL_GITHUB_REPOSITORY||''))fail();
}

const fail=()=>{throw Object.assign(new Error('TEACHER_ASYNC_JOB_REQUEST_REFUSED'),{status:409});};

// Only authenticated server-owned job IDs may reach these helpers. The
// record is immutable; neither failed dispatch nor a completion failure
// deletes it. A new review requires a fresh authorized job identity.
function capture(env,job){
  const db=env.MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB, service=env.MEL_INDEPENDENT_TEACHER_SERVICE,
    signer=env.MEL_INDEPENDENT_TEACHER_KEY_SHA256, flag=env.MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED;
  const previewFlag=env.MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED,
    repo=env.MEL_GITHUB_REPOSITORY,githubBranch=env.MEL_GITHUB_BRANCH,
    exchange=env.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED,publicKey=env.MEL_INDEPENDENT_TEACHER_PUBLIC_JWK;
  const jobId=job?.id, branch=job?.candidate_branch, target=job?.optional_context?.target_sha;
  if(flag!=='true'||!db?.prepare||!service?.fetch||!HEX.test(signer||'')||!ID.test(jobId||'')||
    typeof branch!=='string'||!branch.startsWith('candidate/')||typeof target!=='string'||! /^[a-f0-9]{40}$/.test(target))fail();
  const checkInspection=isTeacherPreviewBranch(branch)?captureIndependentInspectionTrust(env):null;
  const guard=()=>{
    if(env.MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB!==db||env.MEL_INDEPENDENT_TEACHER_SERVICE!==service||
      env.MEL_INDEPENDENT_TEACHER_KEY_SHA256!==signer||env.MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED!==flag||
      env.MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED!==previewFlag||
      (isTeacherPreviewBranch(branch)&&(env.MEL_GITHUB_REPOSITORY!==repo||env.MEL_GITHUB_BRANCH!==githubBranch||
        env.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED!==exchange||env.MEL_INDEPENDENT_TEACHER_PUBLIC_JWK!==publicKey))||
      job.id!==jobId||job.candidate_branch!==branch||job.optional_context?.target_sha!==target)fail();
    checkInspection?.();
  };
  return {db,signer,jobId,branch,target,repo,guard};
}
export function createIndependentTeacherAsyncJobStore({env={},job,now=()=>Date.now()}={}){
  const {db,signer,jobId,branch,target,repo,guard}=capture(env,job);
  const check=(request,body)=>{
    if(request?.candidate?.branch!==branch||request?.candidate?.sha!==target||request.target_sha!==target||
      (isTeacherPreviewBranch(branch)&&request?.candidate?.repository!==repo)||
      !ID.test(request.request_id||'')||typeof body!=='string'||enc.encode(body).length>MAX)fail();
  };
  return {
    async persist({requestBody,requestSha256,signal}={}){
      signal?.throwIfAborted();guard();
      const request=JSON.parse(requestBody);check(request,requestBody);
      const digest=await receiptSha256(enc.encode(requestBody));if(digest!==requestSha256)fail();
      if(isTeacherPreviewBranch(branch)){
        signal?.throwIfAborted();guard();requireTeacherPreviewStaged(env,job);
        // Check the separately migrated marker before reserving an immutable
        // job. Once persisted, even a failed marker write must not be retried.
        const schema=await db.prepare(`SELECT COUNT(*) AS required_columns
          FROM pragma_table_info('independent_teacher_preview_dispatch')
          WHERE name IN ('job_id','request_id','request_sha256','claimed_at')
            AND EXISTS (SELECT 1 FROM sqlite_master
              WHERE type='table' AND name='independent_teacher_preview_dispatch')`).first();
        signal?.throwIfAborted();guard();
        if(schema?.required_columns!==4)fail();
      }
      const created=now();if(!Number.isSafeInteger(created)||created<=0)fail();
      signal?.throwIfAborted();guard();
      const result=await db.prepare(`INSERT INTO independent_teacher_async_request
        (job_id,request_id,target_sha,request_sha256,request_body,signer_key_sha256,created_at,expires_at)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
        .bind(jobId,request.request_id,target,digest,requestBody,signer,created,created+AGE).run();
      signal?.throwIfAborted();guard();
      return result?.success===true&&result.meta?.changes===1;
    },
    async markPreviewPrepared({request,requestSha256,signal}={}){
      signal?.throwIfAborted();guard();requireTeacherPreviewStaged(env,job);
      check(request,JSON.stringify(request));
      if(await receiptSha256(enc.encode(JSON.stringify(request)))!==requestSha256)fail();
      signal?.throwIfAborted();guard();
      const result=await db.prepare(`INSERT INTO independent_teacher_preview_dispatch (job_id,request_id,request_sha256)
        SELECT job_id,request_id,request_sha256 FROM independent_teacher_async_request
        WHERE job_id=? AND request_id=? AND request_sha256=? AND target_sha=? AND signer_key_sha256=?
        ON CONFLICT DO NOTHING`).bind(jobId,request.request_id,requestSha256,target,signer).run();
      signal?.throwIfAborted();guard();
      if(result?.success!==true||result.meta?.changes!==1)fail();
    },
    async claimPreviewDispatch({request,signal}={}){
      signal?.throwIfAborted();guard();requireTeacherPreviewStaged(env,job);
      check(request,JSON.stringify(request));
      const digest=await receiptSha256(enc.encode(JSON.stringify(request)));
      const current=now();if(!Number.isSafeInteger(current)||current<=0)fail();
      signal?.throwIfAborted();guard();
      const result=await db.prepare(`UPDATE independent_teacher_preview_dispatch SET claimed_at=?
        WHERE job_id=? AND request_id=? AND request_sha256=? AND claimed_at IS NULL
          AND EXISTS (SELECT 1 FROM independent_teacher_async_request
            WHERE job_id=? AND request_id=? AND request_sha256=? AND target_sha=? AND signer_key_sha256=?
              AND created_at<=? AND expires_at>?)`).bind(current,jobId,request.request_id,digest,
            jobId,request.request_id,digest,target,signer,current,current).run();
      signal?.throwIfAborted();guard();
      if(result?.success!==true||result.meta?.changes!==1)fail();
    },
    async assertPreviewClaimed({request,signal}={}){
      signal?.throwIfAborted();guard();requireTeacherPreviewStaged(env,job);
      const digest=await receiptSha256(enc.encode(JSON.stringify(request)));
      signal?.throwIfAborted();guard();
      const row=await db.prepare(`SELECT claimed_at FROM independent_teacher_preview_dispatch
        WHERE job_id=? AND request_id=? AND request_sha256=?`).bind(jobId,request.request_id,digest).first();
      signal?.throwIfAborted();guard();
      if(!Number.isSafeInteger(row?.claimed_at)||row.claimed_at<=0)fail();
    },
    async load({signal}={}){
      signal?.throwIfAborted();guard();
      const row=await db.prepare('SELECT * FROM independent_teacher_async_request WHERE job_id=?').bind(jobId).first();
      signal?.throwIfAborted();guard();
      const current=now();
      if(!row||row.job_id!==jobId||row.signer_key_sha256!==signer||row.target_sha!==target||
        !Number.isSafeInteger(row.created_at)||!Number.isSafeInteger(row.expires_at)||row.created_at>current||
        row.expires_at<=current||row.expires_at-row.created_at!==AGE)fail();
      const request=JSON.parse(row.request_body);check(request,row.request_body);
      if(request.request_id!==row.request_id||JSON.stringify(request)!==row.request_body||
        await receiptSha256(enc.encode(row.request_body))!==row.request_sha256)fail();
      signal?.throwIfAborted();guard();return request;
    }
  };
}
// Explicit server-owned dispatch of an immutable Preview request after the
// operator has independently admitted the exact ID/digest. The local claim
// is permanent, even if the private service refuses or the result is unknown.
export async function dispatchPreparedIndependentTeacherQualification({env={},job,signal}={}){
  requireTeacherPreviewStaged(env,job);
  const store=createIndependentTeacherAsyncJobStore({env,job});
  const request=await store.load({signal});
  await store.claimPreviewDispatch({request,signal});
  signal?.throwIfAborted();
  return requestIndependentTeacherReview({env,request,phase:'dispatch',signal});
}

export async function continueIndependentTeacherQualification({env={},job,signal}={}){
  const store=createIndependentTeacherAsyncJobStore({env,job});
  const request=await store.load({signal});
  if(isTeacherPreviewBranch(job?.candidate_branch))await store.assertPreviewClaimed({request,signal});
  return requestIndependentTeacherReview({env,request,phase:'complete',signal});
}
