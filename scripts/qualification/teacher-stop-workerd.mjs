import {readFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {parse} from 'acorn';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';

// Local fixture. Named service bindings use the production Worker classes, with
// separate in-memory owner and Preview stores. No credentials or external HTTP.
const root=fileURLToPath(new URL('../../',import.meta.url));
const read=file=>readFileSync(resolve(root,file),'utf8');
const mod=(file,contents=read(file))=>({type:'ESModule',path:resolve(root,file),contents});
// Include real static imports and re-exports per Worker, without loading
// unrelated lazy MAX2 jobs or sharing modules between the two D1 services.
function workerModules(entry){
  const files=new Map();
  function add(file){
    if(files.has(file))return;
    const module=mod(file);
    files.set(file,module);
    for(const node of parse(module.contents,{sourceType:'module',ecmaVersion:'latest'}).body){
      const name=node.source?.value;
      if(name?.startsWith('.'))add(join(dirname(file),name));
    }
  }
  add(entry);
  return [...files.values()];
}
const options={modulesRoot:root,compatibilityDate:'2026-09-18',outboundService:'deny'};
const identity={repository:'fixture/review',branch:'candidate/teacher-preview-exact',
  target_sha:'1'.repeat(40),request_id:'request-1',request_sha256:'2'.repeat(64)};
const secret=randomUUID();
const stop={name:'stop',entrypoint:'TeacherGlobalStop'};
const auth={name:'authority',entrypoint:'TeacherPreviewAuthority'};
const front=`export default {async fetch(r, env) {
  if (r.method!=='POST'||r.headers.get('authorization')!==env.SECRET) return new Response(null,{status:404});
  const identity=await r.json();
  const allowed=(phase,id=identity)=>env.AUTH.authorizeTeacherPrivate({phase,identity:id});
  return Response.json({
    owner:await env.STOP.readTeacherStop(),
    epoch:await env.AUTH.getTeacherEpoch(),
    dispatch:await allowed('dispatch'),complete:await allowed('complete'),
    mismatch:await allowed('dispatch',{...identity,request_id:'request-2'}),
    mismatchSha:await allowed('complete',{...identity,target_sha:'3'.repeat(40)}),
    invalid:await allowed('release'),
    httpStop:(await env.STOP.fetch('https://stop.invalid/')).status,
    httpAuth:(await env.AUTH.fetch('https://authority.invalid/')).status
  });
}};`;
const mf=new Miniflare({...convertV4MiniflareOptions({host:'127.0.0.1',port:0,cf:false,workers:[
  {...options,name:'front',modules:[mod('test-front.mjs',front)],bindings:{SECRET:secret},serviceBindings:{STOP:stop,AUTH:auth}},
  {...options,name:'stop',modules:workerModules('src/evolution/teacher-global-stop-worker.js'),d1Databases:{DB:'fixture-owner'}},
  {...options,name:'authority',modules:workerModules('src/teachers/teacher-preview-authority-worker.js'),
    d1Databases:{MEL_TEACHER_AUTHORITY_DB:'fixture-preview'},serviceBindings:{MEL_TEACHER_AUTHORITY_GLOBAL_STOP:stop},
    bindings:{MEL_TEACHER_AUTHORITY_ENABLED:'true',MEL_TEACHER_AUTHORITY_REPOSITORY:identity.repository,
      MEL_TEACHER_AUTHORITY_BRANCH:identity.branch,MEL_TEACHER_AUTHORITY_TARGET_SHA:identity.target_sha}},
  {name:'deny',modulesRoot:root,compatibilityDate:options.compatibilityDate,
    modules:[mod('test-deny.mjs','export default {fetch(){return new Response(null,{status:403})}}')]}
]}),telemetry:{enabled:false}});
try {
  const owner=await mf.getD1Database('DB','stop');
  const preview=await mf.getD1Database('MEL_TEACHER_AUTHORITY_DB','authority');
  await owner.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,status TEXT,last_seen INTEGER,metadata_json TEXT)').run();
  const sql=read('scripts/sql/teacher-preview-authority.sql').replace(/^--.*$/gm,'');
  for(const statement of sql.split(/;\s*$/m).map(s=>s.trim()).filter(Boolean))await preview.prepare(statement+';').run();
  const check=async (label,version,epoch=null)=>{
    const res=await mf.dispatchFetch('https://fixture.invalid/',{method:'POST',headers:{authorization:secret},body:JSON.stringify(identity)});
    assert.equal(res.status,200);
    const {owner, ...rest}=await res.json();
    assert.equal(owner.schema,'mel.teacher.global-stop/v1');
    assert.equal(owner.allowed,version!==null);
    if(version!==null){
      assert.equal(owner.owner_control_version,version);
      assert.match(owner.revision,/^[a-f0-9]{64}$/);
    }else assert.deepEqual(owner,{schema:'mel.teacher.global-stop/v1',allowed:false});
    assert.deepEqual(rest,{epoch,dispatch:!!epoch,complete:!!epoch,mismatch:false,mismatchSha:false,invalid:false,httpStop:404,httpAuth:404});
    console.log('PASS', label);
    return owner;
  };
  const setOwner=(version,paused=false,cutover=undefined)=>{
    const seen=Date.now();
    const meta={paused,owner_stopped:paused,max_autonomy:!paused,source:'owner-ui',updated_at:seen,owner_control_version:version,max2_cutover:cutover};
    return owner.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES ('mel-autonomy-control',?,?,?)")
      .bind(paused?'PAUSED':'RUNNING',seen,JSON.stringify(meta)).run();
  };
  const admit=projection=>preview.prepare("INSERT INTO teacher_preview_authority_event(state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision) VALUES('ACTIVE',?,?,?,?,?,?,?,?,?)")
    .bind(...Object.values(identity),Date.now()-2000,Date.now()+60_000,projection.owner_control_version,projection.revision).run();
  await check('missing canonical owner row',null);
  await setOwner(1);
  await admit(await check('owner running, Preview not admitted',1));
  await check('exact admission, both phases, wrong identity denied',1,'teacher_preview_1');
  await setOwner(1,false,{schema:'mel.max2.owner-cutover/v1'});
  await check('malformed owner cutover denies despite prior admission',null);
  await setOwner(2,true);
  await check('global owner STOP',null);
  await setOwner(3);
  await admit(await check('rearm invalidates prior admission',3));
  await check('new admission has distinct epoch',3,'teacher_preview_2');
  await preview.prepare("INSERT INTO teacher_preview_authority_event(state,admitted_at) VALUES ('STOPPED',?)").bind(Date.now()).run();
  await check('Preview STOP despite running owner',3);
  console.log('WORKERD_TEACHER_STOP_NAMED_RPC_2D1_PASS');
} finally {await mf.dispose();}
