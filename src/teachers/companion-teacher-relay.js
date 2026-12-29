import { receiptBytes, receiptSha256, sameReceiptKeys, independentKeyIdentity, verifyIndependentSignature } from '../security/independent-signed-receipt.js';
import { companionTeacherSigningTuple } from './companion-teacher-review.js';
import { inspectIndependentTeacherCandidate, captureIndependentInspectionTrust } from './independent-review-inspection.js';
import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { TEACHER_SCOPE } from '../companion-auth/teacher-review-oauth.js';
const PRIVATE='https://companion-teacher.internal/v1/review', DOMAIN='mel.teacher.companion-review/v1';
const ID=/^[A-Za-z0-9_-]{1,80}$/, SHA=/^[a-f0-9]{40}$/, HEX=/^[a-f0-9]{64}$/;
const enc=new TextEncoder(), AGE=30*60_000, MAX=48*1024;
const fail=(status=409)=>{throw Object.assign(new Error('TEACHER_RELAY_REFUSED'),{status});};
const json=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const keys=['schema','provider','request_id','target_sha','request_sha256','manifest_sha256','manifest'];
const tools=[
  {name:'teacher_review_claim',description:'Claim one exact-SHA technical review only.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'teacher_review_read',description:'Read one permitted pinned source file for the claimed review.',inputSchema:{type:'object',properties:{request_id:{type:'string'},path:{type:'string'}},required:['request_id','path'],additionalProperties:false}},
  {name:'teacher_review_answer',description:'Submit a technical review of the pinned files; grants no release permission.',inputSchema:{type:'object',properties:{request_id:{type:'string'},verdict:{enum:['APPROVE_PLAN','NEEDS_CHANGES','REJECT']},feedback:{type:'string'},evidence:{type:'string'}},required:['request_id','verdict','feedback','evidence'],additionalProperties:false}}
];
const digest=value=>receiptSha256(enc.encode(JSON.stringify(value)));
const pending=r=>json({schema:DOMAIN,provider:'chatgpt-companion',request_id:r.request_id,target_sha:r.target_sha,
  request_sha256:r.request_sha256,manifest_sha256:r.manifest_sha256,status:'PENDING'},202);
const safeHttps=(s,path)=>{try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&(!path||u.pathname===path);}catch{return false;}};
async function body(request,signal){
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json'||!request.body?.getReader)fail(400);
  const reader=request.body.getReader(), data=new Uint8Array(MAX);let n=0;
  const cancel=()=>{void reader.cancel(signal.reason).catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try{for(;;){signal.throwIfAborted();const {done,value}=await reader.read();signal.throwIfAborted();
    if(done)break;if(!(value instanceof Uint8Array)||!value.byteLength||value.byteLength>MAX-n)fail(413);
    data.set(value,n);n+=value.byteLength;}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,n)));
  }finally{signal.removeEventListener('abort',cancel);cancel();reader.releaseLock();}
}
const fields=['MEL_COMPANION_TEACHER_RELAY_ENABLED','MEL_COMPANION_TEACHER_RELAY_DB','AUTH_SERVER',
  'MEL_COMPANION_TEACHER_PUBLIC_JWK','MEL_COMPANION_TEACHER_KEY_SHA256','MEL_COMPANION_TEACHER_OAUTH_ISSUER',
  'MEL_COMPANION_TEACHER_OAUTH_AUDIENCE','MEL_COMPANION_TEACHER_OAUTH_SUBJECT','MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID','MEL_INDEPENDENT_TEACHER_KEY_SHA256'];
export function createCompanionTeacherRelay({env={},authorizePrivate,getOperationalEpoch,sign,fetchImpl=fetch}={}){
  return {async fetch(request){
    if(!(request instanceof Request))return json({error:'TEACHER_RELAY_REFUSED'},400);
    const route=request.url, phase=route===PRIVATE+'/dispatch'?'dispatch':route===PRIVATE+'/complete'?'complete':route===env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE?'mcp':null;
    const metadata=safeHttps(env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE,'/mcp/teacher')?
      new URL('/.well-known/oauth-protected-resource/mcp/teacher',env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE).href:null;
    const db=env.MEL_COMPANION_TEACHER_RELAY_DB, auth=env.AUTH_SERVER, key=env.MEL_COMPANION_TEACHER_KEY_SHA256;
    const issuer=env.MEL_COMPANION_TEACHER_OAUTH_ISSUER,audience=env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE,subject=env.MEL_COMPANION_TEACHER_OAUTH_SUBJECT,clientId=env.MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID;
    if(env.MEL_COMPANION_TEACHER_RELAY_ENABLED!=='true'||!db?.prepare||!auth?.validateTeacherToken||!auth?.validateTeacherGrant||
      typeof authorizePrivate!=='function'||typeof getOperationalEpoch!=='function'||typeof sign!=='function'||
      !HEX.test(key||'')||!HEX.test(env.MEL_INDEPENDENT_TEACHER_KEY_SHA256||'')||key===env.MEL_INDEPENDENT_TEACHER_KEY_SHA256||
      !safeHttps(issuer)||!metadata||typeof subject!=='string'||!subject||typeof clientId!=='string'||!clientId)return json({error:'TEACHER_RELAY_NOT_CONFIGURED'},503);
    if(route===metadata&&request.method==='GET')return json({resource:audience,authorization_servers:[issuer],scopes_supported:[TEACHER_SCOPE],bearer_methods_supported:['header']});
    if(!phase)return json({error:'TEACHER_RELAY_REFUSED'},404);
    if(request.method!=='POST')return new Response(null,{status:405,headers:{allow:'POST'}});
    const captured=fields.map(k=>env[k]), gitGuard=captureIndependentInspectionTrust(env);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(15_000)]);
    const guard=()=>{signal.throwIfAborted();gitGuard();if(!fields.every((k,i)=>env[k]===captured[i]))fail();};
    let epoch;
    const current=async()=>{guard();const v=await getOperationalEpoch({request,signal});guard();
      if(typeof v!=='string'||!ID.test(v)||epoch!==undefined&&epoch!==v)fail(403);epoch=v;};
    const principalOk=p=>p&&p.issuer===issuer&&p.audience===audience&&p.subject===subject&&p.clientId===clientId&&p.scope===TEACHER_SCOPE&&typeof p.grantId==='string'&&p.grantId.length>0&&p.grantId.length<=512&&HEX.test(p.tokenId||'');
    const assertGrant=async(row)=>{await current();const p=await auth.validateTeacherGrant(row.subject,row.grant_id,row.token_id);guard();
      if(!principalOk(p)||p.grantId!==row.grant_id||p.tokenId!==row.token_id||p.expiresAt!==row.token_expires_at||row.token_expires_at<=Math.floor(Date.now()/1000))fail(403);};
    const run=async()=>{
      // Advertise the existing public OAuth metadata even before a review
      // is admitted. Every authenticated call still requires a live epoch.
      const match=phase==='mcp'&&/^Bearer ([A-Za-z0-9._~+/%:-]+=*)$/i.exec(request.headers.get('authorization')||'');
      if(phase==='mcp'&&(!match||match[1].length>4096))fail(401);
      await current();
      const jwk=JSON.parse(env.MEL_COMPANION_TEACHER_PUBLIC_JWK);
      if(await independentKeyIdentity(jwk)!==key)fail(503);
      const trust=await digest([key,issuer,audience,subject,clientId,env.MEL_INDEPENDENT_TEACHER_KEY_SHA256,env.MEL_GITHUB_REPOSITORY,env.MEL_GITHUB_BRANCH]);
      guard();
      const load=async id=>{if(!ID.test(id||''))fail(400);const row=await db.prepare('SELECT * FROM companion_teacher_relay WHERE request_id=?').bind(id).first();guard();
        if(!row||row.epoch!==epoch||row.trust_sha256!==trust||row.expires_at<=Date.now())fail();return row;};
      const verified=async manifest=>{
        if(!sameReceiptKeys(manifest,['repository','branch','target_sha','files'])||manifest.repository!==env.MEL_GITHUB_REPOSITORY||
          manifest.branch!==env.MEL_GITHUB_BRANCH||!SHA.test(manifest.target_sha||'')||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>8||
          !manifest.files.every(f=>sameReceiptKeys(f,['path','sha','bytes'])&&typeof f.path==='string'&&SHA.test(f.sha||'')&&Number.isSafeInteger(f.bytes)&&f.bytes>0))fail(400);
        const v=await inspectIndependentTeacherCandidate({env,job:{candidate_branch:manifest.branch},candidate:{repository:manifest.repository,branch:manifest.branch,sha:manifest.target_sha},
          requested:{status:'COMPLETE',evidence:manifest.files.map(x=>({path:x.path}))},signal,fetchImpl:async(url,opt)=>{guard();const res=await fetchImpl(url,opt);guard();return res;}});
        if(JSON.stringify(v.inspection.evidence.map(e=>({path:e.path,sha:e.sha,bytes:e.bytes})))!==JSON.stringify(manifest.files))fail();
      };
      if(phase!=='mcp'){
        if(await authorizePrivate({request,phase,signal})!==true)fail(403);guard();
        const r=await body(request,signal);
        if(!sameReceiptKeys(r,keys)||r.schema!==DOMAIN||r.provider!=='chatgpt-companion'||!ID.test(r.request_id||'')||
          !SHA.test(r.target_sha||'')||!HEX.test(r.request_sha256||'')||!HEX.test(r.manifest_sha256||'')||
          r.manifest?.target_sha!==r.target_sha||await digest(r.manifest)!==r.manifest_sha256)fail(400);
        await verified(r.manifest);await current();
        if(await authorizePrivate({request,phase,signal,identity:{request_id:r.request_id,target_sha:r.target_sha,request_sha256:r.request_sha256}})!==true)fail(403);guard();
        if(phase==='dispatch'){
          const now=Date.now();
          const inserted=await db.prepare(`INSERT INTO companion_teacher_relay
            (request_id,request_sha256,target_sha,manifest_sha256,manifest,trust_sha256,epoch,created_at,expires_at,state)
            VALUES (?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(request_id) DO NOTHING`)
            .bind(r.request_id,r.request_sha256,r.target_sha,r.manifest_sha256,JSON.stringify(r.manifest),trust,epoch,now,now+AGE).run();
          await current();if(inserted?.success!==true||inserted.meta?.changes!==1)fail();return pending(r);
        }
        const row=await load(r.request_id);
        if(row.request_sha256!==r.request_sha256||row.target_sha!==r.target_sha||row.manifest_sha256!==r.manifest_sha256||row.manifest!==JSON.stringify(r.manifest))fail();
        if(row.state!=='ANSWERED')return pending(r);
        await assertGrant(row);
        const issued=Date.now();
        const reply={schema:DOMAIN,provider:'chatgpt-companion',key_sha256:key,request_id:r.request_id,target_sha:r.target_sha,
          request_sha256:r.request_sha256,manifest_sha256:r.manifest_sha256,issuer,audience,subject,scope:TEACHER_SCOPE,
          verdict:row.verdict,feedback:row.feedback,evidence:row.evidence,issued_at:issued,expires_at:Math.min(issued+60_000,row.expires_at,row.token_expires_at*1000)};
        if(reply.expires_at<=issued)fail(403);
        if(enc.encode(JSON.stringify({...reply,signature:'x'.repeat(88)})).length>MAX)fail(413);
        if(await authorizePrivate({request,phase,signal,identity:{request_id:r.request_id,target_sha:r.target_sha,request_sha256:r.request_sha256}})!==true)fail(403);
        // Reserve the one permitted signing attempt in the relay's own D1.
        // Concurrent finalizers and ambiguous failures after reservation must
        // never obtain a fresh signature or extend the receipt lifetime.
        const reserved=await db.prepare(`INSERT INTO companion_teacher_relay_finalization
          (request_id,request_sha256,epoch,trust_sha256,reserved_at)
          SELECT request_id,request_sha256,epoch,trust_sha256,? FROM companion_teacher_relay
          WHERE request_id=? AND request_sha256=? AND state='ANSWERED'
          AND epoch=? AND trust_sha256=? AND expires_at>?
          ON CONFLICT(request_id) DO NOTHING`)
          .bind(Date.now(),r.request_id,r.request_sha256,epoch,trust,Date.now()).run();
        guard();if(reserved?.success!==true||reserved.meta?.changes!==1)fail();
        await assertGrant(row);
        if(await authorizePrivate({request,phase,signal,identity:{request_id:r.request_id,target_sha:r.target_sha,request_sha256:r.request_sha256}})!==true)fail(403);guard();
        if(reply.expires_at<=Date.now())fail(403);
        reply.signature=await sign({bytes:receiptBytes(companionTeacherSigningTuple(reply)),identity:r.request_id,signal});guard();
        await verifyIndependentSignature({jwk,expectedKeySha256:key,tuple:companionTeacherSigningTuple(reply),signature:reply.signature});
        await assertGrant(row);if(await authorizePrivate({request,phase,signal,identity:{request_id:r.request_id,target_sha:r.target_sha,request_sha256:r.request_sha256}})!==true)fail(403);guard();
        return json(reply);
      }
      const authenticate=async()=>{await current();const p=await auth.validateTeacherToken(match[1]);guard();
        if(!principalOk(p)||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=Math.floor(Date.now()/1000))fail(401);return p;};
      const principal=await authenticate(), rpc=await body(request,signal);
      if(rpc?.jsonrpc==='2.0'&&rpc.method==='notifications/initialized'&&!Object.hasOwn(rpc,'id'))return new Response(null,{status:202});
      if(rpc?.jsonrpc!=='2.0'||typeof rpc.method!=='string'||!(typeof rpc.id==='string'||Number.isSafeInteger(rpc.id)))fail(400);
      const result=v=>json({jsonrpc:'2.0',id:rpc.id,result:v});
      if(rpc.method==='initialize')return result({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'MEL private Teacher relay',version:'1.0.0'}});
      if(rpc.method==='tools/list')return result({tools});
      if(rpc.method!=='tools/call')fail(400);
      const name=rpc.params?.name,args=rpc.params?.arguments??{};
      const out=value=>result({content:[{type:'text',text:JSON.stringify(value)}],isError:false});
      if(name==='teacher_review_claim'){
        if(!sameReceiptKeys(args,[]))fail(400);
        const row=await db.prepare("SELECT * FROM companion_teacher_relay WHERE state='PENDING' AND epoch=? AND trust_sha256=? AND expires_at>? ORDER BY created_at,request_id LIMIT 1").bind(epoch,trust,Date.now()).first();
        guard();if(!row)return out({status:'EMPTY'});
        await verified(JSON.parse(row.manifest));const p=await authenticate();if(p.grantId!==principal.grantId)fail(403);
        const changed=await db.prepare("UPDATE companion_teacher_relay SET state='CLAIMED',subject=?,grant_id=?,token_expires_at=?,token_id=? WHERE request_id=? AND state='PENDING' AND epoch=? AND trust_sha256=? AND expires_at>?")
          .bind(subject,p.grantId,p.expiresAt,p.tokenId,row.request_id,epoch,trust,Date.now()).run();
        await current();if(changed?.success!==true||changed.meta?.changes!==1)fail();
        return out({status:'CLAIMED',request_id:row.request_id,target_sha:row.target_sha,manifest:JSON.parse(row.manifest)});
      }
      if(!['teacher_review_read','teacher_review_answer'].includes(name))fail(403);
      const row=await load(args.request_id);
      if(row.state!=='CLAIMED'||row.subject!==subject||row.grant_id!==principal.grantId)fail(403);
      const manifest=JSON.parse(row.manifest);await verified(manifest);
      if(name==='teacher_review_read'){
        if(!sameReceiptKeys(args,['request_id','path']))fail(400);
        const f=manifest.files.find(x=>x.path===args.path);if(!f||f.bytes>24*1024)fail(400);
        const reader=createGitHubCodeReader({repository:manifest.repository,branch:manifest.branch,pinnedSha:manifest.target_sha,
          token:String(env.MEL_GITHUB_TOKEN||''),fetchImpl:async(url,opt)=>{guard();return fetchImpl(url,{...opt,signal});}});
        const file=await reader.read(f.path);guard();
        const bytes=enc.encode(file.content), header=enc.encode('blob '+bytes.length+'\0'), raw=new Uint8Array(header.length+bytes.length);
        raw.set(header);raw.set(bytes,header.length);
        const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1',raw)),x=>x.toString(16).padStart(2,'0')).join('');
        if(sha!==f.sha||file.sha!==f.sha||file.path!==f.path||bytes.length!==f.bytes)fail();
        const p=await authenticate();if(p.grantId!==row.grant_id)fail(403);
        const read=await db.prepare('INSERT INTO companion_teacher_relay_read (request_id,path,blob_sha) VALUES (?,?,?) ON CONFLICT DO NOTHING').bind(row.request_id,f.path,f.sha).run();
        if(read?.success!==true)fail();await current();return out({path:f.path,sha:f.sha,source:file.content});
      }
      if(!sameReceiptKeys(args,['request_id','verdict','feedback','evidence'])||
        !['APPROVE_PLAN','NEEDS_CHANGES','REJECT'].includes(args.verdict)||typeof args.feedback!=='string'||args.feedback.length>4000||
        typeof args.evidence!=='string'||!args.evidence.trim()||enc.encode(args.evidence).length>20*1024)fail(400);
      const read=await db.prepare('SELECT path,blob_sha FROM companion_teacher_relay_read WHERE request_id=?').bind(row.request_id).all();
      if(!Array.isArray(read?.results)||!manifest.files.every(f=>read.results.some(x=>x.path===f.path&&x.blob_sha===f.sha)))fail();
      const p=await authenticate();if(p.grantId!==row.grant_id)fail(403);
      const evidence=JSON.stringify({review:args.evidence,files:manifest.files});
      if(enc.encode(evidence).length>24*1024)fail(400);
      const changed=await db.prepare("UPDATE companion_teacher_relay SET state='ANSWERED',token_expires_at=?,token_id=?,verdict=?,feedback=?,evidence=? WHERE request_id=? AND state='CLAIMED' AND grant_id=? AND epoch=? AND trust_sha256=? AND expires_at>?")
        .bind(p.expiresAt,p.tokenId,args.verdict,args.feedback,evidence,row.request_id,p.grantId,epoch,trust,Date.now()).run();
      await current();if(changed?.success!==true||changed.meta?.changes!==1)fail();return out({status:'ANSWERED',request_id:row.request_id,release_allowed:false});
    };
    let stop;const veto=new Promise((_,reject)=>{stop=()=>reject(signal.reason);signal.addEventListener('abort',stop,{once:true});});
    try{return await Promise.race([run(),veto]);}catch(e){
      if(e?.status===401&&phase==='mcp'&&!signal.aborted)return Response.json({error:'TEACHER_RELAY_REFUSED'},{status:401,headers:{
        'cache-control':'no-store','www-authenticate':'Bearer resource_metadata="'+metadata+'", scope="'+TEACHER_SCOPE+'"'}});
      return json({error:'TEACHER_RELAY_REFUSED'},signal.aborted?408:([400,401,403,409,413,503].includes(e?.status)?e.status:409));}
    finally{signal.removeEventListener('abort',stop);}
  }};
}
