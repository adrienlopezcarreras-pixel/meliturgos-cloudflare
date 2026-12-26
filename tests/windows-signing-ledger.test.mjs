import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync, linkSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { issueApproval,issueOwnerApproval,publicKeyFingerprint } from '../scripts/ci/windows-signing-approval.mjs';
import { consumeApprovalPersistent, revokeApproval, verifyLedger } from '../scripts/ci/windows-signing-ledger.mjs';

const key = Buffer.alloc(32, 7);
const base = { artifactSha256: 'a'.repeat(64), signerThumbprint: 'C'.repeat(40), sourceSha: 'b'.repeat(40), nonce: 'f'.repeat(32), now: 1_000_000 };
const expected = (ledgerDir, o = {}) => ({ artifactSha256: base.artifactSha256, signerThumbprint: base.signerThumbprint, sourceSha: base.sourceSha, key, ledgerDir, now: 1_000_001, ...o });
const withDir = fn => async () => { const d = realpathSync.native(mkdtempSync(join(tmpdir(), 'sig-ledger-'))); try { await fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };

test('a consumed approval stays consumed across a restart (new process)', withDir(async dir => {
  const approval = issueApproval(base, key);
  assert.match(consumeApprovalPersistent(approval, expected(dir)), /^[0-9a-f]{64}$/);
  const code = `import {consumeApprovalPersistent as c} from ${JSON.stringify(new URL('../scripts/ci/windows-signing-ledger.mjs', import.meta.url).href)};
try{c(${JSON.stringify(approval)},{artifactSha256:${JSON.stringify(base.artifactSha256)},signerThumbprint:${JSON.stringify(base.signerThumbprint)},sourceSha:${JSON.stringify(base.sourceSha)},key:Buffer.alloc(32,7),ledgerDir:${JSON.stringify(dir)},now:1000001})}catch(e){console.log(e.message)}`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]);
  assert.equal(stdout.trim(), 'SIGNING_APPROVAL_REPLAYED');
}));

test('concurrent consumers of one approval: exactly one wins', withDir(async dir => {
  const approval = issueApproval(base, key);
  const results = await Promise.all(Array.from({ length: 12 }, async () => {
    try { consumeApprovalPersistent(approval, expected(dir)); return 'ok'; } catch (e) { return e.message; }
  }));
  assert.equal(results.filter(r => r === 'ok').length, 1);
  assert.ok(results.filter(r => r !== 'ok').every(r => r === 'SIGNING_APPROVAL_REPLAYED'));
}));

test('a revoked approval is refused and a failed validation does not burn the nonce', withDir(async dir => {
  const approval = issueApproval(base, key);
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir, { artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_ARTIFACT_MISMATCH' });
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir, { now: 1_000_000 + 11 * 60 * 1000 })), { message: 'SIGNING_APPROVAL_EXPIRED' });
  revokeApproval(approval.nonce, { ledgerDir: dir });
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir)), { message: 'SIGNING_APPROVAL_REVOKED' });
  const second = issueApproval({ ...base, nonce: 'd'.repeat(32) }, key);
  assert.ok(consumeApprovalPersistent(second, expected(dir)));
}));

test('an interrupted claim (empty record) fails closed instead of allowing a second signature', withDir(async dir => {
  const approval = issueApproval(base, key);
  mkdirSync(join(dir, 'consumed'), { recursive: true });
  writeFileSync(join(dir, 'consumed', approval.nonce), '');
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir)), { message: 'SIGNING_APPROVAL_REPLAYED' });
}));

test('verifyLedger reports interrupted and corrupt claims without freeing them', withDir(async dir => {
  const approval = issueApproval(base, key);
  consumeApprovalPersistent(approval, expected(dir));
  assert.deepEqual(verifyLedger(dir), { consumed: 1, interrupted: [], corrupt: [], revoked: 0 });
  writeFileSync(join(dir, 'consumed', 'e'.repeat(32)), '');
  writeFileSync(join(dir, 'consumed', 'd'.repeat(32)), JSON.stringify({ nonce: 'c'.repeat(32), digest: 'x' }));
  const report = verifyLedger(dir);
  assert.deepEqual([report.interrupted, report.corrupt], [['e'.repeat(32)], ['d'.repeat(32)]]);
  assert.deepEqual(verifyLedger(join(dir, 'missing')), { consumed: 0, interrupted: [], corrupt: [], revoked: 0 });
}));

test('separate processes racing on one approval: at most one consumes it', withDir(async dir => {
  const approval = issueApproval(base, key);
  const mod = new URL('../scripts/ci/windows-signing-ledger.mjs', import.meta.url).href;
  const code = `import {consumeApprovalPersistent as c} from ${JSON.stringify(mod)};
try{c(${JSON.stringify(approval)},{artifactSha256:${JSON.stringify(base.artifactSha256)},signerThumbprint:${JSON.stringify(base.signerThumbprint)},sourceSha:${JSON.stringify(base.sourceSha)},key:Buffer.alloc(32,7),ledgerDir:${JSON.stringify(dir)},now:1000001});console.log('ok')}catch(e){console.log(e.message)}`;
  const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]).then(r => r.stdout.trim());
  const results = await Promise.all(Array.from({ length: 8 }, run));
  assert.equal(results.filter(r => r === 'ok').length, 1);
  assert.ok(results.every(r => r === 'ok' || r === 'SIGNING_APPROVAL_REPLAYED' || r === 'SIGNING_APPROVAL_DECISION_RESERVED'));
}));


test('revocation and consumption arbitrate one nonce across separate processes', withDir(async dir => {
  const mod = new URL('../scripts/ci/windows-signing-ledger.mjs', import.meta.url).href;
  for (let i=0;i<8;i++) {
    const nonce=i.toString(16).padStart(32,'0');
    const approval=issueApproval({...base,nonce},key);
    const consume=`import {consumeApprovalPersistent as c} from ${JSON.stringify(mod)};
      try { c(${JSON.stringify(approval)},{...${JSON.stringify({...expected(dir),key:undefined})},key:Buffer.alloc(32,7)});console.log('CONSUMED'); } catch(e) {console.log(e.message);}`;
    const revoke=`import {revokeApproval as r} from ${JSON.stringify(mod)};
      try {r(${JSON.stringify(nonce)},{ledgerDir:${JSON.stringify(dir)}});console.log('REVOKED');}catch(e){console.log(e.message);}`;
    const run=code=>promisify(execFile)(process.execPath,['--input-type=module','-e',code]).then(r=>r.stdout.trim());
    const [claimed,revoked]=await Promise.all([run(consume),run(revoke)]);
    assert.notEqual(claimed==='CONSUMED',revoked==='REVOKED','exactly one operation wins');
    if(claimed==='CONSUMED') {
      assert.ok(['SIGNING_APPROVAL_REVOCATION_TOO_LATE','SIGNING_APPROVAL_DECISION_RESERVED'].includes(revoked),revoked);
      assert.throws(()=>revokeApproval(nonce,{ledgerDir:dir}),{message:'SIGNING_APPROVAL_REVOCATION_TOO_LATE'});
    } else {
      assert.ok(['SIGNING_APPROVAL_REVOKED','SIGNING_APPROVAL_DECISION_RESERVED'].includes(claimed),claimed);
      assert.throws(()=>consumeApprovalPersistent(approval,expected(dir)),{message:'SIGNING_APPROVAL_REVOKED'});
    }
  }
  const report=verifyLedger(dir);
  assert.equal(report.consumed+report.revoked,8);
  assert.deepEqual(report.interrupted,[]);
  assert.deepEqual(report.corrupt,[]);
}));

test('interrupted shared decision refuses both operations and is reported without freeing it', withDir(async dir => {
  const approval=issueApproval(base,key);
  mkdirSync(join(dir,'decisions'),{recursive:true});
  writeFileSync(join(dir,'decisions',approval.nonce),'');
  assert.throws(()=>consumeApprovalPersistent(approval,expected(dir)),{message:'SIGNING_APPROVAL_DECISION_RESERVED'});
  assert.throws(()=>revokeApproval(approval.nonce,{ledgerDir:dir}),{message:'SIGNING_APPROVAL_DECISION_RESERVED'});
  assert.deepEqual(verifyLedger(dir),{consumed:0,revoked:0,interrupted:[approval.nonce],corrupt:[]});
}));

test('asymmetric owner approvals retain cross-process anti-replay and revocation without private key access',withDir(async dir=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const pin=publicKeyFingerprint(publicKey);
  const scope={...base,operation:'ENGINE_ONLY'};
  const approval=issueOwnerApproval(scope,privateKey);
  const mod=new URL('../scripts/ci/windows-signing-ledger.mjs',import.meta.url).href;
  const pem=publicKey.export({format:'pem',type:'spki'});
  const args={artifactSha256:base.artifactSha256,signerThumbprint:base.signerThumbprint,
    sourceSha:base.sourceSha,operation:scope.operation,ownerPublicKeySha256:pin,ledgerDir:dir,now:base.now+1};
  const run=a=>promisify(execFile)(process.execPath,['--input-type=module','-e',
    `import {createPublicKey} from 'node:crypto';import {consumeApprovalPersistent as c} from ${JSON.stringify(mod)};
      try{c(${JSON.stringify(a)},{...${JSON.stringify(args)},ownerPublicKey:createPublicKey(${JSON.stringify(pem)})});console.log('ok')}catch(e){console.log(e.message)}`]).then(r=>r.stdout.trim());
  const results=await Promise.all(Array.from({length:6},()=>run(approval)));
  assert.equal(results.filter(r=>r==='ok').length,1);
  assert.ok(results.every(r=>['ok','SIGNING_APPROVAL_REPLAYED','SIGNING_APPROVAL_DECISION_RESERVED'].includes(r)));
  const revoked=issueOwnerApproval({...scope,nonce:'d'.repeat(32)},privateKey);
  revokeApproval(revoked.nonce,{ledgerDir:dir});
  assert.equal(await run(revoked),'SIGNING_APPROVAL_REVOKED');
  assert.deepEqual(verifyLedger(dir),{consumed:1,interrupted:[],corrupt:[],revoked:1});
}));

test('ledger refuses redirected decision directories and writes nothing outside the registry',withDir(async dir=>{
  const ledger=join(dir,'ledger'),outside=join(dir,'outside');
  mkdirSync(ledger);mkdirSync(outside);
  symlinkSync(outside,join(ledger,'decisions'),process.platform==='win32'?'junction':'dir');
  const approval=issueApproval(base,key);
  assert.throws(()=>consumeApprovalPersistent(approval,expected(ledger)),{message:'SIGNING_APPROVAL_LEDGER_PATH_INVALID'});
  assert.throws(()=>revokeApproval(approval.nonce,{ledgerDir:ledger}),{message:'SIGNING_APPROVAL_LEDGER_PATH_INVALID'});
  assert.throws(()=>verifyLedger(ledger),{message:'SIGNING_APPROVAL_LEDGER_PATH_INVALID'});
  assert.equal(existsSync(join(outside,approval.nonce)),false);
  assert.equal(existsSync(join(ledger,'consumed')),false);
}));

test('ledger audit identifies corrupt revocations, non-object decisions and aliased records without clearing claims',withDir(async dir=>{
  const approval=issueApproval(base,key);
  const a=approval.nonce,b='d'.repeat(32),c='e'.repeat(32);
  for(const name of ['consumed','revoked','decisions'])mkdirSync(join(dir,name));
  writeFileSync(join(dir,'revoked',a),JSON.stringify({nonce:a,revoked_at:'not-a-date'}));
  writeFileSync(join(dir,'decisions',a),JSON.stringify({nonce:a,kind:'REVOKE'}));
  writeFileSync(join(dir,'decisions',b),'null');
  writeFileSync(join(dir,'outside'),JSON.stringify({nonce:c,kind:'CONSUME'}));
  linkSync(join(dir,'outside'),join(dir,'decisions',c));
  const result=verifyLedger(dir);
  assert.deepEqual(new Set(result.corrupt),new Set([a,b,c]));
  assert.equal(result.revoked,1);
  assert.throws(()=>revokeApproval(a,{ledgerDir:dir}),{message:'SIGNING_APPROVAL_REVOKED_INVALID'});
  assert.throws(()=>consumeApprovalPersistent(approval,expected(dir)),{message:'SIGNING_APPROVAL_REVOKED'});
  assert.equal(existsSync(join(dir,'decisions',b)),true);
  assert.equal(existsSync(join(dir,'decisions',c)),true);
}));
