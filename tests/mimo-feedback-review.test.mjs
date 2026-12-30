import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { buildMimoChatFeedback, buildMimoMax3Feedback, persistMimoFeedback, readMimoFeedbackQueue } from '../src/learning/mimo-feedback-loop.js';
import { ingestMimoFeedbackReview, exportMimoFeedbackReviews, MIMO_REVIEW_KIND, stageDailyMimoReviewDraft, readDailyMimoReviewDraft, MIMO_BATCH_KIND } from '../src/learning/mimo-feedback-review.js';

function canonical(v) {
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  return v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
}
async function fixture(t, incident) {
  const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
  sqlite.exec('CREATE TABLE mentor_lessons(id TEXT PRIMARY KEY, job_id TEXT, goal TEXT, kind TEXT, lesson TEXT, evidence_json TEXT, outcome TEXT, score REAL, tags_json TEXT, created_at INTEGER)');
  const db={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {
    async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},
    async first(){return stmt.get(...args);},async all(){return {results:stmt.all(...args)}}};
  }};}};
  const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const pub=new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey));
  const pin='sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pub)),n=>n.toString(16).padStart(2,'0')).join('');
  const env={DB:db,MEL_LORA_TRAINING_PROFILE:'mimo',MELITURGOS_USER:'owner',
   MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64:Buffer.from(pub).toString('base64'),
   MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256:pin};
  const opts={initialize:async()=>{}};
  const receipt=incident ?? buildMimoChatFeedback({conversationId:'c-1',requestId:'q-1',input:'Private original input',response:'Failed',uncertain:true});
  await persistMimoFeedback(env,receipt,opts);
  const queue=await readMimoFeedbackQueue(env,opts);
  const evidence=queue.records[0].evidence_sha256;
  const payload={schema:'mel.mimo-feedback-review/v1',owner:'owner',feedback_id:receipt.id,evidence_sha256:evidence,
    scope:{proof_reviewed:true,synthetic_privacy_reviewed:true,license_reviewed:true,private_corpus_only:true},
    lesson:{schema:'mel.mimo-synthetic-feedback-lesson/v1',feedback_id:receipt.id,source_sha:evidence,review_id:'review-1',
      proof_sha256:'sha256:'+'1'.repeat(64),synthetic:true,domain:'operations',messages:[
        {role:'system',content:'Synthetic exercise'}, {role:'user',content:'How to recover from an unverified result?'}, {role:'assistant',content:'Check exact evidence before reporting completion.'}]}};
  async function sign(value=payload,signer=key.privateKey) {
    const raw=canonical(value);
    const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signer,new TextEncoder().encode(raw));
    return {payload:raw,signature_b64:Buffer.from(sig).toString('base64')};
  }
  return {sqlite,env,opts,receipt,payload,sign};
}

const commit='a'.repeat(40);
const [failedAttempt,correction]=buildMimoMax3Feedback({id:'job-review',result_json:{
  max3_checkpoint:{attempts:[{result:'FAILED',failure_kind:'ASSERTION'},{result:'COMMITTED',tests_ok:true}]},
  max3_git_result:{command_id:'git1',commit_sha:commit},max3_coder:{command_id:'coder1'},
  max3_coder_result:{command_id:'coder1',text:'Synthetic correction'},
  max3_ci_observation:{status:'MAX3_CI_OBSERVED',verified:true,commit_sha:commit,command_id:'git1'},
}});
test('MAX3 correction requires the exact observed commit on ingest and export',async t=>{
  assert.equal(correction.source,'MAX3_CORRECTION_CANDIDATE');
  const f=await fixture(t,correction);
  const digestOnly=await f.sign();
  for(const source_sha of [f.payload.evidence_sha256,'b'.repeat(40),undefined]){
    if(source_sha===undefined)delete f.payload.lesson.source_sha;
    else f.payload.lesson.source_sha=source_sha;
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,false);
  }
  f.payload.lesson.source_sha=commit;
  assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,true);
  assert.equal(JSON.parse((await exportMimoFeedbackReviews(f.env)).lessons_jsonl).source_sha,commit);
  f.sqlite.prepare('UPDATE mentor_lessons SET evidence_json=? WHERE kind=?').run(JSON.stringify({envelope:digestOnly}),MIMO_REVIEW_KIND);
  const old=await exportMimoFeedbackReviews(f.env);
  assert.equal(old.count,0); assert.equal(old.rejected,1);
});
test('missing or malformed MAX3 correction source cannot fall back to the incident digest',async t=>{
  for(const source_ref of [undefined,{}, {commit_sha:'invalid'}, {commit_sha:[commit]}]){
    const f=await fixture(t,{...correction,source_ref});
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,false);
  }
});
test('a signed digest cannot stand in for a missing or unknown source type',async t=>{
  const f=await fixture(t);
  for(const source of [undefined,'UNKNOWN']){
    const raw=JSON.stringify({...f.receipt,source});
    f.sqlite.prepare('UPDATE mentor_lessons SET evidence_json=? WHERE id=?').run(raw,f.receipt.id);
    f.payload.lesson.source_sha=f.payload.evidence_sha256='sha256:'+createHash('sha256').update(raw).digest('hex');
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,false);
  }
});
test('a failed attempt or chat requires the incident digest even with an unrelated commit',async t=>{
  const chat=buildMimoChatFeedback({conversationId:'c-1',input:'Synthetic',uncertain:true});
  for(const incident of [failedAttempt,chat]){
    const f=await fixture(t,{...incident,source_ref:{...incident.source_ref,commit_sha:commit}});
    f.payload.lesson.source_sha=commit;
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,false);
    f.payload.lesson.source_sha=f.payload.evidence_sha256;
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,true);
  }
});
test('real SQLite: valid pinned Teacher signature stages one synthetic lesson for private draft, never training',async t=>{
  const f=await fixture(t);const e=await f.sign();
  const result=await ingestMimoFeedbackReview(f.env,e,f.opts);
  assert.equal(result.accepted,true);assert.equal(result.training_authorized,false);
  assert.equal((await ingestMimoFeedbackReview(f.env,e,f.opts)).status,'MIMO_REVIEW_ALREADY_EXISTS');
  const exported=await exportMimoFeedbackReviews(f.env,f.opts);
  assert.equal(exported.count,1);assert.deepEqual(JSON.parse(exported.lessons_jsonl),f.payload.lesson);
  assert.equal(exported.training_authorized,false);
  assert.ok(!exported.lessons_jsonl.includes('Private original input'));
  const saved=f.sqlite.prepare('SELECT * FROM mentor_lessons WHERE kind=?').get(MIMO_REVIEW_KIND);
  assert.equal(JSON.parse(saved.evidence_json).validation.validated,false);
});
test('wrong/missing pinned key, forged signature, modified byte and cross-owner receipt are refused',async t=>{
  const f=await fixture(t);const e=await f.sign();
  for(const env of [{...f.env,MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256:'sha256:'+'2'.repeat(64)},{...f.env,MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64:''},{...f.env,MELITURGOS_USER:'other'}])
    assert.equal((await ingestMimoFeedbackReview(env,e,f.opts)).accepted,false);
  const bogus=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(f.payload,bogus.privateKey),f.opts)).accepted,false);
  assert.equal((await ingestMimoFeedbackReview(f.env,{...e,payload:e.payload.replace('Synthetic exercise','Altered exercise')},f.opts)).accepted,false);
});
test('signed but non-synthetic, secret-bearing, wrong incident evidence and incomplete scope refused',async t=>{
  const f=await fixture(t);
  for(const mutate of [p=>p.lesson.synthetic=false,p=>p.lesson.messages[2].content='token: private-token-value',
    p=>p.evidence_sha256='sha256:'+'b'.repeat(64),p=>p.scope.proof_reviewed=false,
    p=>p.lesson.source_sha='f'.repeat(40),p=>p.lesson.proof_sha256='unverified']){
    const p=structuredClone(f.payload);mutate(p);
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(p),f.opts)).accepted,false);
  }
  assert.equal((await exportMimoFeedbackReviews(f.env,f.opts)).count,0);
});
test('export revalidates signature and exact original observation, never exports tampered rows',async t=>{
  const f=await fixture(t);assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(),f.opts)).accepted,true);
  f.sqlite.prepare('UPDATE mentor_lessons SET evidence_json=? WHERE id=?').run('{}',f.receipt.id);
  const r=await exportMimoFeedbackReviews(f.env,f.opts);
  assert.equal(r.count,0);assert.equal(r.rejected,1);assert.equal(r.lessons_jsonl,'');
});
test('replay under preview or a rotated key cannot create or export trusted data',async t=>{
  const f=await fixture(t);const e=await f.sign();
  assert.equal((await ingestMimoFeedbackReview({...f.env,MEL_RUNTIME_ENV:'preview'},e,f.opts)).accepted,false);
  assert.equal((await ingestMimoFeedbackReview(f.env,e,f.opts)).accepted,true);
  assert.equal((await exportMimoFeedbackReviews({...f.env,MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256:'sha256:'+'0'.repeat(64)},f.opts)).count,0);
});

async function addReviewed(f,letters,prompts={}) {
  for(const word of letters) {
    const incident=buildMimoChatFeedback({conversationId:'conv-'+word,requestId:'req-'+word,input:'Original '+word,response:'Failed',uncertain:true});
    await persistMimoFeedback(f.env,incident,f.opts);
    const q=await readMimoFeedbackQueue(f.env,{...f.opts,limit:100});
    const p=structuredClone(f.payload);
    p.feedback_id=incident.id;p.evidence_sha256=q.records.find(x=>x.id===incident.id).evidence_sha256;
    p.lesson.feedback_id=incident.id;p.lesson.source_sha=p.evidence_sha256;p.lesson.review_id='review-'+word;
    p.lesson.messages[1].content=prompts[word] ?? 'Synthetic unique lesson '+word;
    assert.equal((await ingestMimoFeedbackReview(f.env,await f.sign(p),f.opts)).accepted,true);
  }
}
test('daily maintenance stages only twenty or more newly signed lessons, exact private JSONL, no transfer or GPU',async t=>{
  const f=await fixture(t);const options={...f.opts,authority:async()=>true,now:200000000};
  await addReviewed(f,'abcdefghijklmnopqrs');
  const short=await stageDailyMimoReviewDraft(f.env,options);
  assert.equal(short.status,'MIMO_DAILY_DRAFT_NOT_ENOUGH_REVIEWS');assert.equal(short.ready,19);
  await addReviewed(f,'t');
  const results=await Promise.all([stageDailyMimoReviewDraft(f.env,options),stageDailyMimoReviewDraft(f.env,options)]);
  assert.equal(results.filter(x=>x.staged).length,1);
  const staged=results.find(x=>x.staged);
  assert.equal(staged.count,20);assert.equal(staged.training_authorized,false);
  const draft=await readDailyMimoReviewDraft(f.env,f.opts);
  assert.equal(draft.count,20);assert.equal(draft.lessons_sha256,staged.lessons_sha256);
  assert.equal((await readDailyMimoReviewDraft(f.env,{...f.opts,draftId:staged.draft_id})).lessons_sha256,staged.lessons_sha256);
  assert.equal(draft.lessons_jsonl.trim().split('\n').length,20);
  assert.equal((await stageDailyMimoReviewDraft(f.env,{...options,now:options.now+1000})).status,'MIMO_DAILY_DRAFT_INTERVAL');
  const next=await stageDailyMimoReviewDraft(f.env,{...options,now:options.now+86400000});
  assert.equal(next.status,'MIMO_DAILY_DRAFT_NOT_ENOUGH_REVIEWS');assert.equal(next.ready,0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM mentor_lessons WHERE kind=?').get(MIMO_BATCH_KIND).n,1);
});
test('daily draft respects STOP and rejects mutated reviewed bytes before re-export',async t=>{
  const f=await fixture(t);await addReviewed(f,'a');
  const o={...f.opts,minExamples:1,authority:async()=>false,now:200000000};
  assert.equal((await stageDailyMimoReviewDraft(f.env,o)).status,'MIMO_DAILY_DRAFT_STOPPED');
  let checks=0;
  assert.equal((await stageDailyMimoReviewDraft(f.env,{...o,authority:async()=>++checks===1})).status,'MIMO_DAILY_DRAFT_STOPPED');
  assert.equal((await stageDailyMimoReviewDraft(f.env,{...o,authority:async()=>true})).staged,true);
  f.sqlite.prepare('UPDATE mentor_lessons SET evidence_json=? WHERE kind=?').run('{}',MIMO_REVIEW_KIND);
  assert.equal((await readDailyMimoReviewDraft(f.env,f.opts)).status,'MIMO_DAILY_DRAFT_RECONCILIATION_REQUIRED');
});

test('reviewed GET reads a provisioned ledger without invoking migrations', async t => {
  const f = await fixture(t);
  const result = await ingestMimoFeedbackReview(f.env, await f.sign(), f.opts);
  assert.equal(result.accepted, true);
  const sql = [];
  const DB = { prepare(query) { sql.push(query); return f.env.DB.prepare(query); } };
  const exported = await exportMimoFeedbackReviews({ ...f.env, DB });
  assert.equal(exported.count, 1);
  assert.ok(sql.every(query => /^SELECT\b/i.test(query)));
});

test('daily draft GET reads both latest and exact draft without migrations', async t => {
  const f = await fixture(t);
  await addReviewed(f, 'a');
  const staged = await stageDailyMimoReviewDraft(f.env, { ...f.opts, minExamples:1, authority:async()=>true });
  assert.equal(staged.staged, true);
  const sql = [];
  const DB = { prepare(query) { sql.push(query); return f.env.DB.prepare(query); } };
  for (const draftId of ['', staged.draft_id]) {
    const draft = await readDailyMimoReviewDraft({ ...f.env, DB }, { draftId });
    assert.equal(draft.status, 'MIMO_DAILY_DRAFT_PRIVATE_JSONL');
    assert.equal(draft.lessons_sha256, staged.lessons_sha256);
  }
  assert.ok(sql.every(query => /^SELECT\b/i.test(query)));
});

test('daily draft skips Unicode prompt collisions before sealing the original signed bytes',async t=>{
  const f=await fixture(t);
  const prompts={a:'Straße',b:'Strasse',c:'id ٧',d:'id 3',e:'ΟΣ',f:'οσ',g:'Deux\u0085mots',h:'deux mots'};
  await addReviewed(f,Object.keys(prompts),prompts);
  const opts={...f.opts,authority:async()=>true,now:200000000};
  const pending=await stageDailyMimoReviewDraft(f.env,{...opts,minExamples:5});
  assert.equal(pending.status,'MIMO_DAILY_DRAFT_NOT_ENOUGH_REVIEWS');
  assert.equal(pending.ready,4);
  assert.equal(pending.rejected,4);
  const staged=await stageDailyMimoReviewDraft(f.env,{...opts,minExamples:4});
  assert.equal(staged.staged,true);
  const draft=await readDailyMimoReviewDraft(f.env,{draftId:staged.draft_id});
  assert.equal(draft.lessons_sha256,staged.lessons_sha256);
  const selected=draft.lessons_jsonl.trimEnd().split('\n').map(line=>JSON.parse(line).messages[1].content);
  assert.equal(selected.length,4);
  for(const [a,b] of [['a','b'],['c','d'],['e','f'],['g','h']])
    assert.equal(selected.filter(text=>text===prompts[a]||text===prompts[b]).length,1);
});
