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
function lessonValid(lesson, feedbackId, evidenceSha, evidence) {
  // Match the offline reviewer's source selection on both ingest and export.
  const correction=evidence.source==='MAX3_CORRECTION_CANDIDATE';
  const expected=correction ? evidence.source_ref?.commit_sha : evidenceSha;
  if (correction && (typeof expected!=='string' || !GIT.test(expected))) return false;
  if (!correction && !['CHAT','GPT_ADVICE','MAX3'].includes(evidence.source)) return false;
  return keys(lesson,'schema,feedback_id,source_sha,review_id,proof_sha256,synthetic,domain,messages')
    && lesson.schema==='mel.mimo-synthetic-feedback-lesson/v1' && lesson.feedback_id===feedbackId
    && lesson.source_sha===expected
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
      || !lessonValid(payload.lesson,source.id,payload.evidence_sha256,evidence)) return null;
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
export async function exportMimoFeedbackReviews(env,{after='',limit=50}={}) {
  const fail=status=>({...reject(status),lessons_jsonl:'',count:0});
  if (!mimoFeedbackEnabled(env)||!env?.DB?.prepare||!ID.test(env.MELITURGOS_USER||'')) return fail('MIMO_REVIEW_UNAVAILABLE');
  if (after && !/^mimo-reviewed:[a-f0-9]{64}$/.test(after)) return fail('MIMO_REVIEW_CURSOR_INVALID');
  const key=await reviewerKey(env);
  if(!key) return fail('MIMO_REVIEW_INDEPENDENT_KEY_REQUIRED');
  const size=Math.max(1,Math.min(100,Number.isSafeInteger(limit)?limit:50));
  try {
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

// An hourly maintenance tick may stage one new daily private draft, never a
// GPU run. A complete staged draft is immutable, reconstructible and still
// needs the packager's independent bundle/destination approval.
export const MIMO_BATCH_KIND='MIMO_FEEDBACK_DAILY_DRAFT';
const DAY=86400000;
async function dailyAuthority(env) {
  try {
    const {getAutonomyControl,isLegacyOwnerMaxStop}=await import('../evolution/autonomy-control.js');
    const {readMaintenanceFence}=await import('../maintenance/maintenance-gate.js');
    const c=await getAutonomyControl(env.DB);
    return Boolean(c && !c.paused && !c.owner_stopped && !isLegacyOwnerMaxStop(c)
      && !c.repair && !c.repair_invalid && Number.isSafeInteger(c.owner_control_version)
      && c.owner_control_version>0 && !(await readMaintenanceFence(env.DB)).paused);
  } catch { return false; }
}
async function verifiedReviewRow(env,row,key) {
  try {
    if(!/^mimo-reviewed:[a-f0-9]{64}$/.test(row.id||'')) return null;
    const source=await sourceRow(env,'mimo-feedback:'+row.id.slice('mimo-reviewed:'.length));
    return await verifyEnvelope(env,JSON.parse(row.evidence_json).envelope,source,key);
  } catch { return null; }
}
// Comparison only. Preserve the signed text for the digest and export.
// Match common Python casefold differences and its decimal/whitespace classes.
// The packager still performs the full casefold and checks all dataset splits.
function dailyPromptKey(text) {
  return text.normalize('NFKC').toLowerCase().replace(/ß/g,'ss').replace(/ς/g,'σ')
    .replace(/[\p{White_Space}\u001c-\u001f]+/gu,' ').replace(/^ | $/g,'')
    .replace(/\p{Decimal_Number}+/gu,'<n>');
}
export async function stageDailyMimoReviewDraft(env,{initialize=null,authority=dailyAuthority,now=Date.now(),minExamples=20}={}) {
  const fail=status=>({...reject(status),staged:false});
  if(!mimoFeedbackEnabled(env)||env.MEL_MIMO_FEEDBACK_DAILY_PREPARE==='false'||!env?.DB?.prepare
    ||!Number.isSafeInteger(now)||now<1||!Number.isSafeInteger(minExamples)||minExamples<1||minExamples>100)
    return fail('MIMO_DAILY_DRAFT_DISABLED');
  const key=await reviewerKey(env);
  if(!key) return fail('MIMO_REVIEW_INDEPENDENT_KEY_REQUIRED');
  try {
    await init(env,initialize);
    if(!await authority(env))return fail('MIMO_DAILY_DRAFT_STOPPED');
    const latest=await env.DB.prepare('SELECT id,created_at FROM mentor_lessons WHERE kind=? ORDER BY created_at DESC LIMIT 1').bind(MIMO_BATCH_KIND).first();
    if(latest&&(!Number.isSafeInteger(latest.created_at)||now-latest.created_at<DAY))return fail('MIMO_DAILY_DRAFT_INTERVAL');
    const damaged=await env.DB.prepare(`SELECT id FROM mentor_lessons WHERE kind=? AND
      CASE WHEN json_valid(evidence_json) THEN COALESCE(json_type(evidence_json,'$.review_ids'),'invalid')!='array' ELSE 1 END LIMIT 1`).bind(MIMO_BATCH_KIND).first();
    if(damaged)return fail('MIMO_DAILY_DRAFT_RECONCILIATION_REQUIRED');
    // Do not select any receipt already staged. JSON membership is checked in
    // the same existing ledger; no raw prompts are copied into batch metadata.
    let cursor='',rows=[],lessons=[],ids=[],seen=new Set(),reviewIds=new Set(),rejected=0;
    for(let page=0;page<10&&ids.length<100;page++){
      const result=await env.DB.prepare(`SELECT r.id,r.evidence_json FROM mentor_lessons r
        WHERE r.kind=? AND r.id>? AND NOT EXISTS(
          SELECT 1 FROM mentor_lessons b,json_each(CASE WHEN json_valid(b.evidence_json) THEN b.evidence_json ELSE '{}' END,'$.review_ids') j
          WHERE b.kind=? AND j.value=r.id)
        ORDER BY r.id ASC LIMIT 100`).bind(MIMO_REVIEW_KIND,cursor,MIMO_BATCH_KIND).all();
      rows=result.results||[];
      for(const row of rows){
        const payload=await verifiedReviewRow(env,row,key);
        if(!payload||reviewIds.has(payload.lesson.review_id)){rejected++;continue;}
        const prompt=dailyPromptKey(payload.lesson.messages[1].content);
        if(seen.has(prompt)){rejected++;continue;}
        seen.add(prompt);reviewIds.add(payload.lesson.review_id);ids.push(row.id);lessons.push(canonical(payload.lesson)+'\n');
        if(ids.length===100)break;
      }
      if(rows.length<100)break;
      cursor=rows.at(-1).id;
    }
    if(ids.length<minExamples)return {...fail('MIMO_DAILY_DRAFT_NOT_ENOUGH_REVIEWS'),ready:ids.length,rejected};
    if(!await authority(env))return fail('MIMO_DAILY_DRAFT_STOPPED');
    const receipt={schema:'mel.mimo-feedback-daily-draft/v1',review_ids:ids,lessons_sha256:digest(lessons.join('')),
      count:ids.length,key_sha256:env.MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256,
      validation:{validated:false},training_authorized:false,activation_authorized:false};
    const id='mimo-daily-draft:'+sha256Hex(canonical(receipt));
    const result=await env.DB.prepare(`INSERT OR IGNORE INTO mentor_lessons
      (id,job_id,goal,kind,lesson,evidence_json,outcome,score,tags_json,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
        SELECT 1 FROM mentor_lessons WHERE kind=? AND created_at>?)`).bind(id,null,'MiMo daily private draft',
      MIMO_BATCH_KIND,'Await independent corpus approval; no training or export authority.',
      JSON.stringify(receipt),'PENDING',0,'["mimo","daily-draft"]',now,MIMO_BATCH_KIND,now-DAY).run();
    if(Number(result?.meta?.changes)!==1)return fail('MIMO_DAILY_DRAFT_ALREADY_STAGED');
    return {...fail('MIMO_DAILY_DRAFT_STAGED'),staged:true,draft_id:id,count:ids.length,lessons_sha256:receipt.lessons_sha256,rejected};
  } catch {return fail('MIMO_DAILY_DRAFT_STORAGE_UNAVAILABLE');}
}
export async function readDailyMimoReviewDraft(env,{draftId=""}={}) {
  const fail=status=>({...reject(status),lessons_jsonl:'',count:0});
  if(!mimoFeedbackEnabled(env)||!env?.DB?.prepare)return fail('MIMO_DAILY_DRAFT_DISABLED');
  if(draftId&&!/^mimo-daily-draft:[a-f0-9]{64}$/.test(draftId))return fail('MIMO_DAILY_DRAFT_ID_INVALID');
  const key=await reviewerKey(env);
  if(!key)return fail('MIMO_REVIEW_INDEPENDENT_KEY_REQUIRED');
  try {
    const row=draftId?await env.DB.prepare('SELECT id,evidence_json,created_at FROM mentor_lessons WHERE kind=? AND id=?').bind(MIMO_BATCH_KIND,draftId).first():
      await env.DB.prepare('SELECT id,evidence_json,created_at FROM mentor_lessons WHERE kind=? ORDER BY created_at DESC LIMIT 1').bind(MIMO_BATCH_KIND).first();
    if(!row)return fail('MIMO_DAILY_DRAFT_NOT_FOUND');
    const d=JSON.parse(row.evidence_json);
    if(d.schema!=='mel.mimo-feedback-daily-draft/v1'||!Array.isArray(d.review_ids)||d.review_ids.length!==d.count
      ||d.count<1||d.count>100||new Set(d.review_ids).size!==d.count||d.key_sha256!==env.MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256
      ||row.id!=='mimo-daily-draft:'+sha256Hex(canonical(d)))return fail('MIMO_DAILY_DRAFT_RECONCILIATION_REQUIRED');
    const lessons=[];
    for(const id of d.review_ids){
      const review=await env.DB.prepare('SELECT id,evidence_json FROM mentor_lessons WHERE id=? AND kind=?').bind(id,MIMO_REVIEW_KIND).first();
      const p=await verifiedReviewRow(env,review||{},key);
      if(!p)return fail('MIMO_DAILY_DRAFT_RECONCILIATION_REQUIRED');
      lessons.push(canonical(p.lesson)+'\n');
    }
    const raw=lessons.join('');
    if(digest(raw)!==d.lessons_sha256)return fail('MIMO_DAILY_DRAFT_RECONCILIATION_REQUIRED');
    return {...fail('MIMO_DAILY_DRAFT_PRIVATE_JSONL'),draft_id:row.id,count:d.count,
      lessons_sha256:d.lessons_sha256,lessons_jsonl:raw,created_at:row.created_at};
  } catch {return fail('MIMO_DAILY_DRAFT_STORAGE_UNAVAILABLE');}
}
