import { inspectIndependentTeacherCandidate, captureIndependentInspectionTrust } from './independent-review-inspection.js';
import { independentTeacherSigningTuple } from './independent-teacher-exchange.js';
import { independentKeyIdentity, receiptBytes, receiptSha256, verifyIndependentSignature, checkReceiptLifetime } from '../security/independent-signed-receipt.js';

import { createCompanionTeacherReviewer, COMPANION_TEACHER_TRUST_FIELDS } from './companion-teacher-review.js';

const URL='https://teacher.internal/v1/review';
const SHA=/^[a-f0-9]{40}$/, HEX=/^[a-f0-9]{64}$/, ID=/^[a-zA-Z0-9_-]{1,80}$/;
const ASYNC_MAX_AGE=30*60_000;
const ASYNC_FIELDS=['MEL_COMPANION_TEACHER_ASYNC_ENABLED'];
const MAX_REQUEST=96*1024, MAX_RESPONSE=16*1024, MAX_EVIDENCE=64*1024;
const FIELDS=['MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED','MEL_INDEPENDENT_TEACHER_REVIEW_DB',
  'MEL_INDEPENDENT_TEACHER_PUBLIC_JWK','MEL_INDEPENDENT_TEACHER_KEY_SHA256',...COMPANION_TEACHER_TRUST_FIELDS,...ASYNC_FIELDS];
const fail=(status)=>{throw Object.assign(new Error('TEACHER_PRIVATE_REVIEW_REFUSED'),{status});};
const reject=status=>Response.json({error:'TEACHER_PRIVATE_REVIEW_REFUSED'},{status});
const encoder=new TextEncoder();
const exact=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(b).every(key=>a[key]===b[key]);

async function readBounded(request,signal) {
  if(!request.body?.getReader)fail(400);
  const reader=request.body.getReader(), bytes=new Uint8Array(MAX_REQUEST);let total=0;
  // Abort must settle a pending read even if the underlying transport ignores
  // its signal. Do not await cancellation: its own cleanup may be stalled.
  const cancel=()=>{void reader.cancel(signal.reason).catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    while(true){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      signal.throwIfAborted();
      if(done)break;
      if(!(value instanceof Uint8Array)||!value.byteLength)fail(400);
      if(value.byteLength>MAX_REQUEST-total)fail(413);
      bytes.set(value,total);total+=value.byteLength;
    }
  }finally{signal.removeEventListener('abort',cancel);void reader.cancel().catch(()=>{});reader.releaseLock();}
  return bytes.subarray(0,total);
}

// Composition root for an independently administered, private service only.
// Authorizer checks authenticated caller and current operational permission;
// reviewer reads the pinned candidate, signer holds the independent key.
// No default provider, route, authority, credential or replay path exists.
export function createIndependentTeacherPrivateEndpoint({env={},authorize,review,sign,getAuthorizationEpoch,fetchImpl=fetch}={}) {
  return {async fetch(request) {
    if(!(request instanceof Request)||![URL,URL+'/dispatch',URL+'/complete'].includes(request.url)||request.method!=='POST')return reject(404);
    const phase=request.url===URL?'sync':request.url===URL+'/dispatch'?'dispatch':'complete';
    const asyncMode=phase!=='sync';
    if(asyncMode&&(env.MEL_COMPANION_TEACHER_ASYNC_ENABLED!=='true'||env.MEL_COMPANION_TEACHER_ENABLED!=='true'||
      typeof getAuthorizationEpoch!=='function'))return reject(503);
    if(request.headers.get('content-type')!=='application/json')return reject(415);
    const companionSelected=env.MEL_COMPANION_TEACHER_ENABLED==='true';
    const selectedReview = companionSelected ? createCompanionTeacherReviewer({env}) : review;
    if(env.MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED!=='true'||typeof authorize!=='function'||
      typeof selectedReview!=='function'||typeof sign!=='function'||!env.MEL_INDEPENDENT_TEACHER_REVIEW_DB?.prepare||
      !env.MEL_GITHUB_REPOSITORY||!env.MEL_GITHUB_BRANCH||!HEX.test(env.MEL_INDEPENDENT_TEACHER_KEY_SHA256||''))return reject(503);
    const db=env.MEL_INDEPENDENT_TEACHER_REVIEW_DB, keySha=env.MEL_INDEPENDENT_TEACHER_KEY_SHA256;
    const captured=FIELDS.map(field=>env[field]), gitGuard=captureIndependentInspectionTrust(env);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(25_000)]);
    const guard=()=>{
      signal.throwIfAborted();gitGuard();
      if(!FIELDS.every((field,i)=>env[field]===captured[i]))fail(409);
    };
    let onAbort;
    const veto=new Promise((_,reject)=>{onAbort=()=>reject(signal.reason);signal.addEventListener('abort',onAbort,{once:true});});
    const process=async()=>{
      guard();
      const jwk=JSON.parse(env.MEL_INDEPENDENT_TEACHER_PUBLIC_JWK);
      if(await independentKeyIdentity(jwk)!==keySha)fail(503);
      await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y},{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
      guard();
      const bytes=await readBounded(request,signal);
      const digest=await receiptSha256(bytes);
      if(request.headers.get('x-mel-request-sha256')!==digest)fail(400);
      let r;try{r=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail(400);}
      if(r?.type!=='MEL_TEACHER_REVIEW_REQUEST'||r.version!==2||!ID.test(r.request_id||'')||
        !SHA.test(r.target_sha||'')||r.candidate?.sha!==r.target_sha||
        r.candidate.repository!==env.MEL_GITHUB_REPOSITORY||
        r.inspection?.status!=='COMPLETE'||r.inspection?.candidate_sha!==r.target_sha||
        r.inspection?.candidate_head_after!==r.target_sha||r.inspection?.candidate_remote_verified!==true||
        !Array.isArray(r.inspection?.evidence)||!r.inspection.evidence.length||r.inspection.evidence.length>8)fail(400);
      // Immutable correlation metadata only; no client-supplied verdict or authority.
      const identity=Object.freeze({request_id:r.request_id,target_sha:r.target_sha,request_sha256:digest,
        repository:r.candidate.repository,branch:r.candidate.branch});
      let epoch;
      const authorized=async()=>{
        guard();
        if(await authorize({request,identity,signal})!==true)fail(403);
        guard();
        if(asyncMode){
          const current=await getAuthorizationEpoch({request,identity,signal});guard();
          if(typeof current!=='string'||!ID.test(current))fail(403);
          if(epoch===undefined)epoch=current;
          else if(epoch!==current)fail(403);
        }
      };
      await authorized();
      const verified=await inspectIndependentTeacherCandidate({env,job:{candidate_branch:identity.branch},
        candidate:r.candidate,requested:{status:'COMPLETE',evidence:r.inspection.evidence.map(e=>({path:e?.path}))},
        signal,fetchImpl:async(url,init)=>{guard();const response=await fetchImpl(url,init);guard();return response;}});
      guard();
      if(verified.inspection.evidence.length!==r.inspection.evidence.length||
        !verified.inspection.evidence.every((e,i)=>exact(r.inspection.evidence[i],e)))fail(409);
      await authorized();
      // Only public trust anchors/identity are persisted, never tokens or
      // callback identities. Rotation invalidates a request across instances.
      const trustSha=asyncMode?await receiptSha256(receiptBytes([
        keySha,env.MEL_COMPANION_TEACHER_KEY_SHA256,env.MEL_COMPANION_TEACHER_OAUTH_ISSUER,
        env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE,env.MEL_COMPANION_TEACHER_OAUTH_SUBJECT,
        identity.repository,identity.branch])):null;
      guard();
      const pending=()=>Response.json({status:'PENDING',request_id:identity.request_id,target_sha:identity.target_sha,
        request_sha256:digest},{status:202,headers:{'cache-control':'no-store'}});
      let claimedAt=Date.now(), expiresAt=claimedAt+ASYNC_MAX_AGE;
      if(phase==='complete'){
        const row=await db.prepare(`SELECT a.claimed_at,a.expires_at,a.epoch,a.trust_sha256,a.state
          FROM independent_teacher_async_ledger a JOIN independent_teacher_review_ledger r
          ON a.request_id=r.request_id AND a.request_sha256=r.request_sha256 AND a.target_sha=r.target_sha
          WHERE a.request_id=? AND a.request_sha256=? AND a.target_sha=? AND r.key_sha256=?
          AND r.state='CLAIMED_NON_REPLAYABLE'`).bind(identity.request_id,digest,identity.target_sha,keySha).first();
        guard();
        if(!row||row.state!=='PENDING'||row.epoch!==epoch||row.trust_sha256!==trustSha||
          !Number.isSafeInteger(row.claimed_at)||!Number.isSafeInteger(row.expires_at)||
          row.claimed_at> Date.now()||row.expires_at<=Date.now()||row.expires_at-row.claimed_at!==ASYNC_MAX_AGE)fail(409);
        claimedAt=row.claimed_at;expiresAt=row.expires_at;
      }else{
        const claim=await db.prepare(`INSERT INTO independent_teacher_review_ledger
          (request_id,target_sha,request_sha256,key_sha256,claimed_at,state)
          VALUES (?,?,?,?,?,'CLAIMED_NON_REPLAYABLE') ON CONFLICT(request_id) DO NOTHING`)
          .bind(identity.request_id,identity.target_sha,digest,keySha,claimedAt).run();
        guard();
        if(claim?.success!==true||claim.meta?.changes!==1)fail(409);
        if(phase==='dispatch'){
          await authorized();
          const queued=await db.prepare(`INSERT INTO independent_teacher_async_ledger
            (request_id,request_sha256,target_sha,trust_sha256,epoch,claimed_at,expires_at,state)
            VALUES (?,?,?,?,?,?,?,'DISPATCHING') ON CONFLICT(request_id) DO NOTHING`)
            .bind(identity.request_id,digest,identity.target_sha,trustSha,epoch,claimedAt,expiresAt).run();
          guard();if(queued?.success!==true||queued.meta?.changes!==1)fail(409);
        }
      }
      const checkExpiry=()=>{guard();if(asyncMode&&Date.now()>=expiresAt)fail(409);};
      await authorized();checkExpiry();
      // Dispatch once; completion is a status/read operation only. No fallback.
      const result=await selectedReview({identity,candidate:verified.candidate,inspection:verified.inspection,signal,phase,claimedAt});
      checkExpiry();if(asyncMode){await authorized();checkExpiry();}
      if(phase==='dispatch'){
        if(result?.status!=='PENDING')fail(502);
        const queued=await db.prepare(`UPDATE independent_teacher_async_ledger SET state='PENDING'
          WHERE request_id=? AND request_sha256=? AND state='DISPATCHING' AND epoch=? AND trust_sha256=? AND expires_at>?`)
          .bind(identity.request_id,digest,epoch,trustSha,Date.now()).run();
        checkExpiry();if(queued?.success!==true||queued.meta?.changes!==1)fail(409);
        await authorized();checkExpiry();return pending();
      }
      if(phase==='complete'&&result?.status==='PENDING')return pending();
      if(phase==='complete'){
        // Exactly one finalizer may reach the independent signer. Any
        // ambiguous failure after this CAS is permanently non-replayable.
        const finalizing=await db.prepare(`UPDATE independent_teacher_async_ledger SET state='FINALIZING'
          WHERE request_id=? AND request_sha256=? AND state='PENDING' AND epoch=? AND trust_sha256=? AND expires_at>?`)
          .bind(identity.request_id,digest,epoch,trustSha,Date.now()).run();
        checkExpiry();if(finalizing?.success!==true||finalizing.meta?.changes!==1)fail(409);
      }
      guard();
      if(!['APPROVE_PLAN','NEEDS_CHANGES','REJECT'].includes(result?.verdict)||
        typeof result.feedback!=='string'||result.feedback.length>4000||
        typeof result.evidence!=='string'||!result.evidence.trim()||encoder.encode(result.evidence).length>MAX_EVIDENCE)fail(502);
      const {verdict,feedback,evidence}=result;
      // Never extend a signed relay assertion's lifetime through finalization.
      const assertRelayFresh=()=>{
        if(companionSelected)checkReceiptLifetime(result.relay_issued_at,result.relay_expires_at,Date.now(),60_000);
      };
      assertRelayFresh();
      const evidenceSha=await receiptSha256(encoder.encode(evidence));
      await authorized();checkExpiry();
      assertRelayFresh();
      const issued=Date.now();
      const receipt={schema:'mel.teacher.independent-exchange/v1',key_sha256:keySha,request_id:identity.request_id,
        target_sha:identity.target_sha,request_sha256:digest,verdict,feedback,
        evidence_sha256:evidenceSha,issued_at:issued,expires_at:companionSelected?Math.min(issued+60_000,result.relay_expires_at):issued+60_000};
      const assertReceiptFresh=()=>{assertRelayFresh();checkReceiptLifetime(receipt.issued_at,receipt.expires_at,Date.now(),60_000);};
      assertReceiptFresh();
      const tuple=independentTeacherSigningTuple(receipt);
      receipt.signature=await sign({bytes:receiptBytes(tuple),identity,signal});
      checkExpiry();assertReceiptFresh();
      await verifyIndependentSignature({jwk,expectedKeySha256:keySha,tuple,signature:receipt.signature});
      checkExpiry();assertReceiptFresh();
      const body=JSON.stringify(receipt);
      if(encoder.encode(body).length>MAX_RESPONSE)fail(502);
      const receiptSha=await receiptSha256(receiptBytes([...tuple,receipt.signature]));
      await authorized();checkExpiry();
      assertReceiptFresh();
      const record=await db.prepare(`UPDATE independent_teacher_review_ledger SET state='REVIEWED_DIAGNOSTIC',
        evidence_sha256=?,evidence=?,receipt_sha256=? WHERE request_id=? AND request_sha256=? AND key_sha256=?
        AND state='CLAIMED_NON_REPLAYABLE'`).bind(evidenceSha,evidence,receiptSha,identity.request_id,digest,keySha).run();
      guard();
      if(record?.success!==true||record.meta?.changes!==1)fail(409);
      await authorized();checkExpiry();
      assertReceiptFresh();
      if(phase==='complete'){
        const done=await db.prepare(`UPDATE independent_teacher_async_ledger SET state='FINALIZED'
          WHERE request_id=? AND request_sha256=? AND state='FINALIZING' AND epoch=? AND trust_sha256=? AND expires_at>?`)
          .bind(identity.request_id,digest,epoch,trustSha,Date.now()).run();
        checkExpiry();if(done?.success!==true||done.meta?.changes!==1)fail(409);
        await authorized();checkExpiry();
      }
      assertReceiptFresh();
      return new Response(body,{status:200,headers:{'content-type':'application/json','cache-control':'no-store'}});
    };
    try{return await Promise.race([process(),veto]);}
    catch(error){return reject(signal.aborted?408:([400,403,409,413,415,502,503].includes(error?.status)?error.status:409));}
    finally{signal.removeEventListener('abort',onAbort);}
  }};
}
