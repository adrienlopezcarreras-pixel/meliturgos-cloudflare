import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { issueApproval, consumeApproval, issueOwnerApproval, publicKeyFingerprint, publisherRotationFingerprint, VIA_HOST_STAGE_SHA256, MAX_APPROVAL_TTL_MS } from '../scripts/ci/windows-signing-approval.mjs';
import { consumeApprovalPersistent, revokeApproval, verifyLedger } from '../scripts/ci/windows-signing-ledger.mjs';

const key = Buffer.alloc(32, 7);
const base = { artifactSha256: 'a'.repeat(64), signerThumbprint: 'C'.repeat(40), sourceSha: 'b'.repeat(40), nonce: 'f'.repeat(32), now: 1_000_000 };
const ctx = (o = {}) => ({ artifactSha256: base.artifactSha256, signerThumbprint: base.signerThumbprint, sourceSha: base.sourceSha, key, consumed: new Set(), now: 1_000_001, ...o });

test('an approval authorizes exactly one operation for one artifact, signer and source', () => {
  const approval = issueApproval(base, key);
  const consumed = new Set();
  assert.match(consumeApproval(approval, ctx({ consumed })), /^[0-9a-f]{64}$/);
  assert.throws(() => consumeApproval(approval, ctx({ consumed })), { message: 'SIGNING_APPROVAL_REPLAYED' });
});

test('forged, mismatched, expired or over-long approvals are refused', () => {
  const approval = issueApproval(base, key);
  assert.throws(() => consumeApproval({ ...approval, artifact_sha256: 'e'.repeat(64) }, ctx({ artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_MAC_INVALID' });
  assert.throws(() => consumeApproval(approval, ctx({ artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_ARTIFACT_MISMATCH' });
  assert.throws(() => consumeApproval(approval, ctx({ signerThumbprint: 'D'.repeat(40) })), { message: 'SIGNING_APPROVAL_SIGNER_MISMATCH' });
  assert.throws(() => consumeApproval(approval, ctx({ now: 1_000_000 + 11 * 60 * 1000 })), { message: 'SIGNING_APPROVAL_EXPIRED' });
  assert.throws(() => consumeApproval(approval, ctx({ key: Buffer.alloc(32, 9) })), { message: 'SIGNING_APPROVAL_MAC_INVALID' });
  assert.throws(() => issueApproval({ ...base, ttlMs: 3_600_000 }, key), { message: 'SIGNING_APPROVAL_TTL_INVALID' });
});


test('the verifier refuses weak keys and noncanonical MACs without burning a nonce', () => {
  const approval=issueApproval(base,key);
  const fields=[approval.schema,approval.artifact_sha256,approval.signer_thumbprint,approval.source_sha,approval.nonce,approval.issued_at,approval.expires_at];
  const weak=Buffer.alloc(1,7);
  const forged={...approval,mac:createHmac('sha256',weak).update(JSON.stringify(fields)).digest('hex')};
  const consumed=new Set();
  assert.throws(()=>consumeApproval(forged,ctx({key:weak,consumed})),{message:'SIGNING_APPROVAL_KEY_TOO_SHORT'});
  for(const mac of [approval.mac+'zz',approval.mac+'f',approval.mac.toUpperCase(),[approval.mac]])
    assert.throws(()=>consumeApproval({...approval,mac},ctx({consumed})),{message:'SIGNING_APPROVAL_MAC_INVALID'});
  assert.equal(consumed.size,0);
  assert.match(consumeApproval(approval,ctx({consumed})),/^[0-9a-f]{64}$/);
});

const ownerKeys=generateKeyPairSync('ed25519');
const ownerPin=publicKeyFingerprint(ownerKeys.publicKey);
const ownerBase={...base,operation:'PRESERVE_SIGNED_ENGINE',signedEngineSha256:'d'.repeat(64)};
const ownerCtx=(o={})=>({...ctx(),key:undefined,ownerPublicKey:ownerKeys.publicKey,
  ownerPublicKeySha256:ownerPin,operation:ownerBase.operation,signedEngineSha256:ownerBase.signedEngineSha256,...o});

test('owner approval cannot be issued by the public verifier or transferred across operations',()=>{
  const approval=issueOwnerApproval(ownerBase,ownerKeys.privateKey);
  const consumed=new Set();
  assert.throws(()=>issueOwnerApproval(ownerBase,ownerKeys.publicKey),{message:'SIGNING_APPROVAL_OWNER_KEY_INVALID'});
  assert.throws(()=>consumeApproval(approval,ownerCtx({operation:'ENGINE_ONLY',signedEngineSha256:'',consumed})),{message:'SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH'});
  assert.throws(()=>consumeApproval(approval,ownerCtx({signedEngineSha256:'9'.repeat(64),consumed})),{message:'SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH'});
  assert.throws(()=>consumeApproval(approval,ownerCtx({ownerPublicKeySha256:'0'.repeat(64),consumed})),{message:'SIGNING_APPROVAL_OWNER_PIN_MISMATCH'});
  assert.throws(()=>consumeApproval({...approval,operation:'ENGINE_ONLY',signed_engine_sha256:''},ownerCtx({consumed})),{message:'SIGNING_APPROVAL_OWNER_SIGNATURE_INVALID'});
  assert.throws(()=>consumeApproval(issueApproval(base,key),ownerCtx({consumed})),{message:'SIGNING_APPROVAL_OWNER_SCHEMA_REQUIRED'});
  assert.throws(()=>consumeApproval({...approval,extra:true},ownerCtx({consumed})),{message:'SIGNING_APPROVAL_OWNER_SHAPE_INVALID'});
  assert.throws(()=>consumeApproval(approval,ownerCtx({now:base.now+600001,consumed})),{message:'SIGNING_APPROVAL_EXPIRED'});
  assert.equal(consumed.size,0);
  assert.match(consumeApproval(approval,ownerCtx({consumed})),/^[0-9a-f]{64}$/);
  assert.throws(()=>consumeApproval(approval,ownerCtx({consumed})),{message:'SIGNING_APPROVAL_REPLAYED'});
  const via=issueOwnerApproval({...base,operation:'VIA_INITIAL_ENGINE',reviewApprovalSha256:'8'.repeat(64)},ownerKeys.privateKey);
  assert.throws(()=>consumeApproval(via,ownerCtx({operation:'VIA_INITIAL_ENGINE',signedEngineSha256:'',reviewApprovalSha256:'9'.repeat(64)})),{message:'SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH'});
  assert.match(consumeApproval(via,ownerCtx({operation:'VIA_INITIAL_ENGINE',signedEngineSha256:'',reviewApprovalSha256:'8'.repeat(64)})),/^[0-9a-f]{64}$/);
});

test('actual signing gate requires owner public key pin, rejects HMAC/private PEM/forgery and binds operation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-approval-gate-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approval=issueOwnerApproval({...ownerBase,now:Date.now()},ownerKeys.privateKey);
  const keyFile=join(dir,'key.pem'),approvalFile=join(dir,'approval.json'),ledger=join(dir,'ledger');
  const publicPem=ownerKeys.publicKey.export({format:'pem',type:'spki'});
  writeFileSync(approvalFile,JSON.stringify(approval));
  const args=['--approval',approvalFile,'--key-file',keyFile,'--ledger-dir',ledger,
    '--artifact-sha256',base.artifactSha256,'--thumbprint',base.signerThumbprint,'--source-sha',base.sourceSha,
    '--owner-public-key-sha256',ownerPin,'--operation',ownerBase.operation,'--signed-engine-sha256',ownerBase.signedEngineSha256];
  const run=(argv=args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/ci/windows-signing-gate.mjs',import.meta.url)),...argv],{encoding:'utf8'});
  const deny=(pattern,argv=args)=>{const denied=run(argv);assert.equal(denied.status,1,denied.stdout);assert.match(denied.stderr,pattern);assert.equal(existsSync(ledger),false);};
  for(const raw of [key.toString('hex'),ownerKeys.privateKey.export({format:'pem',type:'pkcs8'}),publicPem+'bad']){
    writeFileSync(keyFile,raw);deny(/SIGNING_GATE_KEY_INVALID/);
  }
  writeFileSync(keyFile,publicPem);
  for(const extra of [['--source-sha',base.sourceSha],['--unrecognized','x'],['--approval']])deny(/SIGNING_GATE_ARGS_INVALID/,[...args,...extra]);
  deny(/SIGNING_GATE_ARG_REQUIRED:--owner-public-key-sha256/,args.filter((v,i)=>i!==args.indexOf('--owner-public-key-sha256')&&i!==args.indexOf('--owner-public-key-sha256')+1));
  deny(/SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH/,args.map(v=>v===ownerBase.signedEngineSha256?'0'.repeat(64):v));
  writeFileSync(approvalFile,JSON.stringify(issueApproval({...base,now:Date.now()},key)));
  deny(/SIGNING_APPROVAL_OWNER_SCHEMA_REQUIRED/);
  const attacker=generateKeyPairSync('ed25519');
  writeFileSync(keyFile,attacker.publicKey.export({format:'pem',type:'spki'}));
  writeFileSync(approvalFile,JSON.stringify(issueOwnerApproval({...ownerBase,now:Date.now()},attacker.privateKey)));
  deny(/SIGNING_APPROVAL_OWNER_PIN_MISMATCH/);
  writeFileSync(keyFile,publicPem);
  writeFileSync(approvalFile,JSON.stringify({...approval,signature:'0'.repeat(128)}));
  deny(/SIGNING_APPROVAL_OWNER_SIGNATURE_INVALID/);
  writeFileSync(approvalFile,JSON.stringify(approval));
  const accepted=run();assert.equal(accepted.status,0,accepted.stderr);assert.match(accepted.stdout.trim(),/^[0-9a-f]{64}$/);
  assert.match(run().stderr,/SIGNING_APPROVAL_REPLAYED/);
});

test('signing gate refuses malformed, oversized and aliased inputs without logging bytes or consuming the approval',t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-approval-input-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approval=issueOwnerApproval({...ownerBase,now:Date.now()},ownerKeys.privateKey);
  const keyFile=join(dir,'key.pem'),approvalFile=join(dir,'approval.json'),ledger=join(dir,'ledger');
  const publicPem=ownerKeys.publicKey.export({format:'pem',type:'spki'});
  const args=['--approval',approvalFile,'--key-file',keyFile,'--ledger-dir',ledger,
    '--artifact-sha256',base.artifactSha256,'--thumbprint',base.signerThumbprint,'--source-sha',base.sourceSha,
    '--owner-public-key-sha256',ownerPin,'--operation',ownerBase.operation,'--signed-engine-sha256',ownerBase.signedEngineSha256];
  const run=()=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/ci/windows-signing-gate.mjs',import.meta.url)),...args],{encoding:'utf8',timeout:10000});
  const deny=code=>{const r=run();assert.equal(r.status,1);assert.equal(r.stdout,'');
    assert.equal(r.stderr.trim(),code);assert.equal(existsSync(ledger),false);};
  writeFileSync(keyFile,publicPem);
  for(const payload of ['fixture-sensitive-invalid-json',JSON.stringify({...approval,padding:'x'.repeat(8192)}),Buffer.from([0xff,0x00])]){
    writeFileSync(approvalFile,payload);deny('SIGNING_GATE_APPROVAL_INVALID');
  }
  writeFileSync(approvalFile,JSON.stringify(approval));
  linkSync(approvalFile,join(dir,'approval-alias'));deny('SIGNING_GATE_APPROVAL_INVALID');
  rmSync(join(dir,'approval-alias'));
  writeFileSync(keyFile,' '.repeat(4096)+publicPem);deny('SIGNING_GATE_KEY_INVALID');
  writeFileSync(keyFile,publicPem);
  linkSync(keyFile,join(dir,'key-alias'));deny('SIGNING_GATE_KEY_INVALID');
  rmSync(join(dir,'key-alias'));
  const accepted=run();assert.equal(accepted.status,0,accepted.stderr);assert.match(accepted.stdout.trim(),/^[0-9a-f]{64}$/);
  assert.match(run().stderr,/SIGNING_APPROVAL_REPLAYED/);
});

test('signing gate returns the authenticated validity window with the single-use digest on request',t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-approval-window-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approval=issueOwnerApproval({...ownerBase,now:Date.now()},ownerKeys.privateKey);
  const keyFile=join(dir,'key.pem'),approvalFile=join(dir,'approval.json'),ledger=join(dir,'ledger');
  writeFileSync(keyFile,ownerKeys.publicKey.export({format:'pem',type:'spki'}));
  writeFileSync(approvalFile,JSON.stringify(approval));
  const args=['--approval',approvalFile,'--key-file',keyFile,'--ledger-dir',ledger,
    '--artifact-sha256',base.artifactSha256,'--thumbprint',base.signerThumbprint,'--source-sha',base.sourceSha,
    '--owner-public-key-sha256',ownerPin,'--operation',ownerBase.operation,'--signed-engine-sha256',ownerBase.signedEngineSha256,
    '--receipt-format','validity-v1'];
  const run=(argv=args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/ci/windows-signing-gate.mjs',import.meta.url)),...argv],{encoding:'utf8'});
  const invalid=run(args.map(v=>v==='validity-v1'?'unknown':v));
  assert.equal(invalid.status,1);assert.equal(existsSync(ledger),false);
  const ok=run();assert.equal(ok.status,0,ok.stderr);
  const [digest,issued,expires,...extra]=ok.stdout.trim().split('|');
  assert.match(digest,/^[0-9a-f]{64}$/);assert.equal(extra.length,0);
  assert.equal(Number(issued),Date.parse(approval.issued_at));assert.equal(Number(expires),Date.parse(approval.expires_at));
  assert.match(run().stderr,/SIGNING_APPROVAL_REPLAYED/);
});

test('publisher rotation is scoped to the exact previous signer and host and cannot be replayed as a normal operation', t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-publisher-rotation-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const rotation={previousSignerThumbprint:'D'.repeat(40),previousHostSha256:'e'.repeat(64),
    signerThumbprint:base.signerThumbprint,artifactSha256:base.artifactSha256,sourceSha:base.sourceSha};
  const hash=publisherRotationFingerprint(rotation);
  assert.throws(()=>publisherRotationFingerprint({...rotation,previousSignerThumbprint:rotation.signerThumbprint}),/ROTATION_SCOPE_INVALID/);
  assert.throws(()=>publisherRotationFingerprint({...rotation,previousHostSha256:'bad'}),/ROTATION_SCOPE_INVALID/);
  for(const field of Object.keys(rotation)){
    const value=rotation[field],replacement=(field.includes('Thumbprint')?'F':'f').repeat(value.length);
    assert.notEqual(publisherRotationFingerprint({...rotation,[field]:replacement}),hash);
  }
  assert.throws(()=>issueOwnerApproval({...base,operation:'ROTATE_ENGINE_ONLY'},ownerKeys.privateKey),/OWNER_OPERATION_INVALID/);
  const approval=issueOwnerApproval({...base,now:Date.now(),operation:'ROTATE_ENGINE_ONLY',reviewApprovalSha256:hash},ownerKeys.privateKey);
  const approvalFile=join(dir,'approval.json'),keyFile=join(dir,'public.pem'),ledger=join(dir,'ledger');
  writeFileSync(approvalFile,JSON.stringify(approval));writeFileSync(keyFile,ownerKeys.publicKey.export({format:'pem',type:'spki'}));
  const common=['--approval',approvalFile,'--key-file',keyFile,'--ledger-dir',ledger,
    '--artifact-sha256',base.artifactSha256,'--thumbprint',base.signerThumbprint,'--source-sha',base.sourceSha,'--owner-public-key-sha256',ownerPin];
  const rotationArgs=['--operation','ROTATE_ENGINE_ONLY','--previous-signer-thumbprint',rotation.previousSignerThumbprint,
    '--previous-host-sha256',rotation.previousHostSha256];
  const run=args=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/ci/windows-signing-gate.mjs',import.meta.url)),...common,...args],{encoding:'utf8'});
  for(const args of [
    rotationArgs.slice(0,4),rotationArgs.map(v=>v===rotation.previousSignerThumbprint?'F'.repeat(40):v),
    rotationArgs.map(v=>v===rotation.previousHostSha256?'0'.repeat(64):v),
    [...rotationArgs,'--review-approval-sha256',hash],['--operation','ENGINE_ONLY',...rotationArgs.slice(2)],
    ['--operation','ENGINE_ONLY'],['--operation','VIA_INITIAL_ENGINE','--review-approval-sha256',hash],
  ]){const denied=run(args);assert.equal(denied.status,1,denied.stdout);assert.equal(existsSync(ledger),false);}
  const ok=run(rotationArgs);assert.equal(ok.status,0,ok.stderr);assert.match(ok.stdout.trim(),/^[0-9a-f]{64}$/);
  assert.match(run(rotationArgs).stderr,/SIGNING_APPROVAL_REPLAYED/);
});

// Inert test fixtures: only repository metadata, no executable. Every window
// ended in 2000, every owner key is ephemeral, and the CLI can only reject them.
const viaTime=Date.UTC(2000,0,1);
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const viaManifest=readFileSync(new URL('../tools/via-one/evidence/via-host-6.0.13-stage.json',import.meta.url));
const stage=JSON.parse(viaManifest);
function viaFixture(){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const pin=publicKeyFingerprint(publicKey);
  const review={
    schema:'via.one.host-only-review.v1',operation:'VIA_HOST_ONLY',via_version:'6.0.13',
    stage_manifest_sha256:sha256(viaManifest),source_sha:stage.source_sha,host_sha256:stage.files[0].sha256,
    signed_engine_sha256:stage.signed_engine_sha256,signer_thumbprint:stage.signer_thumbprint,
    owner_public_key_sha256:pin,nonce:'0'.repeat(32),review_reference:'TEST-ONLY-EXPIRED',
    independent_security_approved:true,source_provenance_approved:true,no_replay_approved:true,
    release_approved:false,activation_approved:false,issued_at:new Date(viaTime).toISOString(),
    expires_at:new Date(viaTime+60000).toISOString(),
  };
  const bind=text=>({viaHostReview:text,reviewApprovalSha256:sha256(text)});
  const scope={operation:review.operation,artifactSha256:review.stage_manifest_sha256,
    sourceSha:review.source_sha,signedEngineSha256:review.signed_engine_sha256,
    signerThumbprint:review.signer_thumbprint,...bind(JSON.stringify(review))};
  const issue=(overrides={})=>issueOwnerApproval({...scope,nonce:review.nonce,now:viaTime,ttlMs:30000,...overrides},privateKey);
  const expected={...scope,ownerPublicKey:publicKey,ownerPublicKeySha256:pin,now:viaTime+1};
  return {review,bind,issue,expected};
}

test('VIA host scope covers one exact review manifest with all 33 resources',()=>{
  assert.equal(sha256(viaManifest),VIA_HOST_STAGE_SHA256);
  assert.equal(stage.operation,'VIA_HOST_ONLY');
  assert.equal(stage.files.length,1);
  assert.equal(stage.files[0].name,'VIA-6.0.13-signed-engine-unsigned-host.exe');
  assert.equal(stage.resources.length,33);
  assert.equal(new Set(stage.resources.map(r=>r.resource)).size,33);
  assert.equal(stage.resources.find(r=>r.resource==='via.MEL-Computer-Companion.ps1').sha256,stage.signed_engine_sha256);
  const {issue,expected}=viaFixture();
  for(const field of ['artifactSha256','signedEngineSha256','sourceSha','signerThumbprint']){
    const omitted=field==='signedEngineSha256'?/VIA_SCOPE_INVALID/:/OWNER_SHAPE_INVALID/;
    assert.throws(()=>issue({[field]:undefined}),omitted);
    assert.throws(()=>issue({[field]:'0'.repeat(expected[field].length)}),/VIA_SCOPE_INVALID/);
  }
  assert.throws(()=>issue({reviewApprovalSha256:undefined}),/OWNER_OPERATION_INVALID/);
  assert.throws(()=>issue({viaHostReview:undefined}),/VIA_REVIEW_HASH/);
  assert.throws(()=>issue({nonce:'f'.repeat(32)}),/VIA_REVIEW_INVALID/);
  assert.throws(()=>issue({ttlMs:MAX_APPROVAL_TTL_MS+1}),/TTL_INVALID/);
});

test('VIA independent review must match its exact bytes, scope, decision and time even after recomputing the hash',()=>{
  const {review,bind,issue,expected}=viaFixture();
  const text=expected.viaHostReview;
  assert.throws(()=>issue({viaHostReview:text+' '}),/VIA_REVIEW_HASH/);
  for(const raw of [text+' ','{',text.replace('{','{"operation":"ENGINE_ONLY",')])
    assert.throws(()=>issue(bind(raw)),/VIA_REVIEW_INVALID/);
  for(const field of Object.keys(review)){
    const value=review[field];
    const changed=typeof value==='boolean'?!value:field==='review_reference'?'invalid reference':'x';
    for(const mutation of [undefined,changed]){
      const raw=JSON.stringify({...review,[field]:mutation});
      assert.throws(()=>issue(bind(raw)),/VIA_REVIEW_(INVALID|TIME)/,field);
    }
  }
  assert.throws(()=>issue(bind(JSON.stringify({...review,extra:true}))),/VIA_REVIEW_INVALID/);
  assert.throws(()=>issue({now:viaTime-1}),/VIA_REVIEW_TIME/);
  assert.throws(()=>issue({ttlMs:60001}),/VIA_REVIEW_TIME/);
});

test('VIA owner token cannot authorize a different operation, key, review or time window',()=>{
  const {issue,expected}=viaFixture(),approval=issue(),consumed=new Set();
  const consume=overrides=>consumeApproval(approval,{...expected,consumed,...overrides});
  for(const operation of ['ENGINE_ONLY','PRESERVE_SIGNED_ENGINE','VIA_INITIAL_ENGINE','ROTATE_ENGINE_ONLY']){
    assert.throws(()=>issue({operation}),/OWNER_OPERATION_INVALID/);
    assert.throws(()=>consume({operation}),/OWNER_OPERATION_MISMATCH/);
  }
  assert.throws(()=>consume({ownerPublicKeySha256:'0'.repeat(64)}),/OWNER_PIN_MISMATCH/);
  assert.throws(()=>consume({viaHostReview:undefined}),/VIA_REVIEW_HASH/);
  assert.throws(()=>consume({reviewApprovalSha256:'0'.repeat(64)}),/OWNER_OPERATION_MISMATCH/);
  assert.throws(()=>consume({viaHostReview:expected.viaHostReview+' '}),/VIA_REVIEW_HASH/);
  assert.throws(()=>consume({now:viaTime-1}),/APPROVAL_EXPIRED/);
  assert.throws(()=>consume({now:viaTime+30000}),/APPROVAL_EXPIRED/);
  assert.equal(consumed.size,0);
  consume({now:viaTime+29999});
  assert.throws(()=>consume({}),/APPROVAL_REPLAYED/);
});

test('VIA ledger respects revocation and prevents a second owner token from reusing one review',t=>{
  const dir=mkdtempSync(join(tmpdir(),'via-ledger-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {issue,expected}=viaFixture(),approval=issue();
  const ledgerDir=join(dir,'used'),revoked=join(dir,'revoked');
  const consume=(token,options={})=>consumeApprovalPersistent(token,{...expected,ledgerDir,...options});
  assert.throws(()=>consume(approval,{viaHostReview:undefined}),/VIA_REVIEW_HASH/);
  assert.equal(existsSync(ledgerDir),false);
  revokeApproval(approval.nonce,{ledgerDir:revoked,now:viaTime});
  assert.throws(()=>consume(approval,{ledgerDir:revoked}),/APPROVAL_REVOKED/);
  assert.deepEqual(verifyLedger(revoked),{consumed:0,revoked:1,corrupt:[],interrupted:[]});
  consume(approval);
  assert.throws(()=>consume(issue({ttlMs:15000})),/APPROVAL_REPLAYED/);
  assert.deepEqual(verifyLedger(ledgerDir),{consumed:1,revoked:0,corrupt:[],interrupted:[]});
});

test('VIA CLI refuses missing, mixed, aliased or altered review inputs before reserving a decision',t=>{
  const dir=mkdtempSync(join(tmpdir(),'via-gate-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {issue,expected:e}=viaFixture();
  const ledger=join(dir,'ledger'),review=join(dir,'review.json'),key=join(dir,'test.pem'),token=join(dir,'expired.json');
  writeFileSync(key,e.ownerPublicKey.export({format:'pem',type:'spki'}));
  writeFileSync(token,JSON.stringify(issue()));
  const gate=fileURLToPath(new URL('../scripts/ci/windows-signing-gate.mjs',import.meta.url));
  const args={'--approval':token,'--key-file':key,'--ledger-dir':ledger,'--artifact-sha256':e.artifactSha256,
    '--source-sha':e.sourceSha,'--thumbprint':e.signerThumbprint,'--owner-public-key-sha256':e.ownerPublicKeySha256,
    '--operation':e.operation,'--signed-engine-sha256':e.signedEngineSha256,
    '--review-approval-sha256':e.reviewApprovalSha256,'--via-host-review':review};
  const deny=(overrides,reason)=>{
    const argv=Object.entries({...args,...overrides}).filter(([,v])=>v!==undefined).flat();
    const result=spawnSync(process.execPath,[gate,...argv],{encoding:'utf8',timeout:10000});
    assert.equal(result.status,1);
    assert.equal(result.stdout.length,0);
    assert.equal(result.stderr.trim(),reason);
    assert.equal(existsSync(ledger),false);
  };
  deny({'--via-host-review':undefined},'SIGNING_GATE_ARGS_INVALID');
  deny({'--operation':'VIA_INITIAL_ENGINE'},'SIGNING_GATE_ARGS_INVALID');
  deny({},'SIGNING_GATE_VIA_REVIEW_INVALID');
  writeFileSync(review,'x'.repeat(4097));
  deny({},'SIGNING_GATE_VIA_REVIEW_INVALID');
  writeFileSync(review,e.viaHostReview+' ');
  deny({},'SIGNING_APPROVAL_VIA_REVIEW_HASH');
  writeFileSync(review,e.viaHostReview);
  const alias=join(dir,'alias');
  linkSync(review,alias);
  deny({},'SIGNING_GATE_VIA_REVIEW_INVALID');
  rmSync(alias);
  deny({'--signed-engine-sha256':undefined},'SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH');
  deny({'--review-approval-sha256':undefined},'SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH');
  deny({},'SIGNING_APPROVAL_EXPIRED');
});
