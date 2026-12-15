import test from 'node:test';
import assert from 'node:assert/strict';
import {readDiscoveredCandidateCache,writeDiscoveredCandidateCache,__autonomousTest,boundedProbeBatch} from '../src/continuity/autonomous-repositories.js';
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

test('full discovery fallback retains authenticated cached descriptions without shadowing fresh rows',async()=>{
 const f=fixture(),now=Date.now();
 await writeDiscoveredCandidateCache(f.env,master,vault,[candidate,{...candidate,id:'second'}],now);
 const fresh={id:candidate.id,urlTemplate:'https://fresh.example.test/{objectId}'};
 const accepted=[fresh];
 __autonomousTest.appendCachedDiscoveryCandidates(accepted,await readDiscoveredCandidateCache(f.env,master,vault,now));
 assert.deepEqual(accepted.map(c=>c.id),[candidate.id,'second']);
 assert.equal(accepted[0],fresh);
 assert.equal(accepted[1].representativeVerifiedAt,null);
 assert.equal(accepted[1].representativeBytes,0);
 const expired=[];
 __autonomousTest.appendCachedDiscoveryCandidates(expired,await readDiscoveredCandidateCache(f.env,master,vault,now+86400001));
 assert.deepEqual(expired,[]);
});
test('unrestricted generations rotate a larger probe pool without raising its budget',()=>{
 const pool=Array.from({length:20},(_,i)=>i);
 const batch=__autonomousTest.discoveryProbeBatch;
 assert.deepEqual(batch(pool,14,0,1,true),pool.slice(0,14));
 const second=batch(pool,14,0,2,true);
 assert.equal(second.length,14);
 assert.equal(new Set(second).size,14);
 assert.deepEqual([...new Set([...batch(pool,14,0,1,true),...second])].sort((a,b)=>a-b),pool);
 assert.deepEqual(batch(pool,4,3,7,false),pool.slice(3,7));
 assert.deepEqual(batch(pool.slice(0,3),14,0,5,true),pool.slice(0,3));
});

test('bounded cursors cover every eligible provider even after catalogue growth or exclusion',()=>{
 const full=Array.from({length:21},(_,i)=>i);
 const pool=full.filter(i=>i>=5);
 const covered=Array.from({length:pool.length},(_,i)=>boundedProbeBatch(pool,1,500000+i)[0]);
 assert.deepEqual([...new Set(covered)].sort((a,b)=>a-b),pool);
 assert.deepEqual(boundedProbeBatch(pool,3,15),[20,5,6]);
 assert.deepEqual(boundedProbeBatch(pool,99,15).length,pool.length);
 assert.deepEqual(boundedProbeBatch([],1,500000),[]);
 assert.deepEqual(boundedProbeBatch(pool,1,-1),[5]);
 assert.deepEqual(boundedProbeBatch(pool,1,Infinity),[5]);
});

test('partial refresh keeps other authenticated descriptions without renewing their expiry',async()=>{
 const f=fixture(),now=Date.now(),ttl=86400000;
 await writeDiscoveredCandidateCache(f.env,master,vault,[candidate,{...candidate,id:'older-only'}],now);
 await writeDiscoveredCandidateCache(f.env,master,vault,[{...candidate,id:'fresh-only'},candidate,candidate],now+1000);
 const refreshed=await readDiscoveredCandidateCache(f.env,master,vault,now+1000);
 assert.deepEqual(refreshed.map(c=>c.id),['fresh-only',candidate.id,'older-only']);
 assert.ok(refreshed.every(c=>c.representativeVerifiedAt===null&&c.representativeBytes===0));
 const expired=await readDiscoveredCandidateCache(f.env,master,vault,now+ttl+1);
 assert.deepEqual(expired.map(c=>c.id),['fresh-only',candidate.id]);
 assert.deepEqual(await readDiscoveredCandidateCache(f.env,master,vault,now+ttl+1001),[]);
});
test('unusable refresh does not erase the existing cache or extend its original TTL',async()=>{
 const f=fixture(),now=Date.now();
 await writeDiscoveredCandidateCache(f.env,master,vault,[candidate],now);
 await writeDiscoveredCandidateCache(f.env,master,vault,[{...candidate,writeProbeAllowed:false}],now+1000);
 assert.deepEqual((await readDiscoveredCandidateCache(f.env,master,vault,now+1000)).map(c=>c.id),[candidate.id]);
 assert.deepEqual(await readDiscoveredCandidateCache(f.env,master,vault,now+86400001),[]);
});

test('bounded rotation preserves order, budget and coverage for every pool size 1–64',()=>{
 for(let n=1;n<=64;n++){
  const pool=Object.freeze(Array.from({length:n},(_,i)=>i));
  for(const limit of [0,1,2,7,64,100]){
   for(const cursor of [0,1,n-1,n,n+1,500000,Number.MAX_SAFE_INTEGER]){
    const result=boundedProbeBatch(pool,limit,cursor);
    assert.equal(result.length,Math.min(n,limit));
    assert.equal(new Set(result).size,result.length);
    assert.deepEqual(result,Array.from({length:Math.min(n,limit)},(_,i)=>pool[(cursor%n+i)%n]));
   }
  }
  const visited=new Set(Array.from({length:n},(_,i)=>boundedProbeBatch(pool,1,500000+i)[0]));
  assert.equal(visited.size,n);
 }
});
