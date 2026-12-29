import { preEditSource } from './helpers/max3-pre-edit.mjs';
import test from 'node:test';
import {parse} from 'acorn';
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {execFileSync,spawn} from 'node:child_process';
import {generateKeyPairSync,sign,createHash,randomBytes} from 'node:crypto';
import {existsSync,renameSync,cpSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {auditEditContract} from '../src/max3/audit-edit-contracts.js';
import {testLabGitEdit} from '../src/max3/local-git-executor.mjs';
import {prepareLabMissionDraft} from '../scripts/max3-lab-mission-draft.mjs';
import {labMissionProvisionTranscript,provisionApprovedLabMission,LAB_MISSION_PROVISION_SCHEMA} from '../scripts/max3-lab-mission-provision.mjs';
import {labLaunchApprovalTranscript,verifyLabLaunchApproval,reserveLabLaunchApproval} from '../scripts/max3-lab-owner-approval.mjs';
import {labMissionDatabaseName,openLabCommandDatabase} from '../scripts/max3-lab-command-database.mjs';
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {labCommit} from '../scripts/max3-lab-git-signer.mjs';
import {createAuthorizedLabCommandListener} from '../scripts/max3-lab-command-server.mjs';
import {makeLabCommandRequest,verifyLabCommandResponse} from '../src/max3/lab-command-auth.js';
import {configuration} from './max3-command-fixture.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const baseBinding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const repo=configuration.MEL_GITHUB_REPOSITORY,branch=configuration.MEL_GITHUB_BRANCH;
async function setup(t,roadmapId='MEL-AUDIT-03'){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'lab-git-'));
 let handle;
 t.after(async()=>{try{await handle?.close();}finally{rmSync(root,{recursive:true,force:true,maxRetries:4});}});
 const snapshot=join(root,'source'),dir=join(root,'MEL-Max3-Lab','worker'),bare=join(dir,'audit.git');
 mkdirSync(dir,{recursive:true});mkdirSync(snapshot);
 const run=(cwd,program,...args)=>execFileSync(program,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],
   env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot||'',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
 const git=(...args)=>run(snapshot,'git',...args),privateGit=(...args)=>run(bare,'git',...args);
 git('init','-b',branch);
 const c=auditEditContract(roadmapId);
 // Keep disposable candidates small. Follow static local imports only.
 // Inputs opened by file name and lazy dependencies are explicit below.
 const seen=new Set();
 function copy(file,follow=true){
   // Static imports resolved by path.join use backslashes on Windows.
   file=file.replaceAll('\\','/');
   if(seen.has(file))return;
   seen.add(file);
   const source=file===c.path ? preEditSource(file) : readFileSync(file,'utf8');
   mkdirSync(dirname(join(snapshot,file)),{recursive:true});writeFileSync(join(snapshot,file),source);
   if(!follow)return;
   for(const node of parse(source,{ecmaVersion:'latest',sourceType:'module',allowHashBang:true}).body){
     const name=node.source?.value;
     if(name?.startsWith('.'))copy(join(dirname(file),name));
   }
 }
 copy('package.json',false);
 copy(c.path);
 for(const file of c.testPaths)copy(file);
 copy('tests/helpers/sqlite-d1.mjs');
 if(c.path==='src/diagnostics/domain-audit.js')copy('src/evaluation/capability-watch.js');
 if(roadmapId==='MEL-AUDIT-07')copy('src/diagnostics/self-audit-supervisor.js',false);
 if(roadmapId==='MEL-AUDIT-04'){
   copy('.github/workflows/architecture-audit.yml',false);
   copy('src/professor-live-learning-entry.js',false);
   copy('src/diagnostics/domain-audit.js',false);
   copy('scripts/workers-ai-catalog-diff.mjs');
 }
 if(roadmapId==='MEL-MANIFEST-04')copy('release-tools/predeploy-backup-refresh/runner.mjs',false);
 if(roadmapId==='MEL-MANIFEST-05'){
   copy('src/capabilities/capability-audit-capability.js');
   copy('src/diagnostics/persistent-capability-stress.js');
 }
 git('add','.');git('-c','user.name=fixture','-c','user.email=test@localhost','commit','-m','base');
 const base=git('rev-parse','HEAD');
 git('checkout','-b','runner');
 for(const path of ['scripts/max3-git-companion.mjs','scripts/max3-audit-regression.mjs','src/max3/audit-edit-contracts.js',
    'src/max3/lab-git-contract.js','src/max3/local-git-executor.mjs']){
   mkdirSync(dirname(join(snapshot,path)),{recursive:true});writeFileSync(join(snapshot,path),readFileSync(path));
 }
 git('add','.');git('-c','user.name=fixture','-c','user.email=test@localhost','commit','-m','runner');
 const binding={...baseBinding,source_sha:git('rev-parse','HEAD')};
 cpSync('node_modules/acorn',join(snapshot,'node_modules/acorn'),{recursive:true,dereference:true});
 git('clone','--bare','--no-local',snapshot,bare);
 const key=join(dir,'fixture'),allowed=join(dir,'allowed');
 const keygen=process.platform==='win32'?'C:/Program Files/Git/usr/bin/ssh-keygen.exe':'ssh-keygen';
 run(dir,keygen,'-q','-t','ed25519','-N','','-f',key);
 const fingerprint=run(dir,keygen,'-lf',key+'.pub').split(' ')[1];
 writeFileSync(allowed,'max3@localhost '+readFileSync(key+'.pub','utf8'));
 for(const [k,v] of Object.entries({'remote.origin.url':'https://github.com/'+repo+'.git','gpg.format':'ssh',
    'gpg.ssh.allowedSignersFile':allowed,'user.signingkey':key,'max3.signerFingerprint':fingerprint}))privateGit('config',k,v);
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const ownerPin=hash(publicKey.export({type:'spki',format:'der'})),ownerPublicKeyPem=publicKey.export({type:'spki',format:'pem'});
 const supervisorPin=hash('supervisor'),secret=randomBytes(32),transportPin=hash(secret);
 const reviewedProposal={base_sha:base,worker_sha:binding.source_sha,path:c.path,before:c.before,after:c.expected};
 const draft=await prepareLabMissionDraft({binding,sourceRoot:snapshot,baseSha:base,roadmapId:c.roadmapId,
   ownerId:configuration.MEL_PERMISSION_OWNER_ID,repository:repo,baseRef:branch,modelDigest:configuration.MAX3_MIMO_MODEL_DIGEST,
   ownerPin,supervisorPin,transportPin,reviewedProposal,signerFingerprint:fingerprint});
 const id=draft.command_id,databasePath=join(dir,labMissionDatabaseName(id)),p=JSON.parse(draft.plan_json).steps[0].payload;
 const a={...draft.unsigned_approval,signature:sign(null,labLaunchApprovalTranscript(draft.unsigned_approval),privateKey).toString('hex')};
 const provision={schema:LAB_MISSION_PROVISION_SCHEMA,draft_sha256:hash(JSON.stringify(draft)),launch_transcript_sha256:draft.approval_transcript_sha256,
   launch_signature:a.signature,database_path:databasePath,engine_version:'1.5.50',local_compute_profile:'performance',
   remote_access_enabled:true,local_compute_enabled:true,expires_at:a.expires_at};
 provision.signature=sign(null,labMissionProvisionTranscript(provision),privateKey).toString('hex');
 const input={databasePath,draft,launchApproval:a,provisionApproval:provision,ownerPin,ownerPublicKeyPem,supervisorPin,transportPin};
 await assert.rejects(provisionApprovedLabMission({...input,provisionApproval:{...provision,signature:a.signature}}));
 await assert.rejects(provisionApprovedLabMission({...input,launchApproval:{...a,signature:provision.signature}}));
 await provisionApprovedLabMission(input);
 await assert.rejects(provisionApprovedLabMission(input));
 handle=await openLabCommandDatabase({databasePath,labId:binding.lab_id,sourceSha:binding.source_sha});

 const db=handle.db;
 const proof=verifyLabLaunchApproval({approval:a,binding,configuration,supervisorPin,ownerPublicKeyPem,ownerPublicKeySha256:ownerPin,transportKeySha256:transportPin});
 const reserve=()=>reserveLabLaunchApproval({db,proof,binding,configuration,planJson:draft.plan_json});
 assert.equal(await reserve(),true);assert.equal(await reserve(),false);
 const options={db,binding,configuration:{...configuration,MAX3_GIT_SIGNER_FINGERPRINT:fingerprint},supervisorAdmitted:async()=>true,
    approvedCommand:{...proof,planJson:draft.plan_json},commitTestedTree:args=>labCommit({...args,databasePath}),
    supervisorTelemetry:async()=>({observed_at:Date.now(),cpu_percent:2,free_ram_mb:12000,on_battery:false})};
 const {dispatchAuthorized}=createLabCommandDispatcher(options);
 const send=async(path,data)=>{
   const response=await dispatchAuthorized({method:data?'POST':'GET',path:'/api/computer/v1/'+path,
      body:Buffer.from(data?JSON.stringify(data):'')},()=>true);
   return {status:response.status,...JSON.parse(Buffer.from(response.body))};
 };
 const testArgs={snapshot,commandId:id,payload:p,assertAuthority:async()=>(await send('control-state?command_id='+id)).permitted};
 const claim=async()=>{
   assert.equal((await send('commands')).status,409);
   assert.equal((await send('lab-ready')).status,200);
   assert.equal((await send('commands')).command.id,id);
   assert.equal((await send('commands')).status,409);
 };
 return {handle,options,claim,db,p,id,databasePath,privateGit,testArgs,send,secret:secret.toString('hex')};
}

test('Git lab: signed approvals, SQLite claim, actual candidate tests, SSH commit, exact recovery',async t=>{
 const {claim,db,p,id,databasePath,privateGit,testArgs,send}=await setup(t);
 await claim();
 const output=await testLabGitEdit(testArgs);
 const post=o=>send('result',{command_id:id,ok:true,result:{outputs:[o],active_window:null}});
 for(const change of [{test_runs:[]},{test_runs:output.test_runs.map(r=>({...r,passed:0}))},
    {test_runs:output.test_runs.slice().reverse()},{tests:[]},{path:'other'},{signature_verified:true},{base_sha:'1'.repeat(40)},{tree_sha:'2'.repeat(40)}])
   assert.equal((await post({...output,...change})).status,409);
 assert.equal(privateGit('for-each-ref','refs/max3'),'');
 const replies=await Promise.all([post(output),post(output)]);
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
 const result=JSON.parse(await db.prepare("SELECT result_json FROM computer_commands WHERE status='SUCCEEDED'").first('result_json'));
 const sha=privateGit('rev-parse','refs/max3/'+id);
 assert.equal(result.outputs[0].commit_sha,sha);
 assert.equal(privateGit('rev-parse',sha+'^'),p.max3_base_sha);
 assert.equal(privateGit('diff','--name-only',sha+'^',sha),p.proposal.path);
 privateGit('verify-commit',sha);
 assert.equal((await post(output)).already_recorded,true);
 const changed=structuredClone(result);
 changed.outputs[0].test_runs[0].passed++;
 await assert.rejects(labCommit({databasePath,id,p,result:changed,verifyOnly:true}));
 assert.equal((await post({...output,test_runs:changed.outputs[0].test_runs})).status,409);
 assert.equal((await post({...output,tests:[]})).status,409);
 assert.equal((await labCommit({databasePath,id,p,result:{outputs:[output],active_window:null},authorize:async()=>true})).outputs[0].commit_sha,sha);
 assert.equal(privateGit('rev-list','--count',sha), '2');
 privateGit('update-ref','refs/max3/'+id,p.max3_base_sha,sha);
 await assert.rejects(labCommit({databasePath,id,p,result,verifyOnly:true}));
 assert.equal((await post(output)).status,409);
});

test('Git lab: live revocation prevents tests and signing',async t=>{
 const {claim,db,id,privateGit,testArgs,send}=await setup(t);
 await claim();
 await db.prepare('UPDATE permission_device_bindings SET revoked_at=1').run();
 await assert.rejects(testLabGitEdit(testArgs),/AUTHORITY/);
 assert.equal((await send('result',{command_id:id,ok:true,result:{}})).status,409);
 assert.equal(privateGit('for-each-ref','refs/max3'),'');
});

test('Git lab: STOP after signing preserves quarantine and recovery reuses the same object',async t=>{
 const {claim,p,id,databasePath,privateGit,testArgs}=await setup(t);
 await claim();
 const result={active_window:null,outputs:[await testLabGitEdit(testArgs)]};
 const pending='refs/max3-pending/'+id;
 const args={id,p,result,databasePath};
 await assert.rejects(labCommit({...args,authorize:async()=>{
   const value=privateGit('for-each-ref','--format=%(objectname)',pending);
   return !value||value===p.max3_base_sha;
 }}));
 const sha=privateGit('rev-parse',pending);
 assert.notEqual(sha,p.max3_base_sha);
 assert.equal(privateGit('for-each-ref','refs/max3/'),'');
 assert.equal((await labCommit({...args,authorize:testArgs.assertAuthority})).outputs[0].commit_sha,sha);
});

test('Git lab: unavailable admission, stale deadline, changed signer or insufficient RAM deny before claim',async t=>{
 const {options,db}=await setup(t);
 const ready=async overrides=>createLabCommandDispatcher({...options,...overrides}).dispatchAuthorized({
    path:'/api/computer/v1/lab-ready',method:'GET',body:new Uint8Array()});
 for(const change of [{approvedCommand:null},{supervisorTelemetry:null},{commitTestedTree:null},
   {approvedCommand:{...options.approvedCommand,isLive:()=>false}},
   {configuration:{...options.configuration,MAX3_GIT_SIGNER_FINGERPRINT:'SHA256:'+'x'.repeat(43)}},
   {supervisorTelemetry:async()=>({...await options.supervisorTelemetry(),free_ram_mb:1})}])
   assert.equal((await ready(change)).status,409);
 assert.equal(await db.prepare('SELECT status FROM computer_commands').first('status'),'PENDING');
});

test('Git lab: authenticated loopback claim, rejected nonce replay and signed result',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1'},async t=>{
 const {options,secret,id,testArgs,privateGit}=await setup(t);
 const {binding}=options;
 const listener=createAuthorizedLabCommandListener({...options,secret});
 await listener.start();
 try{
   async function http(endpoint,data,replay=false){
     const path='/api/computer/v1/'+endpoint,method=data?'POST':'GET',body=Buffer.from(data?JSON.stringify(data):'');
     const request=await makeLabCommandRequest({binding,secret,nonce:randomBytes(32).toString('hex'),method,path,body});
     const headers={'x-max3-lab-nonce':request.nonce,'x-max3-lab-issued-at':String(request.issued_at),
       'x-max3-lab-body-sha256':request.body_sha256,'x-max3-lab-proof':request.proof};
     if(data)headers['content-type']='application/json; charset=utf-8';
     const send=()=>fetch('http://127.0.0.1:17693'+path,{method,headers,body:data?body:undefined,redirect:'error',signal:AbortSignal.timeout(20000)});
     const res=await send(),bytes=new Uint8Array(await res.arrayBuffer());
     const response={status:res.status,body_sha256:res.headers.get('x-max3-lab-body-sha256'),proof:res.headers.get('x-max3-lab-proof')};
     await verifyLabCommandResponse({binding,secret,request,requestBody:body,response,status:res.status,body:bytes});
     assert.equal(res.status,200);
     if(replay)assert.equal((await send()).status,403);
     return JSON.parse(Buffer.from(bytes));
   }
   assert.equal((await http('lab-ready')).command_id,id);
   const {command}=await http('commands',null,true);
   const child=spawn(process.execPath,['scripts/max3-git-companion.mjs','--lab-tests-only'],{
     cwd:testArgs.snapshot,stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot||''},timeout:30000});
   const exited=new Promise(resolve=>child.once('exit',resolve));
   let out;
   try{
     child.stdin.write(JSON.stringify({repoRoot:testArgs.snapshot,commandId:id,payload:command.plan.steps[0].payload})+'\n');
     for await(const line of createInterface({input:child.stdout})){
       const msg=JSON.parse(line);
       if(msg.type==='authority'){
         assert.equal((await http('control-state?command_id='+id)).permitted,true);
         child.stdin.write('AUTHORIZED\n');
       }else{
         assert.equal(out,undefined);
         assert.equal(msg.type,'result');
         out=msg;
       }
     }
     assert.equal(await exited,0);
   }finally{child.stdin.end();child.kill();}
   assert.ok(out);
   assert.deepEqual(await http('result',{command_id:id,ok:true,result:{outputs:[out],active_window:null}},true),{ok:true});
   privateGit('verify-commit','refs/max3/'+id);
 }finally{await listener.stop();}
});

test('Git lab: altered replacement, expired plan and STOP during test preparation cannot produce evidence',async t=>{
 const {claim,p,testArgs,privateGit}=await setup(t);
 await claim();
 await assert.rejects(testLabGitEdit({...testArgs,payload:{...p,proposal:{...p.proposal,after:'throw 1;'}}}),/INPUT_INVALID/);
 await assert.rejects(testLabGitEdit({...testArgs,payload:{...p,owner_inference_deadline_ms:1}}),/AUTHORITY/);
 let calls=0;
 await assert.rejects(testLabGitEdit({...testArgs,assertAuthority:async()=>++calls<3}),/AUTHORITY/);
 assert.equal(privateGit('for-each-ref','refs/max3/','refs/max3-pending/'),'');
});

test('Git lab: private base drift, missing key and uncertain signing reservation refuse a new commit',async t=>{
 const {claim,p,id,databasePath,privateGit,testArgs}=await setup(t);
 await claim();
 const result={active_window:null,outputs:[await testLabGitEdit(testArgs)]};
 const submit=()=>labCommit({databasePath,id,p,result,authorize:testArgs.assertAuthority});
 const ref='refs/heads/'+p.branch;
 privateGit('update-ref',ref,p.max3_worker_sha,p.max3_base_sha);
 await assert.rejects(submit());
 privateGit('update-ref',ref,p.max3_base_sha,p.max3_worker_sha);
 const key=privateGit('config','user.signingkey');
 privateGit('config','user.signingkey',join(dirname(databasePath),'missing'));
 await assert.rejects(submit());
 privateGit('config','user.signingkey',key);
 privateGit('update-ref','refs/max3-pending/'+id,p.max3_base_sha);
 await assert.rejects(submit());
 assert.equal(privateGit('for-each-ref','refs/max3/'),'');
});


// Synthetic reviewed edits, never a claim about a model response or Windows.
for(const suffix of ['AUDIT-03','AUDIT-05','AUDIT-07','AUDIT-04','AUDIT-02','AUDIT-06',
                     'LIFE-01','MANIFEST-04','MANIFEST-05','MANIFEST-01']){
 const roadmapId='MEL-'+suffix;
 test('Git lab contract through SQLite and signed Git objects: '+roadmapId,async t=>{
   const {handle,options,claim,db,p,id,databasePath,privateGit,testArgs,send}=await setup(t,roadmapId);
   await claim();
   const output=await testLabGitEdit(testArgs);
   assert.deepEqual(output.tests,auditEditContract(roadmapId).tests);
   t.diagnostic(roadmapId+' '+output.test_runs.map(r=>r.name+'='+r.passed).join(', '));
   const receipt=await send('result',{command_id:id,ok:true,result:{outputs:[output],active_window:null}});
   assert.equal(receipt.status,200);
   const result=JSON.parse(await db.prepare("SELECT result_json FROM computer_commands WHERE id=? AND status='SUCCEEDED'").bind(id).first('result_json'));
   const sha=privateGit('rev-parse','refs/max3/'+id);
   assert.equal(result.outputs[0].commit_sha,sha);
   assert.equal(privateGit('diff','--name-only',sha+'^',sha),p.proposal.path);
   assert.equal(privateGit('rev-parse',sha+'^'),p.max3_base_sha);
   await labCommit({databasePath,id,p,result,verifyOnly:true});
   await t.test('fresh process verifies persisted evidence and refuses replay',async()=>{
     const {binding,approvedCommand:proof}=options;
     handle.close();
     const before=hash(readFileSync(databasePath));
     // Pass public identity and approval coordinates only, never the transport
     // key, a signing key, the plan, or the successful result from memory.
     const {commandId,nonce,id:approvalId,planSha256,expiresAt}=proof;
     const child=execFileSync(process.execPath,['tests/helpers/max3-reopen-git-receipt.mjs'],{
       input:JSON.stringify({databasePath,binding,commandId,nonce,approvalId,planSha256,expiresAt}),
       encoding:'utf8',timeout:15000,windowsHide:true,
       env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot||'',TEMP:tmpdir(),TMP:tmpdir()}});
     assert.equal(child,sha);
     assert.equal(hash(readFileSync(databasePath)),before);
     const reopened=await openLabCommandDatabase({databasePath,labId:binding.lab_id,sourceSha:binding.source_sha});
     try{
       assert.equal(proof.isLive(),true);
       assert.equal(await reserveLabLaunchApproval({db:reopened.db,proof,binding,configuration,planJson:proof.planJson}),false);
       assert.equal(await reopened.db.prepare("SELECT COUNT(*) AS n FROM computer_commands WHERE status='PENDING'").first('n'),0);
       assert.equal(await reopened.db.prepare("SELECT COUNT(*) AS n FROM max3_lab_launch_approvals").first('n'),1);
     }finally{reopened.close();}
     assert.equal(privateGit('rev-parse','refs/max3/'+id),sha);
   });
 });
}

test('Git lab: losing the authenticated result connection before signing denies publication',
 {skip:process.env.MAX3_LAB_HTTP_AUTHORITY_FIXTURE!=='1',timeout:15000},async t=>{
 const {options,claim,db,id,privateGit,secret,testArgs}=await setup(t);
 await claim();
 const output=await testLabGitEdit(testArgs);
 const path='/api/computer/v1/result',method='POST',body=Buffer.from(JSON.stringify({
   command_id:id,ok:true,result:{outputs:[output],active_window:null}}));
 const request=await makeLabCommandRequest({binding:options.binding,secret,nonce:randomBytes(32).toString('hex'),method,path,body});
 const headers={'x-max3-lab-nonce':request.nonce,'x-max3-lab-issued-at':String(request.issued_at),
    'x-max3-lab-body-sha256':request.body_sha256,'x-max3-lab-proof':request.proof,'content-type':'application/json; charset=utf-8'};
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers();
 const listener=createAuthorizedLabCommandListener({...options,secret,commitTestedTree:async args=>{
   entered.resolve();
   await release.promise;
   try{return await options.commitTestedTree(args);}
   finally{finished.resolve();}
 }});
 await listener.start();
 const controller=new AbortController();
 try{
   const response=fetch('http://127.0.0.1:17693'+path,{method,headers,body,signal:controller.signal});
   await Promise.race([entered.promise,response.then(()=>assert.fail('premature acknowledgement'))]);
   controller.abort();
   await assert.rejects(response,{name:'AbortError'});
   release.resolve();
   await finished.promise;
   assert.equal(privateGit('for-each-ref','refs/max3/','refs/max3-pending/'),'');
   assert.equal(await db.prepare('SELECT status FROM computer_commands').first('status'),'RUNNING');
 }finally{release.resolve();controller.abort();await listener.stop();}
});

test('Git lab: checking a receipt never reconstructs a missing signed blob',async t=>{
 const {claim,db,p,id,databasePath,privateGit,testArgs,send}=await setup(t);
 await claim();
 const output=await testLabGitEdit(testArgs);
 assert.equal((await send('result',{command_id:id,ok:true,result:{outputs:[output],active_window:null}})).status,200);
 const result=JSON.parse(await db.prepare("SELECT result_json FROM computer_commands WHERE status='SUCCEEDED'").first('result_json'));
 const oid=privateGit('rev-parse',result.outputs[0].commit_sha+':'+p.proposal.path);
 const path=join(dirname(databasePath),'audit.git','objects',oid.slice(0,2),oid.slice(2));
 renameSync(path,path+'.quarantined');
 await assert.rejects(labCommit({databasePath,id,p,result,verifyOnly:true}));
 assert.equal(existsSync(path),false);
 assert.equal((await send('result',{command_id:id,ok:true,result:{outputs:[output],active_window:null}})).status,409);
 assert.equal(existsSync(path),false);
});

test('only Windows lab revision and diff reads trust the fixed administrator checkout',()=>{
 const src=readFileSync(new URL('../scripts/max3-git-companion.mjs',import.meta.url),'utf8');
 assert.ok(src.includes("const runner = 'C:/Program Files/MEL-MAX3/audit-runner';"));
 assert.match(src,/const readOptions = lab && process\.platform === 'win32' &&\s+repoRoot === path\.win32\.normalize\(runner\) && path\.dirname\(import\.meta\.dirname\) === repoRoot\s+\? \['-c', 'safe\.directory=' \+ runner\] : \[\];/);
 assert.equal(src.match(/safe\.directory/g)?.length,1);
 assert.equal(src.match(/\.\.\.readOptions/g)?.length,2);
 for(const command of ['rev-parse','diff'])assert.ok(src.includes("await git('git', [...readOptions, '"+command+"'"));
});
