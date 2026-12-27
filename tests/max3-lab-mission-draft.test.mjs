import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareLabMissionDraft} from '../scripts/max3-lab-mission-draft.mjs';
import {labLaunchApprovalTranscript,verifyLabLaunchApproval} from '../scripts/max3-lab-owner-approval.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function setup(t){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-mission-draft-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
 git('init','-q');git('config','user.name','Draft fixture');git('config','user.email','draft@example.invalid');
 const file='src/diagnostics/domain-audit.js';
 mkdirSync(join(root,'src','diagnostics'),{recursive:true});
 const source=readFileSync(new URL('../'+file,import.meta.url));
 writeFileSync(join(root,file),source);
 git('add',file);git('commit','-qm','Exact fixture source');
 const baseSha=git('rev-parse','HEAD');
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const ownerPin=hash(publicKey.export({type:'spki',format:'der'}));
 const options={sourceRoot:root,baseSha,binding:{lab_id:'a'.repeat(64),pairing_id:'b'.repeat(32),device_id:'max3-lab-review',source_sha:'c'.repeat(40),key_id:'d'.repeat(32)},
   roadmapId:'MEL-AUDIT-03',ownerId:'max3-lab-review',repository:'test/draft',baseRef:'candidate/test',modelDigest:'e'.repeat(64),transportPin:'1'.repeat(64),supervisorPin:'2'.repeat(64),ownerPin};
 return {root,file,source,git,options,privateKey,publicKey};
}
test('real pinned Git source produces unsigned canonical plan accepted only with independent signature; dirty tree is ignored',async t=>{
 const f=setup(t);
 writeFileSync(join(f.root,f.file),'throw Error("dirty file must not be used");');
 const draft=await prepareLabMissionDraft(f.options);
 assert.equal(draft.status,'UNSIGNED_REVIEW_ONLY');
 assert.equal(draft.source.sha256,hash(f.source));
 assert.equal(draft.source.base_sha,f.options.baseSha);
 assert.equal(draft.task.roadmapId,'MEL-AUDIT-03');
 const plan=JSON.parse(draft.plan_json);
 assert.equal(plan.steps.length,1);const p=plan.steps[0].payload;
 assert.equal(p.required_compute_profile,'performance');assert.equal(p.local_only,true);
 assert.match(p.messages[0].content,/const week = events.filter/);
 assert.equal(p.max3_base_sha,f.options.baseSha);assert.equal(p.max3_worker_sha,f.options.binding.source_sha);
 assert.equal(draft.unsigned_approval.plan_sha256,hash(draft.plan_json));
 assert.equal(draft.approval_transcript_sha256,hash(labLaunchApprovalTranscript(draft.unsigned_approval)));
 assert.ok(!Object.hasOwn(draft.unsigned_approval,'signature'));
 const verifier={binding:f.options.binding,configuration:{MEL_PERMISSION_OWNER_ID:f.options.ownerId,MEL_GITHUB_REPOSITORY:f.options.repository,MEL_GITHUB_BRANCH:f.options.baseRef,MAX3_MIMO_MODEL_DIGEST:f.options.modelDigest},
  supervisorPin:f.options.supervisorPin,ownerPublicKeyPem:f.publicKey.export({type:'spki',format:'pem'}),ownerPublicKeySha256:f.options.ownerPin,transportKeySha256:f.options.transportPin};
 assert.throws(()=>verifyLabLaunchApproval({...verifier,approval:draft.unsigned_approval}),/APPROVAL_REFUSED/);
 // Test key only: actual draft tool has no access to the owner's private key.
 const signed={...draft.unsigned_approval,signature:sign(null,labLaunchApprovalTranscript(draft.unsigned_approval),f.privateKey).toString('hex')};
 const proof=verifyLabLaunchApproval({...verifier,approval:signed});
 assert.equal(proof.commandId,draft.command_id);assert.equal(proof.planSha256,hash(draft.plan_json));
 assert.throws(()=>verifyLabLaunchApproval({...verifier,approval:{...signed,plan_sha256:'3'.repeat(64)}}),/APPROVAL_REFUSED/);
 assert.equal(f.git('rev-parse','HEAD'),f.options.baseSha);
});
test('refuses missing contract, changed committed source, invalid pins and extra inputs',async t=>{
 const f=setup(t);
 await assert.rejects(prepareLabMissionDraft({...f.options,roadmapId:'MISSING'}),/ROADMAP_REFUSED/);
 await assert.rejects(prepareLabMissionDraft({...f.options,transportPin:'0'.repeat(64)}),/INPUT_REFUSED/);
 await assert.rejects(prepareLabMissionDraft({...f.options,authorization:true}),/INPUT_REFUSED/);
 writeFileSync(join(f.root,f.file),'export const changed=true;');
 f.git('add',f.file);f.git('commit','-qm','changed source');
 await assert.rejects(prepareLabMissionDraft({...f.options,baseSha:f.git('rev-parse','HEAD')}),/SOURCE_CHANGED/);
});
