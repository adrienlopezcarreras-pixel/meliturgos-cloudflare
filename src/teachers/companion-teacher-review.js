import { independentKeyIdentity, receiptBytes, receiptSha256, sameReceiptKeys,
  verifyIndependentSignature, checkReceiptLifetime } from '../security/independent-signed-receipt.js';

// Private operator-provisioned binding. Neither an ordinary owner consultation
// nor a Windows command receipt can satisfy this protocol.
const RELAY_URL = 'https://companion-teacher.internal/v1/review';
const PENDING_FIELDS = ['schema','provider','request_id','target_sha','request_sha256','manifest_sha256','status'];
const DOMAIN = 'mel.teacher.companion-review/v1';
const SCOPE = 'mel:teacher:review';
const MAX = 48 * 1024;
const HEX = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const enc = new TextEncoder();
const FIELDS = ['schema','provider','key_sha256','request_id','target_sha','request_sha256','manifest_sha256',
  'issuer','audience','subject','scope','verdict','feedback','evidence','issued_at','expires_at','signature'];
export const COMPANION_TEACHER_TRUST_FIELDS = Object.freeze(['MEL_COMPANION_TEACHER_ENABLED','MEL_COMPANION_TEACHER_SERVICE','MEL_COMPANION_TEACHER_PUBLIC_JWK',
  'MEL_COMPANION_TEACHER_KEY_SHA256','MEL_COMPANION_TEACHER_OAUTH_ISSUER','MEL_COMPANION_TEACHER_OAUTH_AUDIENCE',
  'MEL_COMPANION_TEACHER_OAUTH_SUBJECT','MEL_INDEPENDENT_TEACHER_KEY_SHA256']);
const fail = code => { throw Object.assign(new Error(code), { code, status: 409 }); };
const exactHttps = value => {
  try { const u = new URL(value); return typeof value === 'string' && u.protocol === 'https:' &&
    !u.username && !u.password && !u.search && !u.hash && value.length <= 300; }
  catch { return false; }
};
export const companionTeacherSigningTuple = r => [DOMAIN,r.provider,r.key_sha256,r.request_id,r.target_sha,
  r.request_sha256,r.manifest_sha256,r.issuer,r.audience,r.subject,r.scope,r.verdict,r.feedback,r.evidence,r.issued_at,r.expires_at];

async function readReply(response, signal, status=200) {
  if (response?.status !== status || response.redirected || !response.body?.getReader ||
    response.headers.get('content-type')?.split(';')[0] !== 'application/json') fail('COMPANION_TEACHER_RESPONSE_INVALID');
  const reader = response.body.getReader(), bytes = new Uint8Array(MAX); let n = 0;
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort',cancel,{once:true});
  try {
    for (;;) {
      signal.throwIfAborted(); const {done,value} = await reader.read(); signal.throwIfAborted();
      if (done) break;
      if (!(value instanceof Uint8Array) || !value.byteLength || value.byteLength > MAX-n) fail('COMPANION_TEACHER_RESPONSE_SIZE');
      bytes.set(value,n); n+=value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n)));
  } finally { signal.removeEventListener('abort',cancel); void reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

// Called only after the canonical endpoint has independently inspected Git
// and consumed its non-replayable claim. The relay attests actual authenticated
// ChatGPT reviewer identity, evidence and exact manifest, not an owner reply.
// This adapter does not issue OAuth credentials, sign final receipts or grant
// authority. A pending/expired interactive review is a refusal, never retried.
export function createCompanionTeacherReviewer({env={},now=()=>Date.now(),timeoutMs=20_000}={}) {
  return async ({identity,candidate,inspection,signal:callerSignal,phase='sync',claimedAt}={}) => {
    if(!['sync','dispatch','complete'].includes(phase))fail('COMPANION_TEACHER_PHASE_INVALID');
    if(phase!=='sync'&&(!Number.isSafeInteger(claimedAt)||claimedAt<=0||claimedAt>now()))fail('COMPANION_TEACHER_CLAIM_INVALID');
    const captured=COMPANION_TEACHER_TRUST_FIELDS.map(k=>env[k]);
    const [enabled,service,keyConfig,key,issuer,audience,subject,signerKey]=captured;
    if(enabled!=='true'||typeof service?.fetch!=='function'||!HEX.test(key||'')||!HEX.test(signerKey||'')||key===signerKey||
      !exactHttps(issuer)||!exactHttps(audience)||typeof subject!=='string'||!subject.trim()||subject.length>200||
      !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>20_000) fail('COMPANION_TEACHER_NOT_CONFIGURED');
    callerSignal?.throwIfAborted();
    const timer=AbortSignal.timeout(timeoutMs), signal=callerSignal?AbortSignal.any([callerSignal,timer]):timer;
    const guard=()=>{signal.throwIfAborted();if(!COMPANION_TEACHER_TRUST_FIELDS.every((k,i)=>env[k]===captured[i]))fail('COMPANION_TEACHER_TRUST_CHANGED');};
    let abort;
    const veto=new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});});
    const run=async()=>{
      guard();
      const jwk=JSON.parse(keyConfig);
      if(await independentKeyIdentity(jwk)!==key)fail('COMPANION_TEACHER_KEY_MISMATCH');
      guard();
      if(!ID.test(identity?.request_id||'')||!SHA.test(identity?.target_sha||'')||!HEX.test(identity?.request_sha256||'')||
        candidate?.sha!==identity.target_sha||candidate.repository!==identity.repository||candidate.branch!==identity.branch||
        inspection?.status!=='COMPLETE'||inspection.candidate_sha!==identity.target_sha||
        inspection.candidate_head_after!==identity.target_sha||inspection.candidate_remote_verified!==true||
        !Array.isArray(inspection.evidence)||!inspection.evidence.length||inspection.evidence.length>8) fail('COMPANION_TEACHER_REQUEST_INVALID');
      const files=inspection.evidence.map(e=>{
        if(e?.kind!=='CODE_READ'||typeof e.path!=='string'||!e.path||e.path.length>240||e.path.includes('..')||
          !SHA.test(e.sha||'')||!Number.isSafeInteger(e.bytes)||e.bytes<=0||e.repository!==identity.repository||
          e.branch!==identity.branch||e.source_ref!==identity.target_sha)fail('COMPANION_TEACHER_REQUEST_INVALID');
        return {path:e.path,sha:e.sha,bytes:e.bytes};
      });
      if(new Set(files.map(e=>e.path)).size!==files.length)fail('COMPANION_TEACHER_REQUEST_INVALID');
      // Only verified metadata crosses the binding. No OAuth token, code body,
      // caller prompt, grant, credential or arbitrary URL can be forwarded.
      const manifest={repository:candidate.repository,branch:candidate.branch,target_sha:candidate.sha,files};
      const manifestSha=await receiptSha256(enc.encode(JSON.stringify(manifest)));
      const request={schema:DOMAIN,provider:'chatgpt-companion',request_id:identity.request_id,target_sha:identity.target_sha,
        request_sha256:identity.request_sha256,manifest_sha256:manifestSha,manifest};
      const started=now();guard();
      const response=await service.fetch(RELAY_URL+(phase==='sync'?'':'/'+phase),{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify(request),signal,redirect:'manual'});
      guard();
      const pending=response?.status===202;
      if(pending&&phase==='sync')fail('COMPANION_TEACHER_RESPONSE_INVALID');
      if(!pending&&phase==='dispatch')fail('COMPANION_TEACHER_RESPONSE_INVALID');
      const r=await readReply(response,signal,pending?202:200);guard();
      if(pending){
        if(!sameReceiptKeys(r,PENDING_FIELDS)||r.schema!==DOMAIN||r.provider!=='chatgpt-companion'||
          r.request_id!==request.request_id||r.target_sha!==request.target_sha||r.request_sha256!==request.request_sha256||
          r.manifest_sha256!==manifestSha||r.status!=='PENDING')fail('COMPANION_TEACHER_PROOF_MISMATCH');
        return {status:'PENDING'};
      }
      if(!sameReceiptKeys(r,FIELDS)||r.schema!==DOMAIN||r.provider!=='chatgpt-companion'||r.key_sha256!==key||
        r.request_id!==request.request_id||r.target_sha!==request.target_sha||r.request_sha256!==request.request_sha256||
        r.manifest_sha256!==manifestSha||r.issuer!==issuer||r.audience!==audience||r.subject!==subject||r.scope!==SCOPE||
        !['APPROVE_PLAN','NEEDS_CHANGES','REJECT'].includes(r.verdict)||typeof r.feedback!=='string'||r.feedback.length>4000||
        typeof r.evidence!=='string'||!r.evidence.trim())fail('COMPANION_TEACHER_PROOF_MISMATCH');
      checkReceiptLifetime(r.issued_at,r.expires_at,now(),60_000);
      if(r.issued_at<(phase==='complete'?claimedAt:started))fail('COMPANION_TEACHER_PROOF_STALE');
      await verifyIndependentSignature({jwk,expectedKeySha256:key,tuple:companionTeacherSigningTuple(r),signature:r.signature});
      guard();
      checkReceiptLifetime(r.issued_at,r.expires_at,now(),60_000);
      // Persist the signed relay assertion in the outer independent ledger,
      // not merely its feedback. Escape overhead may exceed the outer limit.
      const evidence=JSON.stringify(r);
      if(enc.encode(evidence).length>64*1024)fail('COMPANION_TEACHER_RESPONSE_SIZE');
      return {verdict:r.verdict,feedback:r.feedback,evidence,relay_issued_at:r.issued_at,relay_expires_at:r.expires_at};
    };
    try { return await Promise.race([run(),veto]); }
    finally { signal.removeEventListener('abort',abort); }
  };
}
