import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogChange,changeDigest} from '../src/max3/cloud-catalog-change.mjs';
import {publishProposal} from '../src/max3/cloud-publish.mjs';

const path='scripts/workers-ai-catalog-diff.mjs';
const task={id:'MEL-AUDIT-06',edit:{path},tests:['tests/workers-ai-catalog-proposals.test.mjs']};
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
      assert.deepEqual(body.tree.map(t=>t.path),[path,...task.tests]);
      return {sha:tree};
    }
    if(url==='/git/commits')return {sha:commit};
    if(url==='/git/refs'){assert.match(body.ref,/^refs\/heads\/fix\/max3-/);return {};}
    if(url==='/pulls'){assert.equal(body.base,'main');return {number:91,head:{sha:commit},base:{sha}};}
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
