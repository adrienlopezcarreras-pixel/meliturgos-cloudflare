// Independent Teacher receipt ingestion: a review permits private corpus
// assembly only. It never grants training, external transfer or action authority.
import { sha256Hex } from '../max3/sha256.js';
import { MIMO_FEEDBACK_KIND, mimoFeedbackEnabled } from './mimo-feedback-loop.js';

export const MIMO_REVIEW_KIND = 'MIMO_FEEDBACK_REVIEWED';
const SHA = /^sha256:[a-f0-9]{64}$/;
const FID = /^mimo-feedback:[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_.:@/-]{1,200}$/;
const GIT = /^[a-f0-9]{40}$/;
const SECRET = /(bearer\s+[a-z0-9._~+/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,}|(?:api[_ -]?key|token|password|secret|cookie|otp)\s*[:=]\s*[^\s,;]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const digest = value => 'sha256:' + sha256Hex(value);
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === names.split(',').sort().join(',');
const textOk = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 8000 && !SECRET.test(value);
const bytes = value => new TextEncoder().encode(value);
const reject = status => ({status,accepted:false,training_authorized:false,activation_authorized:false});
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function decode(value, max) {
  if (typeof value !== 'string' || value.length > max || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw Error('base64');
  const raw=atob(value);
  if (btoa(raw)!==value) throw Error('base64');
  return Uint8Array.from(raw, c=>c.charCodeAt(0));
}
async function reviewerKey(env) {
  const b64=env.MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64;
  const pin=env.MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256;
  if (!SHA.test(pin||'') || !b64) return null;
  try {
    const raw=decode(b64,1000);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),n=>n.toString(16).padStart(2,'0')).join('');
    if ('sha256:'+hash!==pin) return null;
    return await crypto.subtle.importKey('spki',raw,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  } catch { return null; }
}
function lessonValid(lesson, feedbackId, evidenceSha, commitSha) {
  return keys(lesson,'schema,feedback_id,source_sha,review_id,proof_sha256,synthetic,domain,messages')
    && lesson.schema==='mel.mimo-synthetic-feedback-lesson/v1' && lesson.feedback_id===feedbackId
    && (lesson.source_sha===evidenceSha || (GIT.test(commitSha||'') && lesson.source_sha===commitSha))
    && ID.test(lesson.review_id||'') && SHA.test(lesson.proof_sha256||'') && lesson.synthetic===true
    && ID.test(lesson.domain||'') && Array.isArray(lesson.messages) && lesson.messages.length===3
    && lesson.messages.every((m,i)=>keys(m,'role,content') && m.role===['system','user','assistant'][i] && textOk(m.content));
}
async function verifyEnvelope(env,envelope,source,publicKey) {
  if (!publicKey || !keys(envelope,'payload,signature_b64') || typeof envelope.payload!=='string' || envelope.payload.length>40000)
    return null;
  try {
    const payload=JSON.parse(envelope.payload);
    if (canonical(payload)!==envelope.payload || !keys(payload,'schema,owner,feedback_id,evidence_sha256,scope,lesson')
      || payload.schema!=='mel.mimo-feedback-review/v1' || payload.owner!==env.MELITURGOS_USER
      || !FID.test(payload.feedback_id||'') || source?.id!==payload.feedback_id
      || typeof source.evidence_json!=='string' || digest(source.evidence_json)!==payload.evidence_sha256) return null;
    const evidence=JSON.parse(source.evidence_json);
    if (evidence.id!==source.id || evidence.schema!=='mel.mimo-feedback/v1' || evidence.validation?.validated!==false
      || evidence.training_authorized!==false || !keys(payload.scope,'proof_reviewed,synthetic_privacy_reviewed,license_reviewed,private_corpus_only')
      || Object.values(payload.scope).some(v=>v!==true)
      || !lessonValid(payload.lesson,source.id,payload.evidence_sha256,evidence.source_ref?.commit_sha)) return null;
    const sig=decode(envelope.signature_b64,128);
    if(sig.length!==64 || !await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,sig,bytes(envelope.payload))) return null;
    return payload;
  } catch { return null; }
}
async function init(env, initialize) {
  if (initialize) return initialize();
  const { MentorMemoryRepository } = await import('./mentor-memory.js');
  return new MentorMemoryRepository(env.DB).init();
}
async function sourceRow(env,id) {
  return env.DB.prepare('SELECT id,evidence_json FROM mentor_lessons WHERE id=? AND kind=?')
    .bind(id,MIMO_FEEDBACK_KIND).first();
}
export async function ingestMimoFeedbackReview(env,envelope,{initialize=null,now=Date.now()}={}) {
  if (!mimoFeedbackEnabled(env) || !env?.DB?.prepare || !ID.test(env.MELITURGOS_USER||'')) return reject('MIMO_REVIEW_UNAVAILABLE');
  const key=await reviewerKey(env);
  if (!key) return reject('MIMO_REVIEW_INDEPENDENT_KEY_REQUIRED');
  try {
    await init(env,initialize);
    if (typeof envelope?.payload!=='string' || envelope.payload.length>40000) return reject('MIMO_REVIEW_INVALID');
    const id=JSON.parse(envelope.payload)?.feedback_id;
    if (!FID.test(id||'')) return reject('MIMO_REVIEW_INVALID');
    const source=await sourceRow(env,id);
    const payload=await verifyEnvelope(env,envelope,source,key);
    if (!payload) return reject('MIMO_REVIEW_SIGNATURE_OR_BINDING_INVALID');
    const reviewId='mimo-reviewed:'+id.slice('mimo-feedback:'.length);
    // Append-only. A later receipt cannot replace previously reviewed content.
    const receipt=JSON.stringify({envelope,validation:{validated:false},training_authorized:false});
    const result=await env.DB.prepare(`INSERT OR IGNORE INTO mentor_lessons
      (id,job_id,goal,kind,lesson,evidence_json,outcome,score,tags_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(reviewId,null,'MiMo synthetic feedback independently reviewed',
      MIMO_REVIEW_KIND,'Staging for private corpus only; not trusted recall or training approval.',
      receipt,'PENDING',0,'["mimo","reviewed","private-corpus"]',now).run();
    if(Number(result?.meta?.changes)!==1) return reject('MIMO_REVIEW_ALREADY_EXISTS');
    return {...reject('MIMO_REVIEW_STAGED_PRIVATE_CORPUS'),accepted:true,feedback_id:id,review_id:payload.lesson.review_id};
  } catch { return reject('MIMO_REVIEW_STORAGE_OR_FORMAT_ERROR'); }
}
export async function exportMimoFeedbackReviews(env,{after='',limit=50,initialize=null}={}) {
  const fail=status=>({...reject(status),lessons_jsonl:'',count:0});
  if (!mimoFeedbackEnabled(env)||!env?.DB?.prepare||!ID.test(env.MELITURGOS_USER||'')) return fail('MIMO_REVIEW_UNAVAILABLE');
  if (after && !/^mimo-reviewed:[a-f0-9]{64}$/.test(after)) return fail('MIMO_REVIEW_CURSOR_INVALID');
  const key=await reviewerKey(env);
  if(!key) return fail('MIMO_REVIEW_INDEPENDENT_KEY_REQUIRED');
  const size=Math.max(1,Math.min(100,Number.isSafeInteger(limit)?limit:50));
  try {
    await init(env,initialize);
    const result=await env.DB.prepare('SELECT id,evidence_json FROM mentor_lessons WHERE kind=? AND id>? ORDER BY id ASC LIMIT ?')
      .bind(MIMO_REVIEW_KIND,after,size).all();
    const rows=result.results||[],lessons=[];
    let rejected=0;
    for(const row of rows) {
      try {
        const receipt=JSON.parse(row.evidence_json);
        const id='mimo-feedback:'+row.id.slice('mimo-reviewed:'.length);
        const source=await sourceRow(env,id);
        const payload=await verifyEnvelope(env,receipt.envelope,source,key);
        if(!payload) {rejected++; continue;}
        lessons.push(canonical(payload.lesson)+'\n');
      } catch {rejected++;}
    }
    return {...reject('MIMO_REVIEW_EXPORT_PRIVATE_DRAFT'),count:lessons.length,rejected,
      lessons_jsonl:lessons.join(''),next_cursor:rows.length===size?rows.at(-1).id:null};
  } catch { return fail('MIMO_REVIEW_STORAGE_OR_FORMAT_ERROR'); }
}
