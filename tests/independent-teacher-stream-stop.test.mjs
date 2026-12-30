import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {requestIndependentTeacherReview} from '../src/teachers/independent-teacher-exchange.js';
import {createIndependentTeacherPrivateEndpoint} from '../src/teachers/independent-teacher-private-endpoint.js';

const sha='a'.repeat(40);
const {publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const jwk=publicKey.export({format:'jwk'});
const keySha=createHash('sha256').update(JSON.stringify(['EC','P-256',jwk.x,jwk.y])).digest('hex');
const trust={MEL_INDEPENDENT_TEACHER_PUBLIC_JWK:JSON.stringify(jwk),MEL_INDEPENDENT_TEACHER_KEY_SHA256:keySha};
const reviewRequest={type:'MEL_TEACHER_REVIEW_REQUEST',version:2,request_id:'stream-test',target_sha:sha,
  inspection:{status:'COMPLETE',candidate_sha:sha,candidate_remote_verified:true,candidate_head_after:sha,evidence:[{path:'src/example.js'}]}};

function stalled({stallCancel=false}={}) {
  let entered,producer,cancels=0;const reading=new Promise(resolve=>entered=resolve);
  const stream=new ReadableStream({
    start(controller){producer=controller;},
    pull(){entered();return new Promise(()=>{});},
    cancel(){cancels++;if(stallCancel)return new Promise(()=>{});}
  },{highWaterMark:0});
  return {stream,reading,get cancels(){return cancels;},finish(){try{producer.close();}catch{}}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function client(f) {
  return {...trust,MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED:'true',
    MEL_INDEPENDENT_TEACHER_SERVICE:{async fetch(){return new Response(f.stream,{status:200});}}};
}
function endpoint() {
  const calls={auth:0,review:0,sign:0,db:0};
  const env={...trust,MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED:'true',MEL_GITHUB_REPOSITORY:'fixture/teacher',
    MEL_GITHUB_BRANCH:'candidate/test',MEL_INDEPENDENT_TEACHER_REVIEW_DB:{prepare(){calls.db++;throw Error('unexpected DB access');}}};
  const ep=createIndependentTeacherPrivateEndpoint({env,
    authorize:async()=>{calls.auth++;return true;},review:async()=>{calls.review++;},sign:async()=>{calls.sign++;}});
  return {ep,calls};
}
for(const stallCancel of [false,true])test('Teacher response STOP releases blocked reader; underlying cancel stalls='+stallCancel,{timeout:3000},async()=>{
  const f=stalled({stallCancel}),ctl=new AbortController();
  try{
    const pending=requestIndependentTeacherReview({env:client(f),request:reviewRequest,signal:ctl.signal});
    await f.reading; assert.equal(f.stream.locked,true);
    ctl.abort(new Error('STOP'));
    await assert.rejects(pending,/STOP/);await tick();
    assert.equal(f.cancels,1,'underlying response transport must be cancelled');
    assert.equal(f.stream.locked,false,'reader must be released even if cancel never settles');
  }finally{f.finish();}
});
test('Teacher response deadline cancels blocked reader',{timeout:3000},async()=>{
  const f=stalled();
  try{
    const pending=requestIndependentTeacherReview({env:client(f),request:reviewRequest,timeoutMs:100});
    await f.reading;await assert.rejects(pending,{code:'TEACHER_EXCHANGE_DEADLINE'});await tick();
    assert.equal(f.cancels,1);assert.equal(f.stream.locked,false);
  }finally{f.finish();}
});
for(const stallCancel of [false,true])test('Teacher private request STOP releases blocked reader with no claim; underlying cancel stalls='+stallCancel,{timeout:3000},async()=>{
  const f=stalled({stallCancel}),ctl=new AbortController(),{ep,calls}=endpoint();
  try{
    const req=new Request('https://teacher.internal/v1/review',{method:'POST',headers:{'content-type':'application/json'},
      body:f.stream,duplex:'half',signal:ctl.signal});
    const pending=ep.fetch(req);
    await f.reading;assert.equal(req.body.locked,true);ctl.abort(new Error('STOP'));
    const res=await pending;assert.equal(res.status,408);await tick();
    assert.equal(f.cancels,1,'underlying request transport must be cancelled');
    assert.equal(req.body.locked,false,'reader must be released even if cancel never settles');
    assert.deepEqual(calls,{auth:0,review:0,sign:0,db:0});
  }finally{f.finish();}
});
