import test from 'node:test';
import assert from 'node:assert/strict';
import { deletableBranches, applyTarget, protectedOpenRefs, mainMergedHeads, pages } from '../scripts/ops/branch-cleanup.mjs';

test('branch cleanup keeps protected, open and unmerged branches', () => {
  const branches = [
    { name: 'main', sha: 'm' }, { name: 'candidate/x', sha: 'c' }, { name: 'release/r', sha: 'r' },
    { name: 'claude/open', sha: 'o' }, { name: 'claude/squashed', sha: 's' },
    { name: 'claude/moved-after-merge', sha: 'new' }, { name: 'fix/ancestor', sha: 'a' }, { name: 'fix/wip', sha: 'w' },
  ];
  const out = deletableBranches({
    branches,
    openHeads: new Set(['claude/open']),
    mergedHeads: new Map([['claude/squashed', 's'], ['claude/moved-after-merge', 'old'], ['claude/open', 'o']]),
    ancestorOfMain: name => name === 'fix/ancestor' || name === 'main',
  });
  assert.deepEqual(out.map(b => b.name), ['claude/squashed', 'fix/ancestor']);
});

test('protected branch metadata overrides otherwise eligible SHA',()=>{
 const branches=[{name:'fix/protected',sha:'a',protected:true},{name:'fix/merged',sha:'b',protected:false}];
 assert.deepEqual(deletableBranches({branches,openHeads:new Set(),mergedHeads:new Map([['fix/protected','a'],['fix/merged','b']]),ancestorOfMain:()=>true}).map(b=>b.name),['fix/merged']);
});
test('cleanup skips moved, protected, missing and reopened branches',async()=>{
 const target={name:'fix/example',sha:'old'};
 for(const branch of [null,{commit:{sha:'new'}},{protected:true,commit:{sha:'old'}}]){
  assert.equal(await applyTarget(target,{readBranch:async()=>branch,readOpenHeads:async()=>new Set(),deleteWithLease:async()=>assert.fail('unexpected deletion')}),'skipped');
 }
 assert.equal(await applyTarget(target,{readBranch:async()=>({commit:{sha:'old'}}),readOpenHeads:async()=>new Set([target.name]),deleteWithLease:async()=>assert.fail('reopened PR')}),'skipped');
 let deleted=[];
 assert.equal(await applyTarget(target,{readBranch:async()=>({commit:{sha:'old'}}),readOpenHeads:async()=>new Set(),deleteWithLease:async(...a)=>deleted.push(a)}),'deleted');
 assert.deepEqual(deleted,[[target.name,target.sha]]);
});
test('a failed lease is surfaced rather than silently deleting a newer head',async()=>{
 await assert.rejects(applyTarget({name:'fix/example',sha:'old'},{readBranch:async()=>({commit:{sha:'old'}}),readOpenHeads:async()=>new Set(),deleteWithLease:async()=>{throw Error('stale lease')}}),/stale lease/);
});

test('open PR target branches and same-repository source branches are retained',()=>{
 const repo='owner/repo';
 const side=ref=>({ref,repo:{full_name:repo}});
 assert.deepEqual([...protectedOpenRefs([{head:side('fix/open'),base:side('integration/active')},{head:{ref:'foreign',repo:{full_name:'other/repo'}},base:side('main')}],repo)],['fix/open','integration/active','main']);
});
test('only merged PRs with a merge commit reachable from main qualify',()=>{
 const repo='owner/repo',a='a'.repeat(40),b='b'.repeat(40);
 const pr=(ref,base,sha)=>({merged_at:'2026-12-01',base:{ref:base,repo:{full_name:repo}},head:{ref,sha:'head',repo:{full_name:repo}},merge_commit_sha:sha});
 const result=mainMergedHeads([pr('fix/yes','main',a),pr('fix/integration','integration',a),pr('fix/unknown','main',b)],repo,(_,sha)=>sha===a);
 assert.deepEqual([...result.keys()],['fix/yes']);
});

test('pagination reaches a short final page and preserves existing filters', async () => {
  const calls = [];
  const first = Array.from({length:100}, (_,i)=>({id:i}));
  const last = [{id:100}];
  const rows = await pages('pulls?state=open', {maxPages:2, request:async url=>{
    calls.push(url);
    return calls.length===1 ? first : last;
  }});
  assert.deepEqual(rows,[...first,...last]);
  assert.deepEqual(calls,['pulls?state=open&per_page=100&page=1','pulls?state=open&per_page=100&page=2']);
});

test('pagination fails closed rather than returning an incomplete protection list', async () => {
  let calls=0;
  await assert.rejects(pages('pulls?state=open',{maxPages:2,request:async()=>{
    calls++;
    return Array.from({length:100},()=>({}));
  }}),/Incomplete branch cleanup inventory/);
  assert.equal(calls,2);
  await assert.rejects(pages('branches',{request:async()=>({message:'unexpected payload'})}),/Invalid branch cleanup pagination response/);
});

test('an incomplete open PR inventory prevents deletion at the apply boundary', async () => {
  const target={name:'fix/example',sha:'old'};
  await assert.rejects(applyTarget(target,{
    readBranch:async()=>({commit:{sha:'old'}}),
    readOpenHeads:async()=>new Set(await pages('pulls?state=open',{maxPages:1,request:async()=>Array(100).fill({})})),
    deleteWithLease:async()=>assert.fail('deletion on partial inventory')
  }),/Incomplete branch cleanup inventory/);
});
