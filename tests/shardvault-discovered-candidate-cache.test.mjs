import test from 'node:test';
import assert from 'node:assert/strict';
import {readDiscoveredCandidateCache,writeDiscoveredCandidateCache} from '../src/continuity/autonomous-repositories.js';
const master=new Uint8Array(32).fill(7),vault='cache-test';
const candidate={id:'external-test',source:'https://feed.example.test/feed',urlTemplate:'https://storage.example.test/{objectId}',policyUrl:'https://storage.example.test/policy',method:'PUT',maxBytes:65536,expectedRetentionDays:120,policyReviewedAt:new Date().toISOString(),authMode:'none',anonymousWriteDeclared:true,publicReadDeclared:true,automationAllowedDeclared:true,freeDeclared:true,writeProbeAllowed:true,representativeVerifiedAt:new Date().toISOString(),representativeBytes:65536};
function fixture(){let stored;return {env:{MEDIA_BUCKET:{async put(_k,v){stored=v;},async get(){return stored?{size:stored.length,text:async()=>stored}:null;}}},mutate(fn){stored=JSON.stringify(fn(JSON.parse(stored)));}};}
test('bounded discovery cache retains candidates but never representative validation',async()=>{
 const f=fixture(),now=Date.now();
 await writeDiscoveredCandidateCache(f.env,master,vault,[candidate],now);
 const rows=await readDiscoveredCandidateCache(f.env,master,vault,now);
 assert.equal(rows.length,1);assert.equal(rows[0].id,candidate.id);
 assert.equal(rows[0].representativeVerifiedAt,null);assert.equal(rows[0].representativeBytes,0);
 assert.equal(rows[0].evidenceMode,'mel_policy');
 assert.deepEqual(await readDiscoveredCandidateCache(f.env,master,'other',now),[]);
 assert.deepEqual(await readDiscoveredCandidateCache(f.env,master,vault,now+86400001),[]);
 f.mutate(v=>{v.payload.candidates[0].urlTemplate='https://other.example.test/{objectId}';return v;});
 assert.deepEqual(await readDiscoveredCandidateCache(f.env,master,vault,now),[]);
});
test('cache excludes configured, non-consenting and authenticated targets',async()=>{
 const f=fixture();
 await writeDiscoveredCandidateCache(f.env,master,vault,[{...candidate,source:'configured'},{...candidate,writeProbeAllowed:false},{...candidate,authMode:'token'}]);
 assert.deepEqual(await readDiscoveredCandidateCache(f.env,master,vault),[]);
});
