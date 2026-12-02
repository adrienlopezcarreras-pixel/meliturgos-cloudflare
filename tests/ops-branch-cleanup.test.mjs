import test from 'node:test';
import assert from 'node:assert/strict';
import { deletableBranches, applyTarget } from '../scripts/ops/branch-cleanup.mjs';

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
