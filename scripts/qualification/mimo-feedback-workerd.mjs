// Isolated integration proof. Load the five original route blocks, their actual
// auth helper, schema migrations, STOP/maintenance readers and feedback modules.
// No deployed Worker, real account, production signing key or provider traffic.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(root, path),'utf8');
const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const entry = read('src/professor-live-learning-entry.js');
const slice = (from, to) => {
  const start = entry.indexOf(from), end = entry.indexOf(to, start + 1);
  assert.ok(start >= 0 && end > start);
  return entry.slice(start, end);
};
const routes = slice("    if (url.pathname === '/api/internal/mimo-kaggle-cycle')",
                     "    const architectureInternal=") +
               slice("    if (request.method === 'GET' && url.pathname === '/api/learning/lora/mimo/feedback')",
                     "    if (request.method === 'GET' && url.pathname === '/api/learning/lora/free-status')");
const jsonHelper = slice('function json(value, status = 200) {','async function safeJsonBody(request)');
const fixture = `
import {requireAuth} from './core/security.js';
import {migrate} from './persistence/migrations.js';
import {buildMimoChatFeedback, persistMimoFeedback} from './learning/mimo-feedback-loop.js';
import {stageDailyMimoReviewDraft} from './learning/mimo-feedback-review.js';
import {recordKaggleCycle} from './learning/mimo-kaggle-cycle.js';
import {MentorMemoryRepository} from './learning/mentor-memory.js';
${jsonHelper}
export default { async fetch(request,env) {
    const url = new URL(request.url);
${routes}
    const auth=requireAuth(request,env);
    if(!auth.ok) return auth.response;
    if(url.pathname==='/fixture/schema')return json(await migrate(env.DB));
    if(url.pathname==='/fixture/observation'){
      const word=await request.text();
      const receipt=buildMimoChatFeedback({conversationId:'conv-'+word,requestId:'req-'+word,
        input:'PRIVATE_FIXTURE_INPUT',response:'PRIVATE_FIXTURE_RESPONSE',uncertain:true});
      return json(await persistMimoFeedback(env,receipt));
    }
    if(url.pathname==='/fixture/stage')return json(await stageDailyMimoReviewDraft(env));
    if(url.pathname==='/fixture/cycle' && request.method==='POST'){
      const {identity,body}=await request.json();
      return json(await recordKaggleCycle(env,identity,body));
    }
    if(url.pathname==='/fixture/context')return json(await new MentorMemoryRepository(env.DB).context('Synthetic exercise'));
    return json({},404);
}};
`;
// Explicit modules keep computed imports unrelated to this test out of scope.
// Real modules for all lazy imports used on this path must be present.
const files = new Map();
function add(path) {
  if(files.has(path))return;
  const contents=read(path);
  files.set(path,contents);
  for(const node of parse(contents,{sourceType:'module',ecmaVersion:'latest'}).body) {
    const name=node.source?.value;
    if(name?.startsWith('.'))add(join(dirname(path),name));
  }
}
for(const path of ['core/security','persistence/migrations','learning/mimo-feedback-loop',
 'learning/mimo-feedback-review','learning/mimo-kaggle-cycle','learning/mentor-memory','evolution/autonomy-control','maintenance/maintenance-gate'])add('src/'+path+'.js');
const modules = [['src/fixture.js',fixture], ...files].map(([path,contents])=>({type:'ESModule',path:resolve(root,path),contents}));
const {publicKey, privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const der=publicKey.export({format:'der',type:'spki'});
const password=randomBytes(32).toString('hex');
const cycleSchema=read('scripts/sql/mimo-kaggle-cycles.sql');
const sourceSha='b'.repeat(40), bundleKey=digest('synthetic bundle key');
let externalRequests = 0;
const mf=new Miniflare(convertV4MiniflareOptions({
  host:'127.0.0.1',port:0,cf:false,workers:[{
  modules,modulesRoot:root,compatibilityDate:'2026-01-15',
  d1Databases:['DB'],
  outboundService:()=>{externalRequests++;throw Error('OUTBOUND_FORBIDDEN');},
  bindings:{MEL_LORA_TRAINING_PROFILE:'mimo',MEL_RUNTIME_ENV:'isolated-test',
    MEL_MIMO_KAGGLE_ENABLED:'true',MEL_MIMO_KAGGLE_SOURCE_SHA:sourceSha,
    MEL_MIMO_KAGGLE_OWNER:'owner',MEL_MIMO_KAGGLE_BUNDLE_KEY_SHA256:bundleKey,
    MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:password,
    MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64:der.toString('base64'),
    MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256:digest(der)},
  }],
}));
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':
  v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const prefix='/api/learning/lora/mimo/';
let requests=0;
async function call(path,body,expected=200,authenticated=true){
  requests++;
  const res=await mf.dispatchFetch('http://localhost'+(path.startsWith('/')?path:prefix+path),{
      method:body===undefined?'GET':'POST',body,headers:authenticated?{authorization:'Bearer '+password}:{}});
  const raw=await res.text();
  assert.equal(res.status,expected,path+' '+raw.slice(0,320));
  assert.match(res.headers.get('cache-control')||'',/no-store/);
  assert.doesNotMatch(raw,/PRIVATE_FIXTURE_/);
  return JSON.parse(raw);
}
function envelope(record,word){
  const payload=canonical({schema:'mel.mimo-feedback-review/v1',owner:'owner',feedback_id:record.id,
    evidence_sha256:record.evidence_sha256,
    scope:{proof_reviewed:true,synthetic_privacy_reviewed:true,license_reviewed:true,private_corpus_only:true},
    lesson:{schema:'mel.mimo-synthetic-feedback-lesson/v1',feedback_id:record.id,source_sha:record.evidence_sha256,
      review_id:'review-'+word, proof_sha256:digest('synthetic proof '+word),synthetic:true,domain:'operations',messages:[
        {role:'system',content:'Synthetic exercise'}, {role:'user',content:'Exercice de contrôle '+word},
        {role:'assistant',content:'Vérifier la preuve correspondante avant validation.'}]}});
  const signature_b64=sign('sha256',Buffer.from(payload),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  return JSON.stringify({payload,signature_b64});
}

// Model the post-OIDC identity and provider metadata only. The Worker reads the
// actual owner row and revalidates the signed lessons behind this D1 draft.
async function exerciseCycle(db,control,draft){
  const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
  const job={repository,sha:sourceSha,run_id:42,ref:'refs/heads/main',event_name:'schedule',
    workflow_ref:repository+'/.github/workflows/mimo-kaggle-reviewed.yml@refs/heads/main'};
  const approval=digest('synthetic approval '+draft.draft_id);
  const kernel_id='owner/mel-mimo-'+approval.slice(7,23);
  const bundle={status:'INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE',platform:'KAGGLE',
    independent_review_verified:true,private_export_authorized:true,holdout_separate:true,
    training_authorized:true,activation_authorized:false,zero_cost_only:true,
    dataset_version:1,dataset_slug:'owner/private',new_verified_examples:draft.count,
    approval_request_sha256:approval,review_key_sha256:bundleKey,
    dataset_sha256:digest('synthetic train '+draft.lessons_sha256),
    eval_dataset_sha256:digest('synthetic eval'),manifest_sha256:digest('synthetic manifest '+approval),
    holdout_sha256:'sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492'};
  const reserve={action:'RESERVE',draft_id:draft.draft_id,lessons_sha256:draft.lessons_sha256,
    kernel_id,bundle,remaining_seconds:6000,private:true,observed_at:Date.now(),dataset_version:1};
  const record=async (body,identity=job)=>{
    const r=await call('/fixture/cycle',JSON.stringify({identity,body}));
    assert.equal(r.training_verified,false);
    assert.equal(r.activation_authorized,false);
    return r;
  };
  const observe=(action,identity)=>record({action,kernel_id},identity);
  const resume=()=>control('RUNNING',{paused:false,max_autonomy:false,source:'owner-ui-resume',updated_at:1000});
  const pause=()=>control('PAUSED',{paused:true,owner_stopped:true,source:'owner-ui',updated_at:1000});
  const fence=()=>db.prepare("INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',1000,'PAUSED','{}')").run();
  const unfence=()=>db.prepare("DELETE FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence'").run();
  const ledger=()=>db.prepare('SELECT draft_id,run_id,kernel_id,status FROM mimo_kaggle_cycles').all().then(r=>r.results);
  await pause();
  assert.equal((await record(reserve)).status,'MIMO_KAGGLE_STOPPED');
  await resume();
  await fence();
  assert.equal((await record(reserve)).status,'MIMO_KAGGLE_STOPPED');
  await unfence();
  assert.equal((await record({...reserve,lessons_sha256:digest('wrong draft')})).status,'MIMO_KAGGLE_DRAFT_MISMATCH');
  assert.deepEqual(await ledger(),[]);
  assert.equal((await record(reserve)).status,'RESERVED');
  const row={draft_id:draft.draft_id,run_id:job.run_id,kernel_id,status:'RESERVED'};
  assert.deepEqual(await ledger(),[row]);
  assert.equal((await observe('SUBMITTED')).ok,false);
  assert.equal((await observe('CLAIM',{...job,run_id:43})).ok,false);
  await fence();
  assert.equal((await observe('CLAIM')).status,'MIMO_KAGGLE_STOPPED');
  assert.deepEqual(await ledger(),[row]);
  await unfence();
  const claims=await Promise.all([observe('CLAIM'),observe('CLAIM')]);
  assert.equal(claims.filter(r=>r.ok).length,1,JSON.stringify(claims));
  assert.deepEqual(await ledger(),[{...row,status:'CLAIMED'}]);
  assert.equal((await observe('COMPLETE')).ok,false);
  assert.equal((await observe('SUBMITTED')).status,'SUBMITTED');
  assert.deepEqual(await ledger(),[{...row,status:'SUBMITTED'}]);
  await pause();
  assert.equal((await observe('COMPLETE')).status,'COMPLETE');
  await resume();
  assert.equal((await record(reserve,{...job,run_id:44})).status,'MIMO_KAGGLE_BUNDLE_ALREADY_USED');
  assert.deepEqual(await ledger(),[{...row,status:'COMPLETE'}]);
}
try {
  for(const name of ['feedback','review','reviewed','daily-draft'])
    assert.equal((await call(name,name==='review'?'{}':undefined,401,false)).code,'AUTH_REQUIRED');
  const internal='/api/internal/mimo-kaggle-cycle';
  assert.equal((await call(internal,undefined,405,false)).status,'METHOD_NOT_ALLOWED');
  for(const authenticated of [false,true])
    assert.equal((await call(internal,'{}',401,authenticated)).status,'MIMO_KAGGLE_OIDC_DENIED');
  const db=await mf.getD1Database('DB');
  const schema=await call('/fixture/schema');
  assert.equal(schema.currentVersion,schema.targetVersion);
  for(const sql of cycleSchema.replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean))
    await db.prepare(sql).run();
  const control=async(status,metadata)=>db.prepare('INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',1000,status,JSON.stringify({owner_control_version:1000,...metadata})).run();
  const letters='abcdefghijklmnopqrst';
  for(const letter of letters)assert.equal((await call('/fixture/observation',letter)).recorded,true);
  assert.equal((await call('/fixture/observation','a')).status,'MIMO_FEEDBACK_DUPLICATE');
  const queue=await call('feedback');
  assert.equal(queue.total,20);
  assert.equal(queue.records.length,20);
  assert.equal(queue.activation_authorized,false);
  const first=await call('feedback?limit=7');
  const rest=await call('feedback?limit=20&after='+encodeURIComponent(first.next_cursor));
  assert.deepEqual([...first.records,...rest.records],queue.records);
  assert.equal(rest.next_cursor,null);
  assert.equal((await call('feedback?after=bad',undefined,400)).status,'MIMO_FEEDBACK_CURSOR_INVALID');
  assert.equal((await call('reviewed?after=bad',undefined,400)).status,'MIMO_REVIEW_CURSOR_INVALID');
  const receipts=queue.records.map(row=>envelope(row,row.source_ref.request_id.slice(-1)));
  assert.equal((await call('review',receipts[0].replace('Synthetic exercise','Altered exercise'),422)).accepted,false);
  assert.equal((await call('review','x'.repeat(65537),413)).error,'MIMO_REVIEW_TOO_LARGE');
  await control('RUNNING',{});
  for(const signed of receipts.slice(0,19)){
    const row=await call('review',signed,201);
    assert.equal(row.accepted,true);assert.equal(row.training_authorized,false);
  }
  assert.equal((await call('review',receipts[0],422)).status,'MIMO_REVIEW_ALREADY_EXISTS');
  const short=await call('/fixture/stage');
  assert.equal(short.status,'MIMO_DAILY_DRAFT_NOT_ENOUGH_REVIEWS');
  assert.equal(short.ready,19);
  assert.equal((await call('review',receipts.at(-1),201)).accepted,true);
  assert.equal((await call('reviewed')).count,20);
  await control('PAUSED',{owner_stopped:true});
  assert.equal((await call('/fixture/stage')).status,'MIMO_DAILY_DRAFT_STOPPED');
  await control('RUNNING',{source:'owner-ui',reason:'owner-stop'});
  assert.equal((await call('/fixture/stage')).status,'MIMO_DAILY_DRAFT_STOPPED');
  await control('RUNNING',{});
  await db.prepare("INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',1000,'PAUSED','{}')").run();
  assert.equal((await call('/fixture/stage')).status,'MIMO_DAILY_DRAFT_STOPPED');
  await db.prepare("DELETE FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence'").run();
  const stages=await Promise.all([call('/fixture/stage'),call('/fixture/stage')]);
  assert.equal(stages.filter(x=>x.staged).length,1,JSON.stringify(stages));
  const staged=stages.find(x=>x.staged);
  assert.equal(staged.training_authorized,false);
  assert.equal((await call('/fixture/stage')).status,'MIMO_DAILY_DRAFT_INTERVAL');
  const draft=await call('daily-draft?draft_id='+staged.draft_id);
  assert.equal(draft.count,20);assert.equal(draft.training_authorized,false);
  assert.equal(digest(draft.lessons_jsonl),staged.lessons_sha256);
  assert.equal((await call('/fixture/context')).length,0);
  await exerciseCycle(db,control,draft);
  await db.prepare("UPDATE mentor_lessons SET evidence_json='{}' WHERE id=?").bind(queue.records[0].id).run();
  assert.equal((await call('daily-draft',undefined,503)).status,'MIMO_DAILY_DRAFT_RECONCILIATION_REQUIRED');
  assert.equal((await call('reviewed')).count,19);
  assert.equal(externalRequests,0);
  console.log(JSON.stringify({status:'ISOLATED_WORKERD_FEEDBACK_ROUTE_SMOKE_PASSED',
    scope:'Five extracted route blocks and original dependencies under workerd, local D1 and ephemeral synthetic signatures',
    routes_sha256:digest(routes),modules:files.size,
    modules_sha256:digest([...files].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([p,c])=>p+' '+digest(c)).join('\n')),
    requests,externalRequests,schema:schema.currentVersion,reviewCount:20,stagedCount:1,
    kaggleSchemaSha256:digest(cycleSchema),kaggleOidcDenialChecked:true,localKaggleLedgerStatus:'COMPLETE',
    githubOidcIdentityVerified:false,kaggleProviderVerified:false,
    stopAndMaintenanceChecked:true,independentTeacherAccountVerified:false,fullEntrypointVerified:false,
    trainingAuthorized:false,activationAuthorized:false}));
} finally { await mf.dispose(); }
