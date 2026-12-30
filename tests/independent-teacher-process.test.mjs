import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {qualifyIndependentTeacher} from '../src/teachers/independent-teacher-qualification.js';

const repository='fixture/teacher-review',branch='candidate/isolated',path='src/example.js';
// Independent child: it never imports the verifier or its signing helpers.
// The private key remains in the child. It reads the actual Git object and
// syntax-checks it; the parent receives only public key and signed receipts.
const signer = String.raw`
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
const repo=process.argv[1];
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const jwk=publicKey.export({format:'jwk'});
const hash=(v)=>createHash('sha256').update(v).digest('hex');
const key=hash(JSON.stringify(['EC','P-256',jwk.x,jwk.y]));
const git=(...args)=>execFileSync('git',['-C',repo,...args]);
console.log(JSON.stringify({jwk,key}));
for await(const line of createInterface({input:process.stdin})){
  try{
    const body=JSON.parse(line).body,req=JSON.parse(body);
    const digest=hash(body),e=req.inspection.evidence[0];
    const head=git('rev-parse','HEAD').toString().trim();
    if(req.target_sha!==head||e.source_ref!==head||e.path!=='src/example.js')throw Error('wrong target');
    const blob=git('rev-parse',head+':'+e.path).toString().trim(),source=git('cat-file','blob',blob);
    if(blob!==e.sha||source.length!==e.bytes)throw Error('wrong blob');
    const checked=spawnSync(process.execPath,['--input-type=module','--check'],{input:source});
    if(checked.status!==0)throw Error('syntax check failed');
    const now=Date.now(),evidence=hash(JSON.stringify({head,blob,syntax:'PASS'}));
    const r={schema:'mel.teacher.independent-exchange/v1',key_sha256:key,request_id:req.request_id,
      target_sha:head,request_sha256:digest,verdict:'NEEDS_CHANGES',feedback:'Syntax check passed; semantic review remains required.',
      evidence_sha256:evidence,issued_at:now,expires_at:now+60_000};
    const tuple=[r.schema,r.key_sha256,r.request_id,r.target_sha,r.request_sha256,r.verdict,r.feedback,r.evidence_sha256,r.issued_at,r.expires_at];
    r.signature=sign('sha256',Buffer.from(JSON.stringify(tuple)),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
    console.log(JSON.stringify(r));
  }catch(e){console.log(JSON.stringify({error:e.message}));}
}
`;

async function fixture(t,change){
  const dir=mkdtempSync(join(tmpdir(),'mel-teacher-process-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{stdio:['ignore','pipe','pipe']});
  git('init','-q','-b',branch);
  mkdirSync(join(dir,'src'));
  writeFileSync(join(dir,path),'export const answer = 42;\n');
  git('add',path);
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','isolated evidence');
  const sha=git('rev-parse','HEAD').toString().trim();
  const blob=git('rev-parse',sha+':'+path).toString().trim();
  const source=git('cat-file','blob',blob);
  const child=spawn(process.execPath,['--input-type=module','-e',signer,dir],{stdio:['pipe','pipe','pipe']});
  t.after(()=>{child.stdin.end();child.kill();});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function read(){const next=await lines.next();assert.equal(next.done,false);const row=JSON.parse(next.value);assert.ok(!row.error,row.error);return row;}
  const {jwk,key}=await read();
  let dispatches=0;
  const env={MEL_GITHUB_REPOSITORY:repository,MEL_GITHUB_BRANCH:branch,
    MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),
    MEL_INDEPENDENT_TEACHER_KEY_SHA256:key,MEL_INDEPENDENT_TEACHER_SERVICE:{async fetch(url,opt){
      assert.equal(url,'https://teacher.internal/v1/review');assert.equal(opt.method,'POST');
      dispatches++;
      child.stdin.write(JSON.stringify({body:opt.body})+'\n');
      const proof=await read();
      change?.(env);
      return Response.json(proof);
    }}};
  const fetchImpl=async url=>{
    const u=new URL(url);
    assert.equal(u.origin,'https://api.github.com');
    if(u.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha:git('rev-parse','HEAD').toString().trim()}});
    if(u.pathname.endsWith('/contents/'+path)){
      assert.equal(u.searchParams.get('ref'),sha);
      return Response.json({type:'file',path,sha:blob,size:source.length,encoding:'base64',content:source.toString('base64')});
    }
    throw Error('unexpected fixture route');
  };
  return {params:{env,job:{candidate_branch:branch},candidate:{repository,branch,sha},
    requested:{status:'COMPLETE',evidence:[{path}]},fetchImpl},sha,getDispatches:()=>dispatches};
}

test('independent signing process checks real Git object and syntax; signed review has no authority',async t=>{
  const f=await fixture(t);const result=await qualifyIndependentTeacher(f.params);
  assert.equal(result.status,'SIGNED_REVIEW_VERIFIED');assert.equal(result.target_sha,f.sha);
  assert.equal(result.review_verdict,'NEEDS_CHANGES');assert.equal(result.development_allowed,false);
  assert.equal(result.activation_allowed,false);assert.equal(result.release_allowed,false);
  assert.equal(f.getDispatches(),1);
});
test('revoking the Teacher qualification switch during an independent signed exchange refuses stale success',async t=>{
  const f=await fixture(t,env=>{env.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED='false';});
  await assert.rejects(qualifyIndependentTeacher(f.params),{code:'TEACHER_EXCHANGE_TRUST_CHANGED'});
  assert.equal(f.getDispatches(),1);
});
test('rotating the Teacher key during an independent signed exchange refuses stale success',async t=>{
  const f=await fixture(t,env=>{env.MEL_INDEPENDENT_TEACHER_KEY_SHA256='f'.repeat(64);});
  await assert.rejects(qualifyIndependentTeacher(f.params),{code:'TEACHER_EXCHANGE_TRUST_CHANGED'});
  assert.equal(f.getDispatches(),1);
});
test('replacing the private Teacher service while its old response is in flight refuses stale success',async t=>{
  const f=await fixture(t,env=>{env.MEL_INDEPENDENT_TEACHER_SERVICE={fetch(){assert.fail('never retry');}};});
  await assert.rejects(qualifyIndependentTeacher(f.params),{code:'TEACHER_EXCHANGE_TRUST_CHANGED'});
  assert.equal(f.getDispatches(),1);
});
