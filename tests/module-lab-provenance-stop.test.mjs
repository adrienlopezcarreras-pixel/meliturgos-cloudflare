import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir,devNull} from 'node:os';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {collectModuleLabCandidateProvenance} from '../scripts/module-lab-candidate-provenance.mjs';

const path='src/modules/example.js',testPath='tests/example.test.mjs',other='docs/readme.md';
const before='export const x=1;\n',after='export const x=2;\n',tests='// keep original tests\n';
const owner='fixture-owner',grantId='provenance-fixture',runId='actual-git-fixture';
const hash=v=>createHash('sha256').update(v).digest('hex');
const blob=v=>createHash('sha1').update('blob '+Buffer.byteLength(v)+'\0').update(v).digest('hex');
const sql=readFileSync(new URL('../scripts/sql/module-lab-admission-ledger.sql',import.meta.url),'utf8');

function fixture(t,{edit,postStage,parentExtra=false,expectedAfter=after}={}){
  const dir=mkdtempSync(join(tmpdir(),'mel-provenance-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','user.name=MEL Fixture','-c','user.email=fixture@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+devNull,'-C',dir,...args],{encoding:'utf8',
    env:{PATH:process.env.PATH||'',...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),LANG:'C',
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,GIT_TERMINAL_PROMPT:'0'},stdio:['ignore','pipe','pipe']}).trim();
  const write=(p,v)=>{const file=join(dir,p);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,v);};
  git('init','--object-format=sha1','-q');
  write(path,before);write(testPath,tests);write(other,'unreviewed unchanged\n');
  // Exercise raw Git sorting: directory "a" sorts as "a/" after "a.c".
  write('a.c','root leaf\n');write('a/item','nested leaf\n');
  git('add','.');git('commit','-qm','base');const sourceSha=git('rev-parse','HEAD');
  if(parentExtra){write('a.c','intermediate\n');git('add','.');git('commit','-qm','unrelated parent');}
  write(path,after);edit?.({write,git,dir});git('add','-A');postStage?.({git,dir});git('commit','-qm','candidate');
  const candidateSha=git('rev-parse','HEAD');
  const plan={schema:'mel.module-lab.reviewed-plan/v1',module_id:'example',source_sha:sourceSha,
    changes:[{path,blob_sha:blob(before)}],tests:[{path:testPath,blob_sha:blob(tests)}]};
  const planBytes=Buffer.from(JSON.stringify(plan)),planSha=hash(planBytes);
  const candidateDigest=hash(JSON.stringify({schema:'mel.module-lab.unverified-candidate/v1',grant_id:grantId,
    source_sha:sourceSha,plan_sha256:planSha,files:[{path,base_blob_sha:blob(before),sha256:hash(expectedAfter)}]}));
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(sql);
  const proofSha='c'.repeat(64),keySha='d'.repeat(64),controlSha='e'.repeat(64);
  db.prepare('INSERT INTO module_lab_admission_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(grantId,proofSha,keySha,owner,sourceSha,plan.module_id,planSha,1,controlSha,1,2,'RESERVED_PENDING_EXECUTION_GATE');
  db.prepare('INSERT INTO module_lab_generation_claims VALUES(?,?,?,?,?,?,?)')
    .run(grantId,proofSha,planSha,controlSha,1,'GENERATED_UNVERIFIED',candidateDigest);
  const ledger={prepare(q){
    assert.match(q,/^SELECT /);return {bind(...args){return {first:async()=>db.prepare(q).get(...args)};}};
  }};
  let gets=0;
  const store={get:async k=>{
    assert.equal(k,'module-lab/review-plan/v1/'+planSha+'.json');gets++;
    return {size:planBytes.length,body:new Response(planBytes).body};
  }};
  const env={DB:{},MELITURGOS_USER:owner,MODULE_LAB_ADMISSION_DB:ledger,MODULE_LAB_AUTHORIZATION_STORE:store};
  const collect=(over={})=>collectModuleLabCandidateProvenance({env,actor:owner,grantId,candidateSha,repositoryDir:dir,runId,...over});
  const snapshot=()=>JSON.stringify(db.prepare('SELECT * FROM module_lab_generation_claims').all());
  return {collect,env,store,db,dir,git,write,sourceSha,candidateSha,planSha,planBytes,candidateDigest,proofSha,snapshot,gets:()=>gets};
}
// Block real reads at a precisely observed asynchronous boundary. Release the
// fixture after the watchdog even on RED, so a failed assertion cannot hang CI.
for (const stage of ['initial ledger','initial get','initial stream','final ledger','final get','final stream']) {
  test('STOP interrupts blocked '+stage, {timeout:5000}, async t=>{
    const f=fixture(t), controller=new AbortController();
    let entered,release,lateCancelled=0,streamCancelled=0,reads=0,gets=0;
    const reached=new Promise(r=>{entered=r});
    const pending=new Promise(r=>{release=r});
    const originalGet=f.store.get;
    const target=stage.startsWith('initial')?1:2;
    if(stage.endsWith('ledger')){
      const original=f.env.MODULE_LAB_ADMISSION_DB.prepare;
      f.env.MODULE_LAB_ADMISSION_DB.prepare=q=>({bind(...args){
        const statement=original(q).bind(...args);
        return {first:async()=>{
          if(++reads===target){entered();await pending;}
          return statement.first();
        }};
      }});
    }else if(stage.endsWith('get')){
      f.store.get=async k=>{
        if(++gets!==target)return originalGet(k);
        entered();await pending;
        return {size:f.planBytes.length,body:new ReadableStream({cancel(){lateCancelled++}})};
      };
    }else{
      f.store.get=async k=>{
        const original=await originalGet(k);
        if(++gets!==target)return original;
        return {size:f.planBytes.length,body:new ReadableStream({
          pull(){entered();return pending;},cancel(){streamCancelled++;}
        },{highWaterMark:0})};
      };
    }
    let timer, result;
    const operation=f.collect({signal:controller.signal}).then(value=>({value}),error=>({error}));
    try{
      await reached;
      controller.abort();
      result=await Promise.race([operation,new Promise(r=>{timer=setTimeout(()=>r({watchdog:true}),150)})]);
    }finally{clearTimeout(timer);release();}
    if(result.watchdog&&stage.endsWith('ledger')) await operation;
    assert.equal(result.watchdog,undefined,'STOP was not observed while the read was blocked');
    assert.equal(result.error?.name,'AbortError');assert.equal(result.value,undefined);
    await new Promise(r=>setImmediate(r));
    if(stage.endsWith('get'))assert.equal(lateCancelled,1,'Late storage stream must be discarded');
    if(stage.endsWith('stream'))assert.equal(streamCancelled,1,'Pending reader must be cancelled');
  });
}
