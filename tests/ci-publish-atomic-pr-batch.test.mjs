import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {planConcurrentBatch,planPinnedSignedInput,publishAtomicPrBatch} from '../scripts/ci/publish-atomic-pr-batch.mjs';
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

const evidenceBytes=Buffer.from('exact fixture\r\nsigned bytes\r\n'),evidenceDigest=createHash('sha256').update(evidenceBytes).digest('hex');
function evidenceFixture({parents=a,files='M\0dist/MEL-Computer-Companion.ps1\0',blob=c,mode='100644',bytes=evidenceBytes}={}){
 const calls=[];
 const git=args=>{calls.push(args);switch(args[0]){
 case 'rev-parse':return args[1]===b+'^{commit}'?b:blob;
 case 'show':return parents;
 case 'diff':return files;
 case 'ls-tree':return mode+' blob '+blob+'\tdist/MEL-Computer-Companion.ps1';
 case 'check-ref-format':return '';
 default:throw Error('unexpected command');
 }};
 return {calls,run:patch=>planPinnedSignedInput({commit:b,parent:a,blob:c,sha256:evidenceDigest,git,readBlob:()=>bytes,...patch})};
}
test('exact signed input produces an archive reference plan, never a PR or release approval',()=>{
 const f=evidenceFixture(),r=f.run();
 assert.equal(r.branch,'archive/companion-signed-input/'+b);assert.equal(r.blob,c);assert.equal(r.sha256,evidenceDigest);assert.equal(r.bytes,evidenceBytes.length);
 assert.equal(r.open_pr,false);assert.equal(r.pushed,false);assert.equal(r.authenticode_verified,false);assert.equal(r.release_qualified,false);
 assert.ok(!f.calls.some(c=>['push','checkout','update-ref'].includes(c[0])));
});
test('signed input rejects mixed paths, rename, wrong parent, wrong blob and special file modes',()=>{
 for(const patch of [{parents:a+' '+d},{files:'M\0dist/MEL-Computer-Companion.ps1\0M\0src/index.js\0'},{files:'A\0dist/MEL-Computer-Companion.ps1\0'},{blob:d},{mode:'120000'}])assert.throws(()=>evidenceFixture(patch).run());
});
test('signed input rejects altered bytes, wrong digest and symbolic identities',()=>{
 for(const patch of [{bytes:Buffer.from('changed')},{bytes:evidenceBytes.toString()}])assert.throws(()=>evidenceFixture(patch).run());
 for(const patch of [{sha256:'f'.repeat(64)},{commit:'HEAD'},{parent:'main'},{blob:'dist/file'}])assert.throws(()=>evidenceFixture().run(patch));
});

test('real Git CLI preserves exact paths and bytes and pushes one local-only batch',()=>{
 const dir=mkdtempSync(join(tmpdir(),'via-atomic-batch-'));
 const work=join(dir,'work'),remote=join(dir,'remote.git');
 const helper=fileURLToPath(new URL('../scripts/ci/publish-atomic-pr-batch.mjs',import.meta.url));
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000}).trim();
 const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[helper,...args],{cwd:work,encoding:'utf8',timeout:30000}));
 try{
  mkdirSync(work);git(dir,'init','--bare',remote);git(work,'init','-b','fix/batch');
  git(work,'config','user.name','CI fixture');git(work,'config','user.email','ci@example.invalid');git(work,'config','commit.gpgsign','false');git(work,'config','core.autocrlf','false');
  mkdirSync(join(work,'dist'));writeFileSync(join(work,'dist','MEL-Computer-Companion.ps1'),'unsigned fixture\r\n');
  git(work,'add','.');git(work,'commit','-m','base');const base=git(work,'rev-parse','HEAD');
  git(work,'remote','add','origin',remote);git(work,'push','origin','fix/batch');
  writeFileSync(join(work,'dist','MEL-Computer-Companion.ps1'),evidenceBytes);git(work,'add','.');git(work,'commit','-m','pinned fixture');
  const signed=git(work,'rev-parse','HEAD'),blob=git(work,'rev-parse','HEAD:dist/MEL-Computer-Companion.ps1');
  const plan=cli('--plan-signed-input',signed,base,blob,evidenceDigest);
  assert.equal(plan.sha256,evidenceDigest);assert.equal(plan.bytes,evidenceBytes.length);assert.equal(plan.open_pr,false);
  writeFileSync(join(work,'dist','MEL-Computer-Companion.ps1'),'dirty fixture');
  assert.equal(cli('--plan-signed-input',signed,base,blob,evidenceDigest).sha256,evidenceDigest);
  git(work,'restore','dist/MEL-Computer-Companion.ps1');
  writeFileSync(join(work,' leading.txt'),'fixture');git(work,'add','.');git(work,'commit','-m','second change');
  const head=git(work,'rev-parse','HEAD');
  const dry=cli(head,base);assert.equal(dry.status,'READY');assert.equal(dry.commits,2);assert.deepEqual(dry.files,[' leading.txt','dist/MEL-Computer-Companion.ps1']);
  assert.equal(git(dir,'--git-dir',remote,'rev-parse','refs/heads/fix/batch'),base);
  assert.equal(cli(head,base,'--apply').status,'PUBLISHED');
  assert.equal(git(dir,'--git-dir',remote,'rev-parse','refs/heads/fix/batch'),head);
  assert.equal(cli(head,head,'--apply').status,'UNCHANGED_SHA');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('preflight detects shared paths and directory conflicts without treating a clean list as merge proof',()=>{
 const git=args=>{
  if(args[0]==='rev-parse')return args[1].slice(0,40);
  if(args[0]==='merge-base')return args[1]==='--all'?a:'';
  if(args[0]==='diff')return args[5]===b?'src/a.js\0dir\0':'src/a.js\0dir/file.js\0other.js\0';
  throw Error('unexpected command');
 };
 const x=planConcurrentBatch({base:a,upstream:b,head:c,git});
 assert.equal(x.status,'PATH_OVERLAP');
 assert.deepEqual(x.overlap,[{batch:'dir/file.js',upstream:'dir'},{batch:'src/a.js',upstream:'src/a.js'}]);
 assert.equal(x.merge_verified,false);assert.equal(x.tests_verified,false);assert.equal(x.pushed,false);
 const y=planConcurrentBatch({base:a,upstream:b,head:c,git:args=>args[0]==='diff'&&args[5]===c?'unrelated\0':git(args)});
 assert.equal(y.status,'NO_PATH_OVERLAP');assert.equal(y.merge_verified,false);
});
test('preflight rejects symbolic and ambiguous bases before any publication',()=>{
 const git=args=>args[0]==='rev-parse'?args[1].slice(0,40):args[0]==='merge-base'&&args[1]==='--all'?a+'\n'+d:'';
 assert.throws(()=>planConcurrentBatch({base:'main',upstream:b,head:c,git}),/EXACT_PREFLIGHT_SHA_REQUIRED/);
 assert.throws(()=>planConcurrentBatch({base:a,upstream:b,head:c,git}),/PREFLIGHT_BASE_NOT_EXACT/);
});
