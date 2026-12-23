import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {redactMax2TechnicalReceipt,ingestMax2AuthorizedTechnicalReceipt,feedMax2VerifiedLessons,
 evaluateMax2ConsultationPolicy,enqueueMax2Consultation,resumeMax2ConsultationQueue,
 verifyMax2ExternalAdvice} from '../../src/evolution/max2-consultation.js';

test('C34-C36 ingest authorized receipts, redact secrets and feed verified lessons',()=>{
  const redacted=redactMax2TechnicalReceipt('Authorization: Bearer abc.def ghp_123456789012345678901234 github_pat_123456789012345678901234');
  assert.match(redacted,/REDACTED/);
  assert.doesNotMatch(redacted,/abc\.def|ghp_|github_pat_/);
  const receipt=ingestMax2AuthorizedTechnicalReceipt({authorized:true,missionSha:'mission-1',
    candidateSha:'a'.repeat(40),text:'error ghp_123456789012345678901234',source:'ci-log'});
  assert.equal(receipt.kind,'MAX2_TECHNICAL_RECEIPT_INGESTED');
  assert.doesNotMatch(receipt.redacted,/ghp_/);
  assert.equal(ingestMax2AuthorizedTechnicalReceipt({authorized:true,missionSha:'mission-1',
    candidateSha:'not-a-sha',text:'error'}).kind,'WAIT');
  assert.equal(feedMax2VerifiedLessons([{code:'MAX2_TIMEOUT',verified:true,fingerprint:'fp'}],
    [{fingerprint:'fp',strategy:'BOUNDED_RETRY'}]).lessons[0].strategy,'BOUNDED_RETRY');
});

test('C37-C44 enforce policy, deduplicate, resume and verify external advice',()=>{
  assert.equal(evaluateMax2ConsultationPolicy({ownerEnabled:false,localOnly:false,scopeAuthorized:true}).code,'MAX2_EXTERNAL_CONSULTATION_NOT_AUTHORIZED');
  assert.equal(evaluateMax2ConsultationPolicy({ownerEnabled:true,localOnly:true,scopeAuthorized:true}).code,'MAX2_EXTERNAL_CONSULTATION_LOCAL_ONLY_UNAVAILABLE');
  const item={jobId:'job',candidateSha:'a'.repeat(40),question:'Why did CI fail?',ownerEnabled:true};
  const first=enqueueMax2Consultation(item);
  assert.equal(first.kind,'MAX2_CONSULTATION_ENQUEUED');
  assert.equal(enqueueMax2Consultation({...item,queue:[first.item]}).kind,'MAX2_CONSULTATION_DEDUPLICATED');
  assert.equal(resumeMax2ConsultationQueue({queue:[first.item],inFlight:null}).kind,'MAX2_CONSULTATION_PENDING');
  assert.equal(resumeMax2ConsultationQueue({queue:[{...first.item,status:'SENT'}],
    inFlight:{fingerprint:first.item.fingerprint}}).kind,'MAX2_CONSULTATION_RECONCILED');
  assert.equal(verifyMax2ExternalAdvice({advice:'Use bounded retry',missionSha:'mission',candidateSha:'a'.repeat(40),
    independentlyVerified:false}).code,'MAX2_EXTERNAL_ADVICE_UNVERIFIED');
  assert.equal(verifyMax2ExternalAdvice({advice:'Use bounded retry',missionSha:'mission',candidateSha:'a'.repeat(40),
    independentlyVerified:true}).kind,'MAX2_EXTERNAL_ADVICE_VERIFIED');
  assert.equal(verifyMax2ExternalAdvice({advice:'Use bounded retry',missionSha:'mission',candidateSha:'invalid',
    independentlyVerified:true}).code,'MAX2_EXTERNAL_ADVICE_INVALID');
});

test('unqualified Companion consultation fails closed without browser interaction',async()=>{
 for(const path of ['assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1']){
  const source=await readFile(new URL('../../'+path,import.meta.url),'utf8');
  const body=source.split('function Perform-SovereigntyConsultation(')[1].split('function Perform-SovereigntyAi(')[0];
  assert.match(body,/throw 'MAX2_CONSULTATION_UNQUALIFIED'/);
  assert.doesNotMatch(body,/SendKeys|Type-BrowserText|AutomationElement|answer_captured\s*=\s*\$true|submission_verified\s*=\s*\$true/);
 }
 const config=await readFile(new URL('../../wrangler.jsonc',import.meta.url),'utf8');
 assert.match(config,/"MEL_MAX2_EXTERNAL_CONSULTATION_ENABLED"\s*:\s*"false"/);
});

test('runtime cannot queue a consultation using fabricated mission authorization',async()=>{
 const runtime=await readFile(new URL('../../src/evolution/autonomy-runtime-core.js',import.meta.url),'utf8');
 assert.doesNotMatch(runtime,/\bqueueMax2ExternalConsultation\b/);
});
