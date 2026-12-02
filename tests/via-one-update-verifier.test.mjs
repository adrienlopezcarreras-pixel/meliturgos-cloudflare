import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash,webcrypto} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonicalUpdateBytes,createUpdateVerifier} from '../src/via-one/update-verifier.js';
import {createStagedArtifactInspector} from '../src/via-one/node-update-artifact.js';

const time=1700000000000;
const bytes=Buffer.from('VIA ONE test artifact');
function fixture(){
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
 let clock=time;
 const verifier=createUpdateVerifier({trustedKeys:[{id:'release-key',channel:'stable',public_key:raw}],subtle:webcrypto.subtle,now:()=>clock});
 const manifest={schema:'via.one.update.v1',product:'via-one',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1',version:'1.2.0',sequence:10,issued_at:time-1000,expires_at:time+1000,key_id:'release-key',artifact:{id:'via-package',sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length,commit:'a'.repeat(40)}};
 const policy={module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1',highest_sequence:9,minimum_version:'1.1.0'};
 const envelope=(m=manifest)=>({manifest:m,signature:sign(null,canonicalUpdateBytes(m),privateKey).toString('hex')});
 return {verifier,manifest,policy,envelope,advance:t=>clock=t};
}
test('real Ed25519 signature and real streamed file hash verify without granting installation',async()=>{
 const f=fixture(),dir=await mkdtemp(join(tmpdir(),'via-update-'));
 try{
  const path=join(dir,'artifact');await writeFile(path,bytes);
  const ticket=await f.verifier.verifyEnvelope(f.envelope(),f.policy);
  assert.equal(ticket.state,'manifest_verified');
  assert.equal(ticket.install_authorized,false);
  const result=await f.verifier.verifyArtifact(ticket,createStagedArtifactInspector(path));
  assert.equal(result.state,'artifact_verified');assert.equal(result.launchable,false);
  assert.equal(result.install_authorized,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('tampered manifest and wrong signer fail cryptographic verification',async()=>{
 const f=fixture(),env=f.envelope();
 await assert.rejects(f.verifier.verifyEnvelope({...env,manifest:{...env.manifest,version:'1.3.0'}},f.policy),{code:'VIA_UPDATE_SIGNATURE_INVALID'});
 const attacker=generateKeyPairSync('ed25519');
 await assert.rejects(f.verifier.verifyEnvelope({...env,signature:sign(null,canonicalUpdateBytes(env.manifest),attacker.privateKey).toString('hex')},f.policy),{code:'VIA_UPDATE_SIGNATURE_INVALID'});
});
test('channel, platform, module and trust separation',async()=>{
 const f=fixture();
 for(const policy of [{...f.policy,channel:'lab'},{...f.policy,platform:'linux-x64'},{...f.policy,module_id:'editor'}])
  await assert.rejects(f.verifier.verifyEnvelope(f.envelope(),policy),{code:'VIA_UPDATE_TARGET_MISMATCH'});
 await assert.rejects(f.verifier.verifyEnvelope(f.envelope({...f.manifest,key_id:'unknown-key'}),f.policy),{code:'VIA_UPDATE_KEY_UNTRUSTED'});
 await assert.rejects(f.verifier.verifyEnvelope(f.envelope({...f.manifest,channel:'lab'}),{...f.policy,channel:'lab'}),{code:'VIA_UPDATE_KEY_UNTRUSTED'});
});
test('sequence replay and downgrade rejected even with valid signatures',async()=>{
 const f=fixture();
 await assert.rejects(f.verifier.verifyEnvelope(f.envelope(),{...f.policy,highest_sequence:10}),{code:'VIA_UPDATE_ROLLBACK_REJECTED'});
 await assert.rejects(f.verifier.verifyEnvelope(f.envelope({...f.manifest,version:'1.0.0',sequence:11}),f.policy),{code:'VIA_UPDATE_ROLLBACK_REJECTED'});
});
test('expiry, future issuance and forged verification tickets fail closed',async()=>{
 const f=fixture(),ticket=await f.verifier.verifyEnvelope(f.envelope(),f.policy);
 await assert.rejects(f.verifier.verifyArtifact({...ticket},{inspect:async()=>f.manifest.artifact}),{code:'VIA_UPDATE_TICKET_INVALID'});
 f.advance(time+1000);
 await assert.rejects(f.verifier.verifyArtifact(ticket,{inspect:async()=>f.manifest.artifact}),{code:'VIA_UPDATE_EXPIRED_OR_FUTURE'});
 await assert.rejects(f.verifier.verifyEnvelope(f.envelope(),f.policy),{code:'VIA_UPDATE_EXPIRED_OR_FUTURE'});
 f.advance(time-2000);
 await assert.rejects(f.verifier.verifyEnvelope(f.envelope(),f.policy),{code:'VIA_UPDATE_EXPIRED_OR_FUTURE'});
});
test('corrupt artifact and manifest schema injection rejected',async()=>{
 const f=fixture(),ticket=await f.verifier.verifyEnvelope(f.envelope(),f.policy);
 await assert.rejects(f.verifier.verifyArtifact(ticket,{inspect:async()=>({size:bytes.length,sha256:'b'.repeat(64)})}),{code:'VIA_UPDATE_ARTIFACT_MISMATCH'});
 assert.throws(()=>canonicalUpdateBytes({...f.manifest,public_key:'attacker'}),{code:'VIA_UPDATE_MANIFEST_INVALID'});
 assert.throws(()=>canonicalUpdateBytes({...f.manifest,artifact:{...f.manifest.artifact,id:'../escape'}}),{code:'VIA_UPDATE_ARTIFACT_INVALID'});
});
