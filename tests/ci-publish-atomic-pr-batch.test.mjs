import test from 'node:test';
import assert from 'node:assert/strict';
import {publishAtomicPrBatch} from '../scripts/ci/publish-atomic-pr-batch.mjs';
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
function fixture({branch='fix/batch',head=b,remote=a,dirty='',sameTree=false,diverged=false,race=false,unconfirmed=false}={}){
 const calls=[];let reads=0,pushed=false;
 const git=args=>{calls.push(args);
 switch(args[0]){
 case 'symbolic-ref':return branch;
 case 'check-ref-format':return '';
 case 'rev-parse':return args[1]==='HEAD'?head:args[1]===b+'^{tree}'?c:sameTree?c:d;
 case 'status':return dirty;
 case 'ls-remote':reads++;return (pushed&&!unconfirmed?b:race&&reads>1?d:remote)+'\trefs/heads/'+branch;
 case 'merge-base':if(diverged)throw Error('NON_FAST_FORWARD');return '';
 case 'rev-list':return '3';
 case 'diff':return 'src/a.js\0tests/a.test.mjs\0docs/a.md\0';
 case 'push':pushed=true;return 'ok';
 default:throw Error('unexpected command');
 }};
 return {calls,run:opts=>publishAtomicPrBatch({expectedHead:b,expectedRemote:a,git,...opts})};
}
test('dry run groups three commits and changed files without push',()=>{const f=fixture();const p=f.run();assert.equal(p.status,'READY');assert.equal(p.commits,3);assert.equal(p.files.length,3);assert.ok(!f.calls.some(c=>c[0]==='push'));});
test('apply publishes exactly one ordinary ref update',()=>{const f=fixture();assert.equal(f.run({apply:true}).status,'PUBLISHED');assert.deepEqual(f.calls.filter(c=>c[0]==='push'),[['push','--porcelain','origin',b+':refs/heads/fix/batch']]);});
test('same SHA or tree does not publish',()=>{for(const opts of [{head:a},{sameTree:true}]){const f=fixture(opts);const p=f.run({expectedHead:opts.head||b,apply:true});assert.ok(p.status.startsWith('UNCHANGED'));assert.ok(!f.calls.some(c=>c[0]==='push'));}});
test('reject protected branches, dirty worktree, remote races and divergent history',()=>{for(const opts of [{branch:'main'},{branch:'candidate/mel-clean-autonomy'},{branch:'release/test'},{dirty:' M src/a.js'},{remote:d},{diverged:true},{race:true}]){const f=fixture(opts);assert.throws(()=>f.run({apply:true}));assert.ok(!f.calls.some(c=>c[0]==='push'));}});
test('invalid SHA or mismatched local head cannot publish',()=>{for(const opts of [{expectedHead:'main'},{expectedHead:d},{expectedRemote:'HEAD'}]){const f=fixture();assert.throws(()=>f.run({...opts,apply:true}));assert.ok(!f.calls.some(c=>c[0]==='push'));}});
test('unverified post-push state never retries',()=>{const f=fixture({unconfirmed:true});assert.throws(()=>f.run({apply:true}),/DO_NOT_RETRY/);assert.equal(f.calls.filter(c=>c[0]==='push').length,1);});
