import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogChange,missionChange,changeDigest} from '../src/max3/cloud-catalog-change.mjs';
import {publishProposal} from '../src/max3/cloud-publish.mjs';

const path='scripts/workers-ai-catalog-diff.mjs';
const task={canEdit:true,code:[path],blockedBy:[],id:'MEL-AUDIT-06',edit:{path},tests:['tests/workers-ai-catalog-proposals.test.mjs']};
const line='    if (row.retired || row.deleted || row.authorized === false || row.enabled === false';
const read=p=>p===path?line:'';
const sha='a'.repeat(40), tree='b'.repeat(40), commit='c'.repeat(40);
const env={GITHUB_SHA:sha,GITHUB_RUN_ID:'32',GITHUB_REPOSITORY:'adrienlopezcarreras-pixel/meliturgos-cloudflare',
  GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'schedule',TASK:task.id,
  OUTCOME:'PROPOSAL_TESTED',CHANGE_DIGEST:changeDigest(catalogChange(task,read))};
function fixture(overrides={}){
  const writes=[];
  const api=async(url,body)=>{
    if(body)writes.push(url);
    if(url==='/git/ref/heads/main')return {object:{sha}};
    if(url.startsWith('/git/ref/heads/fix/'))return {object:{sha:commit}};
    if(url.startsWith('/pulls?'))return overrides.existing||[];
    if(url.startsWith('/git/matching-refs/'))return [];
    if(url==='/git/commits/'+sha)return {sha,tree:{sha}};
    if(url==='/git/trees'){
      const scope=overrides.task||task;
      assert.deepEqual(body.tree.map(t=>t.path),[scope.code[0],scope.tests[0]]);
      return {sha:tree};
    }
    if(url==='/git/commits')return {sha:commit};
    if(url==='/git/refs'){assert.match(body.ref,/^refs\/heads\/fix\/max3-/);return {};}
    if(url==='/pulls'){assert.equal(body.base,'main');return {node_id:'PR91',number:91,head:{sha:commit},base:{sha}};}
    throw Error('unexpected operation');
  };
  return {writes,go:()=>publishProposal({task,env,read,verify:async()=>{},api,...overrides})};
}
test('reconstruct the reviewed diff only once and never write main',async()=>{
  const {writes,go}=fixture();
  assert.deepEqual(await go(),{status:'PULL_REQUEST',number:91});
  assert.deepEqual(writes,['/git/trees','/git/commits','/git/refs','/pulls']);
  const duplicate=fixture({existing:[{number:91}]});
  assert.equal((await duplicate.go()).status,'ALREADY_PROPOSED');
  assert.deepEqual(duplicate.writes,[]);
  assert.equal(catalogChange(task,()=>line+'\n'+line),null);
  assert.equal(catalogChange(task,()=>''),null);
});
test('reject altered outputs, stale base, STOP, PR events and wrong mission',async()=>{
  for(const opt of [{read:p=>read(p)+'\n'},{api:async()=>({object:{sha:tree}})},
    {verify:async()=>{throw Error('STOP');}},...[
      {OUTCOME:'TESTED'},{GITHUB_EVENT_NAME:'pull_request'},{GITHUB_REF:'refs/heads/other'},
      {CHANGE_DIGEST:'0'.repeat(64)},{TASK:'MEL-LIFE-01'},{GITHUB_REPOSITORY:'other/repo'}
    ].map(delta=>({env:{...env,...delta}}))]){
    const f=fixture(opt);await assert.rejects(f.go());assert.deepEqual(f.writes,[]);
  }
  let checks=0;
  const f=fixture({verify:async()=>{if(++checks===2)throw Error('STOP');}});
  await assert.rejects(f.go(),/STOP/);
  assert.deepEqual(f.writes,['/git/trees','/git/commits']);
});
test('test process has no write permission and publisher never runs candidate scripts',()=>{
  const [runner,publisher]=readFileSync('.github/workflows/max3-cloud.yml','utf8').split('\n  propose:');
  assert.doesNotMatch(runner,/contents: write|pull-requests: write|GH_TOKEN:/);
  assert.match(publisher,/needs: \[claim, test, finish\]/);
  assert.doesNotMatch(publisher,/npm |download-artifact|git apply/);
});

test('generated test resolves the actual catalog module relative to its own directory',async()=>{
  const files=catalogChange(task,read);
  const target=new URL('../'+files[1].path,import.meta.url);
  const spec=files[1].content.match(/await import\(([^)]+)\)/)[1];
  const resolved=new URL(JSON.parse(spec),target);
  assert.equal(resolved.href,new URL('../'+path,import.meta.url).href);
  assert.equal(typeof (await import(resolved.href)).benchmarkProposals,'function');
});

test('other contracts can restore one missing export and publish a tested two-file change',async t=>{
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {spawnSync}=await import('node:child_process');
  const root=mkdtempSync(join(tmpdir(),'max3-export-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const name of ['scripts','tests'])mkdirSync(join(root,name));
  const other={...task,id:'MEL-TEST-42',edit:null};
  const source='export function buildReprot(){return 42;}';
  const spec=['..',path].join('/');
  const tests="import {buildReport} from '"+spec+"';\nif(buildReport()!==42)throw Error('wrong value');\n";
  const get=p=>p===path?source:tests;
  const change=missionChange(other,get);
  assert.equal(change.missing,'buildReport');
  const childEnv={...process.env};delete childEnv.NODE_TEST_CONTEXT;
  const run=()=>spawnSync(process.execPath,['--test','--test-reporter=tap',other.tests[0]],{cwd:root,encoding:'utf8',env:childEnv});
  for(const f of change.files)writeFileSync(join(root,f.path),get(f.path));
  const red=run();
  assert.equal(red.status,1);
  assert.match(red.stdout,/does not provide an export named 'buildReport'/);
  for(const f of change.files)writeFileSync(join(root,f.path),f.content);
  const green=run();
  assert.equal(green.status,0,green.stdout);
  assert.match(green.stdout,/ok 1 - MAX3 public function buildReport/);
  const result=await fixture({task:other,read:get,env:{...env,TASK:other.id,CHANGE_DIGEST:changeDigest(change.files)}}).go();
  assert.equal(result.status,'PULL_REQUEST');
  assert.equal(missionChange({...other,blockedBy:['P']},get),null);
  assert.equal(missionChange({...other,canEdit:false},get),null);
  assert.equal(missionChange(other,p=>p===path?source+ "\nexport function biuldReport(){}":tests),null);
  assert.equal(missionChange(other,p=>change.files.find(f=>f.path===p).content),null);
});

test('reviewed continuity change produces code, regression, digest and a reconstructible PR',async t=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {spawnSync}=await import('node:child_process');
  const root=mkdtempSync(join(tmpdir(),'max3-review-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const life={id:'MEL-LIFE-01',canEdit:true,blockedBy:[],
    code:['src/continuity/life-contingency.js'],tests:['tests/life-contingency.test.mjs']};
  const source="export function dueLifeEvents(facts){\n  const due = [];\n  if(facts.ownerAbsent)due.push('OWNER_ABSENT');\n  return due;\n}";
  const tests="import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {dueLifeEvents} from './life.mjs';\n";
  const get=p=>p===life.code[0]?source:tests;
  const change=missionChange(life,get);
  assert.equal(change.requireRed,true);
  assert.equal(missionChange({...life,blockedBy:['P']},get),null);
  assert.equal(missionChange(life,p=>get(p)+get(p)),null);
  assert.equal(missionChange(life,p=>change.files.find(f=>f.path===p).content),null);
  const childEnv={...process.env};delete childEnv.NODE_TEST_CONTEXT;
  const run=()=>spawnSync(process.execPath,['--test','--test-reporter=tap','check.mjs'],{cwd:root,env:childEnv,encoding:'utf8'});
  writeFileSync(join(root,'check.mjs'),change.files[1].content);
  writeFileSync(join(root,'life.mjs'),source);
  const red=run();
  assert.equal(red.status,1,red.stdout);
  assert.match(red.stdout,/not ok 1 - max3-life-own-facts-regression/);
  assert.match(red.stdout,/code: 'ERR_ASSERTION'/);
  writeFileSync(join(root,'life.mjs'),change.files[0].content);
  const green=run();
  assert.equal(green.status,0,green.stdout);
  const opts={task:life,read:get,env:{...env,TASK:life.id,CHANGE_DIGEST:changeDigest(change.files)}};
  assert.equal((await fixture(opts).go()).status,'PULL_REQUEST');
  await assert.rejects(fixture({...opts,read:p=>get(p)+'\n'}).go(),/TESTED_CONTENT_MISMATCH/);
});

test('only request protected GitHub auto-merge for the tested head, never claim deployment',async()=>{
  for(const mode of ['protected','no checks','moved','denied','stop']){
    let mutations=0,checks=0;
    const graphql=async(query,variables)=>{
      if(query.startsWith('query')){
        assert.equal(variables.id,'PR91');
        return {data:{node:{headRefOid:mode==='moved'?tree:commit,baseRefOid:sha,baseRefName:'main',
          state:'OPEN',isDraft:false,baseRef:{branchProtectionRule:{requiresStatusChecks:true,
            requiredStatusCheckContexts:mode==='no checks'?[]:['contracts']}}}}};
      }
      mutations++;
      assert.match(query,/enablePullRequestAutoMerge/);
      assert.deepEqual(variables.input,{pullRequestId:'PR91',expectedHeadOid:commit,mergeMethod:'MERGE'});
      if(mode==='denied')return {errors:[{}]};
      return {data:{enablePullRequestAutoMerge:{pullRequest:{number:91,headRefOid:commit,autoMergeRequest:{enabledAt:'now'}}}}};
    };
    const f=fixture({graphql,verify:async()=>{if(++checks===4&&mode==='stop')throw Error('STOP');}});
    if(mode==='protected')assert.equal((await f.go()).status,'AUTO_MERGE_PENDING');
    else if(mode==='no checks')assert.equal((await f.go()).status,'PR_WAITING_REQUIRED_CHECKS_CONFIGURATION');
    else await assert.rejects(f.go(),/PR_STATE_UNCONFIRMED|AUTO_MERGE_UNCONFIRMED|STOP/);
    assert.equal(mutations,['protected','denied'].includes(mode)?1:0);
  }
});
