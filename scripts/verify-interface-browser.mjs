// Local browser acceptance against the production entrypoint. No production
// identity, provider or device is simulated as a successful integration.
import {createServer} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,mkdir,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sqliteD1} from '../tests/helpers/sqlite-d1.mjs';
import {migrate} from '../src/persistence/migrations.js';
import {GEN2_SCHEMA} from '../src/persistence/gen2-schema.js';
import {verifyPortableMemorySnapshot} from '../src/memory/portable-export.js';
import { navigateAuditDocument, classifyNavigationRequest, directNavigationReceipt, fidesLocalReceipt, localControlReceipt, draftEditReceipt, learningDisclosureReceipt, observePointerDocument, professorDocumentLinkReceipt, delegatedSelectionReceipt, overviewJumpReceipt, consultationOptionReceipt, pointerHitPoint, setupFieldReceipt, setupFieldRetryAllowed, attachmentPickerReceipt, computePreferenceReceipt, attachmentOpenerReceipt, normalFullNavigationReceipt, coreJumpReceipt, pipedreamFreeSelectorReceipt, roadmapFilterReceipt, memoryArchivePickerReceipt, memoryArchivePreviewReceipt, localMemoryArchiveFixture, localMemoryArchiveOperation, memoryArchiveImportReceipt, localChatArchiveOperation, chatArchiveSessionReceipt, localMemoryPortableOperation, localMemoryPortableReceipt, localTerminalOperation, localTerminalReceipt, localShardVaultOperation, localShardVaultReceipt } from './ui-browser-checks.mjs';

// The Chromium CDP guard alone does not constrain server-side Worker fetches.
// Keep a single private reference for the fixed local DevTools bootstrap;
// the audit Worker itself must never send any HTTP request off-process.
const devtoolsFetch=globalThis.fetch.bind(globalThis);
let blockedWorkerFetches=0;
globalThis.fetch=async()=>{blockedWorkerFetches++;throw new Error('LOCAL_AUDIT_WORKER_EGRESS_DENIED');};
const {default:worker}=await import('../src/visual-final-entry.js');
const {setAutonomyControl,readAutonomyControl}=await import('../src/evolution/autonomy-control.js');
const {createD1OAuthVaults}=await import('../src/connectors/d1-oauth-vault.js');
const output=process.env.MEL_UI_AUDIT_OUTPUT || '/tmp/mel-interface-browser-proof';
await mkdir(output,{recursive:true});
const directory=await mkdtemp(join(tmpdir(),'mel-ui-audit-'));
const env={MELITURGOS_USER:'local-audit',MELITURGOS_PASSWORD:'local-audit-fixture',ASSETS:{async fetch(request){
 const path=new URL(request.url).pathname;
 if(!/^\/assets\/[a-zA-Z0-9/_\-.]+$/.test(path)||path.split('/').includes('..'))return new Response('NOT_FOUND',{status:404});
 try{const bytes=await readFile(new URL('../dist'+path,import.meta.url));return new Response(bytes,{headers:{'content-type':path.endsWith('.webp')?'image/webp':path.endsWith('.png')?'image/png':'application/octet-stream'}});}catch{return new Response('NOT_FOUND',{status:404});}
}}};
// The direct Worker test server does not include Cloudflare's static asset router.
// Mirror only the public avatar files in dist; all other requests remain on the Worker.
const isAuditAvatarRequest=request=>request.method==='GET'&&/^\/assets\/avatars\/mel-[a-z0-9-]+\.webp$/.test(new URL(request.url).pathname);
const requests=[],navigationTraffic=[],errors=[],matrix=[],inventories=[];
let browser,server,ws;
let refuseAutonomyReads=false;
let pauseAuditDB=null,pauseAuditArm=null;
const pauseAuditReplies=[];
let activityAuditDB=null,activityAuditArmed=false;
const activityAuditReplies=[];
let missionAuditDB=null,missionAuditArm=null;
const missionAuditReplies=[];
let revenueAuditEnv=null,revenueAuditArm=null;
const revenueAuditReplies=[];
const revenueAuditFixtures={
 devto:{channel:'devto',api_key:'LocalAuditSyntheticKey_20261227'},
 bluesky:{channel:'bluesky',handle:'fixture.invalid',app_password:'aaaa-bbbb-cccc-dddd'},
};
let chatAbortAuditActive=false,chatAbortAuditArm=null;
const chatAbortAuditEvents=[];
const chatAbortFixturePrefix='Local audit interruption fixture ';
const missionFixtureId='local-audit-owner-mission';
const activityFixtureIds=['local-audit-reset-max','local-audit-reset-chat','local-audit-reset-done','local-audit-reset-other'];
let holdArchivePreview=false;
let memoryAuditDB=null;
let terminalAuditDB=null;
let watchAuditDB=null;
const watchAuditReads=[],watchAuditDecisions=[];
const watchAuditIds=['capability:local-audit-watch','capability:local-audit-watch-second'];
let watchAuditApprovalArm=null;
let computerAuditDB=null;
const computerAuditReads=[];
let computerAuditAuthorityArm=null;const computerAuditAuthorityReplies=[];
const computerAuditId='local-audit-pc';
const computerAuditSecondId='local-audit-pc-second';
const localComputerStatusOperation=(method,url)=>method==='GET'&&['/api/computer/v1/status','/api/computer/v1/status?computer_id='+computerAuditId,'/api/computer/v1/status?computer_id='+computerAuditSecondId].includes(url)?'COMPUTER_LOCAL_STATUS_READ':null;
const terminalReads=[];
let terminalPairAuditArmed=false;
const terminalPairReceipts=[];
let shardAuditMode=null;
const shardAuditReads=[];
let memoryAuditActive=false;
let chatArchiveAuditActive=false;
let memoryPortableAuditActive=false;
let memoryPortableAuditVerified=false;
let chatArchiveAuditVerified=false;
let memoryAuditVerified=false;
let memoryAuditImportCount=0;
let memoryAuditBackfillCount=0;
let roadmapAuditDB=null;
const roadmapSnapshotURL='/api/gen2/roadmap?snapshot=1';
let diagnosticCapture=false;
const diagnosticReads=[];
const refusedAutonomyReads=new Set();
const record=(page,element,action,expected,obtained,status,proof)=>matrix.push({page,element,action,expected,obtained,status,proof});
try{
 // Only the authenticated snapshot gets this empty, migrated, in-memory D1.
 roadmapAuditDB=sqliteD1();
 await migrate(roadmapAuditDB);
 server=createServer(async(req,res)=>{
  // Observe before dispatch so pending requests cannot evade navigation checks.
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  const traffic={method:req.method,path,operation_class:'COMMAND_OR_UNKNOWN'};
  navigationTraffic.push(traffic);
  try{
   const bytes=[];for await(const chunk of req)bytes.push(chunk);
   const body=Buffer.concat(bytes),url='http://127.0.0.1:'+server.address().port+req.url;
   traffic.operation_class=classifyNavigationRequest(req.method,req.url,body);
   // Explicitly synthetic transport, not a provider fixture. No dispatch
   // of a chat request to the Worker, and no fabricated completed response.
   if(req.method==='POST'&&path==='/api/chat'&&(chatAbortAuditActive||body.toString('utf8').includes(chatAbortFixturePrefix))){
    let data=null;try{data=JSON.parse(body.toString('utf8'))}catch{}
    const arm=chatAbortAuditArm;
    if(!chatAbortAuditActive||!arm||req.url!==path||data?.text!==arm.text||data?.intent_context?.surface!==arm.surface||data?.stream!==true||
       typeof data.client_message_id!=='string'||!data.client_message_id||typeof data.conversation_id!=='string'||!data.conversation_id){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_CHAT_TRANSPORT_DENIED');return;
    }
    chatAbortAuditArm=null;traffic.operation_class='CHAT_LOCAL_ABORT_TRANSPORT';
    const receipt={surface:arm.surface,partial:arm.partial,closed:false,timedOut:false};
    chatAbortAuditEvents.push(receipt);
    const timer=setTimeout(()=>{receipt.timedOut=true;res.destroy()},12000);
    res.once('close',()=>{clearTimeout(timer);receipt.closed=true;requests.push({...traffic,status:0,aborted:!receipt.timedOut});});
    if(arm.partial){
     res.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store'});
     res.write(JSON.stringify({type:'start'})+'\n'+JSON.stringify({type:'delta',text:'Local synthetic partial transport fixture'})+'\n');
    }
    return;
   }
   // In the local audit alone, exercise a real HTTP read failure at the
   // isolated server boundary. Never simulate a successful provider/state.
   if(refuseAutonomyReads&&req.method==='GET'&&['/api/gen2/autonomy/state','/api/gen2/autonomy/control'].includes(path)){
    refusedAutonomyReads.add(path);requests.push({...traffic,status:503});
    res.writeHead(503,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({ok:false,code:'LOCAL_AUDIT_READ_UNAVAILABLE'}));return;
   }
   if(holdArchivePreview&&traffic.operation_class==='ARCHIVE_PREVIEW_READ'){for(let i=0;i<100&&holdArchivePreview;i++)await new Promise(resolve=>setTimeout(resolve,25));}
   let scopedWatchOperation=watchAuditDB&&req.method==='GET'&&req.url==='/api/mel/capability-watch'?'WATCH_LOCAL_READ':null;
   if(req.method==='POST'&&path==='/api/mel/capability-watch/proposal'){
    let data=null;try{data=JSON.parse(body.toString('utf8'))}catch{}
    const control=watchAuditDB&&watchAuditApprovalArm?await readAutonomyControl(watchAuditDB):null;
    if(!watchAuditDB||!watchAuditApprovalArm||req.url!==path||!data||Object.keys(data).length!==2||data.action!=='APPROVE'||
       !watchAuditIds.includes(data.fingerprint)||!watchAuditApprovalArm.has(data.fingerprint)||
       control?.paused!==true||control.owner_stopped!==true||control.max_autonomy!==false){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_WATCH_DECISION_DENIED');return;
    }
    watchAuditApprovalArm.delete(data.fingerprint);scopedWatchOperation='WATCH_LOCAL_APPROVAL_WRITE';
   }
   if(scopedWatchOperation)traffic.operation_class=scopedWatchOperation;
   let scopedPauseOperation=pauseAuditDB&&req.method==='GET'&&['/api/gen2/autonomy/state','/api/gen2/autonomy/control'].includes(req.url)?'AUTONOMY_LOCAL_READ':null;
   if(req.method==='POST'&&path==='/api/gen2/autonomy/pause'){
    let data=null;try{data=JSON.parse(body.toString('utf8'))}catch{}
    const control=pauseAuditDB&&pauseAuditArm?await readAutonomyControl(pauseAuditDB):null;
    if(!pauseAuditDB||!pauseAuditArm||req.url!==path||!data||Object.keys(data).length!==1||data.reason!==pauseAuditArm||
       !['owner-control-center-pause','owner-mobile-standby'].includes(data.reason)||
       control?.paused!==false||control.max_autonomy!==false||control.owner_stopped===true){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_OWNER_PAUSE_DENIED');return;
    }
    pauseAuditArm=null;scopedPauseOperation='AUTONOMY_LOCAL_PAUSE_WRITE';
    // The mobile scenario starts with both reads unavailable; the actual
    // write must not depend on them, and readback becomes available afterwards.
    refuseAutonomyReads=false;
   }
   if(scopedPauseOperation)traffic.operation_class=scopedPauseOperation;
   let scopedActivityOperation=activityAuditDB&&req.method==='GET'&&['/api/gen2/autonomy/state','/api/gen2/autonomy/control','/api/gen2/autonomy/activity'].includes(req.url)?'ACTIVITY_LOCAL_READ':null;
   if(req.method==='POST'&&path==='/api/gen2/autonomy/activity/reset'){
    const control=activityAuditDB&&activityAuditArmed?await readAutonomyControl(activityAuditDB):null;
    const ids=control?(await activityAuditDB.prepare('SELECT id FROM dev_jobs ORDER BY id').all()).results.map(r=>r.id):[];
    if(!activityAuditDB||!activityAuditArmed||req.url!==path||body.toString('utf8')!=='{}'||control?.paused!==true||control.owner_stopped!==true||control.max_autonomy!==false||
       JSON.stringify(ids)!==JSON.stringify([...activityFixtureIds].sort())){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_ACTIVITY_RESET_DENIED');return;
    }
    activityAuditArmed=false;scopedActivityOperation='ACTIVITY_LOCAL_RESET_WRITE';
   }
   if(scopedActivityOperation)traffic.operation_class=scopedActivityOperation;
   let scopedMissionOperation=missionAuditDB&&req.method==='GET'&&['/api/gen2/autonomy/state','/api/gen2/autonomy/control','/api/gen2/autonomy/activity'].includes(req.url)?'MISSION_LOCAL_READ':null;
   if(req.method==='POST'&&['/api/gen2/autonomy/next-mission','/api/gen2/autonomy/delete-mission'].includes(path)){
    const arm=missionAuditArm,control=missionAuditDB&&arm?await readAutonomyControl(missionAuditDB):null;
    const rows=control?(await missionAuditDB.prepare('SELECT id,status,requested_by FROM dev_jobs').all()).results:[];
    if(!missionAuditDB||!arm||req.url!==arm.path||body.toString('utf8')!=='{}'||control?.paused!==true||control.owner_stopped!==true||control.max_autonomy!==false||
       rows.length!==1||rows[0].id!==missionFixtureId||rows[0].requested_by!=='mel-autonomy'||rows[0].status!==arm.status){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_MISSION_MUTATION_DENIED');return;
    }
    missionAuditArm=null;scopedMissionOperation='MISSION_LOCAL_WRITE';
   }
   if(scopedMissionOperation)traffic.operation_class=scopedMissionOperation;
   let revenueScope=revenueAuditEnv&&req.method==='GET'&&req.url==='/api/revenue/channels'?'REVENUE_LOCAL_VAULT_READ':null;
   if(req.method==='POST'&&path==='/api/revenue/channels'){
    let data=null;try{data=JSON.parse(body.toString('utf8'))}catch{}
    const canonical=x=>JSON.stringify(Object.entries(x||{}).sort(([a],[b])=>a.localeCompare(b)));
    if(!revenueAuditEnv||!revenueAuditArm||req.url!==path||canonical(data)!==canonical(revenueAuditArm)){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_REVENUE_WRITE_DENIED');return;
    }
    revenueAuditArm=null;revenueScope='REVENUE_LOCAL_VAULT_WRITE';
   }
   if(revenueScope)traffic.operation_class=revenueScope;
   const scopedShardOperation=shardAuditMode?localShardVaultOperation(req.method,req.url):null;
   if(scopedShardOperation)traffic.operation_class=scopedShardOperation;
   // One explicitly armed write to an exact fixture ID, never a real
   // device, lease authority, owner token or production binding.
   let authorityOperation=null;
   if(req.method==='POST'&&['/api/computer/v1/halt','/api/computer/v1/resume'].includes(path)){
    const arm=computerAuditAuthorityArm;let data=null;
    try{data=JSON.parse(body.toString('utf8'))}catch{}
    if(!computerAuditDB||!arm||req.url!==arm.path||!data||Object.keys(data).length!==1||data.computer_id!==arm.id||![computerAuditId,computerAuditSecondId].includes(arm.id)){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_PC_AUTHORITY_DENIED');return;
    }
    computerAuditAuthorityArm=null;authorityOperation='COMPUTER_LOCAL_AUTHORITY_WRITE';traffic.operation_class=authorityOperation;
   }
   const scopedComputerOperation=computerAuditDB?localComputerStatusOperation(req.method,req.url):null;
   if(scopedComputerOperation)traffic.operation_class=scopedComputerOperation;
   let scopedPairOperation=null;
   if(req.method==='POST'&&path==='/api/device/v1/pair-code'&&terminalAuditDB){
    if(!terminalPairAuditArmed||req.url!==path||body.toString('utf8')!=='{}'){
     requests.push({...traffic,status:403});res.writeHead(403);res.end('LOCAL_AUDIT_PAIR_CODE_DENIED');return;
    }
    terminalPairAuditArmed=false;scopedPairOperation='TERMINAL_LOCAL_PAIR_CODE_WRITE';traffic.operation_class=scopedPairOperation;
   }
   const scopedTerminalOperation=terminalAuditDB?localTerminalOperation(req.method,req.url):null;
   if(scopedTerminalOperation)traffic.operation_class=scopedTerminalOperation;
   const scopedMemoryOperation=memoryAuditActive?(localMemoryArchiveOperation(req.method,req.url,body)||(memoryPortableAuditActive?localMemoryPortableOperation(req.method,req.url):null)):chatArchiveAuditActive?localChatArchiveOperation(req.method,req.url):null;
   if(scopedMemoryOperation){
    const exceeds=scopedMemoryOperation==='ARCHIVE_LOCAL_FIXTURE_WRITE'?++memoryAuditImportCount>1:
     scopedMemoryOperation==='ARCHIVE_LOCAL_BACKFILL_WRITE'?++memoryAuditBackfillCount>2:false;
    if(exceeds){requests.push({...traffic,status:409});res.writeHead(409);res.end('LOCAL_AUDIT_WRITE_LIMIT');return;}
    traffic.operation_class=scopedMemoryOperation;
   }
   const request=new Request(url,{method:req.method,headers:req.headers,...(body.length?{body}:{})});
   const roadmapSnapshotRead=req.method==='GET'&&req.url===roadmapSnapshotURL;
   const result=isAuditAvatarRequest(request)
    ? await env.ASSETS.fetch(request)
    : await worker.fetch(request,roadmapSnapshotRead?{...env,DB:roadmapAuditDB}:revenueScope?revenueAuditEnv:scopedMissionOperation?{...env,DB:missionAuditDB,MEL_AUTONOMY_ENGINE:'MAX3_ONLY'}:scopedActivityOperation?{...env,DB:activityAuditDB}:scopedPauseOperation?{...env,DB:pauseAuditDB}:scopedWatchOperation?{...env,DB:watchAuditDB}:scopedShardOperation?{...env,MEL_SHARDVAULT_ENABLED:shardAuditMode==='missing'?'true':'false'}:authorityOperation?{...env,DB:computerAuditDB,COMPANION_MISSION_LEASE_ENFORCEMENT:'true'}:scopedComputerOperation?{...env,DB:computerAuditDB}:(scopedTerminalOperation||scopedPairOperation)?{...env,DB:terminalAuditDB}:scopedMemoryOperation?{...env,DB:memoryAuditDB}:env,{waitUntil(p){p.catch(()=>{});}});
   if(revenueScope==='REVENUE_LOCAL_VAULT_WRITE'){
    const d=await result.clone().json(),c=d.channels;
    const leaked=Object.values(revenueAuditFixtures).some(f=>JSON.stringify(d).includes(f.api_key||f.app_password));
    revenueAuditReplies.push({status:result.status,ok:d.ok,code:d.code,devto:c?.devto,bluesky:c?.bluesky,handleMatches:c?.bluesky_handle===revenueAuditFixtures.bluesky.handle,leaked});
   }
   if(scopedMissionOperation==='MISSION_LOCAL_WRITE'){
    const d=await result.clone().json();missionAuditReplies.push({status:result.status,ok:d.ok,code:d.code,tick:d.tick,state:d.state?.recent_activity?.find(j=>j.id===missionFixtureId)});
   }
   if(scopedActivityOperation==='ACTIVITY_LOCAL_RESET_WRITE'){
    const d=await result.clone().json();activityAuditReplies.push({status:result.status,ok:d.ok,reset:d.reset,epoch:d.activity?.activity_list_epoch,jobIds:d.activity?.jobs?.map(j=>j.id)});
   }
   if(scopedPauseOperation==='AUTONOMY_LOCAL_PAUSE_WRITE'){
    const d=await result.clone().json(),c=d.control;
    pauseAuditReplies.push({status:result.status,ok:d.ok,paused:c?.paused,max:c?.max_autonomy,ownerStopped:c?.owner_stopped,
     source:c?.source,reason:c?.reason,updated_at:c?.updated_at,owner_control_version:c?.owner_control_version});
   }
   if(scopedWatchOperation==='WATCH_LOCAL_READ'&&result.status===200)watchAuditReads.push(await result.clone().json());
   if(scopedWatchOperation==='WATCH_LOCAL_APPROVAL_WRITE'){
    const d=await result.clone().json();
    watchAuditDecisions.push({status:result.status,ok:d.ok,action:d.action,fingerprint:d.fingerprint,decision:d.owner_decision?.status,
     deferred:d.handoff_deferred,handoff:d.handoff??null,activation:d.production_activation_allowed});
   }
   if(scopedShardOperation&&result.status===200)shardAuditReads.push(await result.clone().json());
   if(authorityOperation)computerAuditAuthorityReplies.push({path,status:result.status,data:await result.clone().json()});
   if(scopedComputerOperation&&result.status===200)computerAuditReads.push(await result.clone().json());
   if(scopedTerminalOperation&&result.status===200)terminalReads.push(await result.clone().json());
   if(scopedPairOperation&&result.status===200){
    const data=await result.clone().json();
    terminalPairReceipts.push({ok:data.ok===true,format:typeof data.code==='string'&&/^[A-HJ-NP-Z2-9]{8}$/.test(data.code),
     hash:createHash('sha256').update(String(data.code)).digest('hex'),expires_at:data.expires_at,ttl_seconds:data.ttl_seconds});
   }
   if(diagnosticCapture&&req.method==='GET'&&[roadmapSnapshotURL,'/api/gen2/capabilities?refresh=1'].includes(req.url)&&result.status===200){
    const data=await result.clone().json();
    diagnosticReads.push({path:req.url,status:result.status,summary:data.summary??null,capabilities:Array.isArray(data.capabilities)?data.capabilities.map(x=>({id:x.id,enabled:x.enabled,health:x.health})):null,ok:data.ok});
   }
   requests.push({...traffic,status:result.status});
   res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
  }catch(error){requests.push({...traffic,status:500,error:String(error.code||error.name)});res.writeHead(500);res.end('LOCAL_AUDIT_REQUEST_FAILED');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=spawn(process.env.MEL_TEST_BROWSER_PATH||'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--disable-background-networking','--disable-component-update','--remote-debugging-port=0','--user-data-dir='+join(directory,'profile'),'about:blank'],{stdio:['ignore','ignore','pipe']});
 // Never print raw Chrome stderr: it may contain local URLs or sensitive data.
 // Fail promptly when the child cannot start, instead of reporting a misleading timeout.
 browser.stderr.resume();
 let browserFailure=null;
 browser.on('error',error=>{browserFailure={code:'CHROMIUM_SPAWN_FAILED',cause:typeof error?.code==='string'?error.code:'UNKNOWN'};});
 browser.on('exit',(code,signal)=>{browserFailure||={code:'CHROMIUM_EARLY_EXIT',
   exit_code:Number.isInteger(code)?code:null,signal:['SIGTERM','SIGKILL','SIGABRT','SIGSEGV'].includes(signal)?signal:null};});
 let port;const started=Date.now();
 while(!port&&Date.now()-started<30000){
  try{port=Number((await readFile(join(directory,'profile','DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{}
  if(!port&&browserFailure)break;
  if(!port)await new Promise(r=>setTimeout(r,100));
 }
 if(!port){
  const evidence=browserFailure||{code:'CHROMIUM_START_TIMEOUT'};
  await writeFile(join(output,'browser-startup.json'),JSON.stringify({status:'FAILED',...evidence}));
  throw new Error(evidence.code);
 }
 await writeFile(join(output,'browser-startup.json'),JSON.stringify({status:'STARTED',debug_port_available:true}));
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('LOCAL_AUDIT_INVALID_DEVTOOLS_PORT');
 const page=await(await devtoolsFetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT',redirect:'error'})).json();
 ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
 let serial=0;const pending=new Map(),chooserEvents=[],dialogEvents=[];
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++serial,timeout=setTimeout(()=>{pending.delete(id);reject(new Error('CDP_TIMEOUT:'+method));},15000);pending.set(id,{resolve:r=>{clearTimeout(timeout);resolve(r)},reject:e=>{clearTimeout(timeout);reject(e)}});ws.send(JSON.stringify({id,method,params}));});
 ws.addEventListener('message',event=>{const m=JSON.parse(event.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}else if(m.method==='Fetch.authRequired')send('Fetch.continueWithAuth',{requestId:m.params.requestId,authChallengeResponse:{response:'ProvideCredentials',username:env.MELITURGOS_USER,password:env.MELITURGOS_PASSWORD}}).catch(()=>{});else if(m.method==='Fetch.requestPaused'){const u=new URL(m.params.request.url);if(u.origin==='http://127.0.0.1:'+server.address().port)send('Fetch.continueRequest',{requestId:m.params.requestId}).catch(()=>{});else send('Fetch.failRequest',{requestId:m.params.requestId,errorReason:'BlockedByClient'}).catch(()=>{});}else if(m.method==='Page.javascriptDialogOpening')dialogEvents.push(m.params);else if(m.method==='Page.fileChooserOpened')chooserEvents.push(m.params);else if(m.method==='Runtime.exceptionThrown')errors.push({page:currentPage,text:m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text});});
 let currentPage='';
 const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const pointerClick=async selector=>{
  const settle=selector==='#nav button[data-view="memory"]'||selector==='[data-panel=memory] a[href="/shardvault"]'||
    selector==='#melCodeAutoContinue'||selector==='#melCodeAutoLabel'||selector==='#melRoleCode';
  const point=await evaluate(`(async()=>{
   const selector=${JSON.stringify(selector)},hit=${pointerHitPoint.toString()};
   let previous=null;
   for(let frame=0;frame<${settle?24:1};frame++){
    const e=document.querySelector(selector);
    if(e&&(!frame||!previous))e.scrollIntoView({block:'center',inline:'nearest'});
    const point=hit(e,document,innerWidth,innerHeight);
    if(!${settle}||(point&&previous&&point.x===previous.x&&point.y===previous.y))return point;
    previous=point;
    await new Promise(resolve=>requestAnimationFrame(resolve));
   }
   return null;
  })()`);
  if(!point)return false;
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});return true;
 };

 const confirmPointer=async(selector,accept,expectedText='Rien n’est effacé de la base.')=>{
  const start=dialogEvents.length;
  const click=pointerClick(selector);
  try{
   for(let i=0;i<100&&dialogEvents.length===start;i++)await pause(50);
   const dialog=dialogEvents[start];
   if(!dialog)return {clicked:await click,confirmed:false};
   const expected=dialog.type==='confirm'&&dialog.message.includes(expectedText);
   await send('Page.handleJavaScriptDialog',{accept:expected&&accept});
   return {clicked:await click,confirmed:expected};
  }finally{if(dialogEvents.length>start+1)throw Error('UNEXPECTED_MULTIPLE_ACTIVITY_DIALOGS');}
 };
 await send('Runtime.enable');await send('Page.enable');await send('Fetch.enable',{handleAuthRequests:true});
 // Measure Fides in the clean browser before Normal and Professor register
 // their service worker. Keep the zero-request assertion for every click.
 for(const path of ['/fides','/','/professor','/revenus','/veille','/shardvault','/about','/privacy','/public/wordpress-chat']){
  currentPage=path;await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await navigateAuditDocument({send,evaluate,pause},'http://127.0.0.1:'+server.address().port+path);
  await pause(350);
  if(path==='/'||path==='/professor'){
   const selector=path==='/'?'#melAvatarImage':'#melModeSwitcher img';
   const portrait=await evaluate(`(async()=>{const img=document.querySelector(${JSON.stringify(selector)});if(!img)return {loaded:false,reason:'image missing'};try{await Promise.race([img.decode(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('decode timeout')),3000))]);return {loaded:img.complete&&img.naturalWidth>0&&img.naturalHeight>0,width:img.naturalWidth,height:img.naturalHeight};}catch{return {loaded:false,reason:'image decode failed'};}})()`);
   record(path,'avatar:static-image','decode local portrait','Portrait decoded with nonzero dimensions',JSON.stringify(portrait),portrait.loaded?'PASS':'FAIL','browser-results.json');
  }
  const snapshot=await evaluate(`(()=>({title:document.title,bodyLength:document.body.textContent.trim().length,heading:document.querySelector('h1,h2')?.textContent,controls:[...document.querySelectorAll('button,a[href],input,textarea,select,[role="button"]')].map((e,i)=>({index:i,id:e.id,name:e.name||null,formId:e.form?.id||null,tag:e.tagName,label:(e.getAttribute('aria-label')||Array.from(e.labels||[]).map(label=>label.textContent.trim()).join(' ')||e.textContent||e.getAttribute('placeholder')||e.name||'').trim().slice(0,160),type:e.type||null,href:e.getAttribute('href'),linkScope:e.tagName==='A'?(e.closest('.mel-mode-menu')?'desktop-mode':e.matches('#mobileMoreMenu .mobile-mode-link')?'mobile-mode':e.matches('#nav a')?'primary-nav':e.matches('a.home')?'home':e.matches('a.canonical-watch-link')?'desktop-watch':e.matches('a.mobile-watch-link')?'mobile-watch':e.matches('[data-panel=memory] a[href="/shardvault"]')?'memory-shardvault':null):null,view:e.dataset.view||null,directNav:e.matches('#nav button[data-view]'),secondaryNav:e.matches('#mobileMoreMenu button[data-jump]'),secondaryMode:e.matches('#mobileMoreMenu button[data-open-mode]')?e.dataset.openMode:null,overviewJump:e.matches('[data-panel=overview] button[data-jump]')?e.dataset.jump:null,chatChannel:e.matches('#chatChannelFilter button[data-chat-channel]')?e.dataset.chatChannel:null,panel:e.closest('[data-panel]')?.dataset.panel||null,disabled:e.disabled===true,visible:!!e.getClientRects().length,accessibleName:!!(e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.textContent?.trim()||e.labels?.length||e.title)}))}))()`);
  if(path==='/revenus'){
   const masked=await evaluate(`['api_key','app_password'].every(name=>document.querySelector('input[name="'+name+'"]').type==='password')`);
   record(path,'provider credentials','inspect browser input types','API key and app password masked',masked,masked?'PASS':'FAIL','browser-results.json');
  }
  inventories.push({page:path,...snapshot});
  for(const c of snapshot.controls.filter(c=>!c.accessibleName&&['INPUT','SELECT','TEXTAREA','BUTTON'].includes(c.tag)))record(path,c.id||c.tag+'['+c.index+']','accessible name','Programmatic label available','Missing accessible name','FAIL','inventory.json');record(path,'page','navigate','HTML rendered by production entrypoint',snapshot.heading||snapshot.title,snapshot.title&&snapshot.bodyLength>30&&requests.some(r=>r.path===path&&r.method==='GET'&&r.status===200)?'PASS':'FAIL','inventory.json');
  for(const c of snapshot.controls)record(path,c.id||c.tag+'['+c.index+'] '+c.label,'inventory / functional execution','Function and durable outcome verified',c.disabled?'Disabled; live prerequisites unverified':'Requires functional scenario and live prerequisites','BLOCKED','inventory.json');
  // Only a control with an observed local effect can replace its inventory
  // placeholder. Never certify a live/durable command from a UI-only test.
  const linkLocalReceipt=(control,passed,expected,obtained)=>{
   if(!control||!passed)return;
   const name=control.id||control.tag+'['+control.index+'] '+control.label;
   const row=matrix.find(r=>r.page===path&&r.element===name&&r.action==='inventory / functional execution');
   if(!row)throw Error('UI_LOCAL_RECEIPT_INVENTORY_MISSING');
   Object.assign(row,{action:'local browser interaction only',expected,obtained,status:'PASS',proof:'browser-results.json'});
  };

  // The disposable device registry is bound only to the exact read routes.
  // Synthetic heartbeat records qualify rendering and read behavior, not hardware.
  const checkComputerRefresh=async id=>{
   const work=id==='workRefresh', prefix=work?'workComputer':'computer', observations=[];
   await pause(450);
   const start=navigationTraffic.length,completed=requests.length;
   computerAuditDB=sqliteD1();
   try{
    await migrate(computerAuditDB);
    const rows=async()=>JSON.stringify({
     devices:(await computerAuditDB.prepare('SELECT * FROM computer_devices ORDER BY id').all()).results,
     commands:(await computerAuditDB.prepare('SELECT * FROM computer_commands ORDER BY id').all()).results});
    const now=Date.now();
    const meta=direct=>JSON.stringify({remote_access_enabled:true,engine_heartbeat_at:now-500,...(direct?{engine_direct_heartbeat_at:now-500}:{})});
    await computerAuditDB.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
     .bind(computerAuditId,'synthetic-audit-hash','Local audit fixture','windows','[]','[]',0,now-1000,now-500,meta(true)).run();
    for(const direct of [true,false]){
     if(!direct)await computerAuditDB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(meta(false),computerAuditId).run();
     const before=await rows(), readStart=computerAuditReads.length;
     const clicked=await pointerClick('#'+id);
     for(let i=0;i<100;i++){if(computerAuditReads.length>readStart)break;await pause(50)}
     await pause(150);
     const received=computerAuditReads.slice(readStart);
     const rendered=await evaluate(`(()=>({state:document.querySelector('#${prefix}State').textContent,selected:document.querySelector('#${prefix}Select').value,screen:document.querySelector('#${prefix}Screen').style.display,view:${work?"document.querySelector('#workComputerView').getAttribute('aria-disabled')":"null"},bridge:${work?"document.querySelector('#bridgeState').textContent":"null"}}))()`);
     const expected=direct?(work?'CONNECTÉ':'CONTRÔLE PC PRÊT'):'MOTEUR NON CONFIRMÉ';
     const exact=received.length===1&&received[0]?.ok===true&&received[0]?.devices?.length===1&&received[0].devices[0].id===computerAuditId&&
      Boolean(received[0].devices[0].metadata?.engine_direct_heartbeat_at)===direct&&rendered.state===expected&&rendered.selected===computerAuditId&&
      (!work||(rendered.view===String(!direct)&&rendered.bridge==='Préflight disponible'));
     observations.push({direct,clicked,exact,unchanged:before===await rows(),rendered});
    }
   }finally{computerAuditDB.close();computerAuditDB=null;}
   const failStart=requests.length,failedClick=await pointerClick('#'+id);
   for(let i=0;i<100;i++){if(requests.slice(failStart).some(r=>r.path==='/api/computer/v1/status'))break;await pause(50)}
   // Receipt of HTTP 503 can precede the DOM invalidation on a busy runner.
   let failureObserved=false;
   for(let retry=0;retry<60&&!failureObserved;retry++){
    await pause(50);
    failureObserved=await evaluate(`(()=>document.querySelector('#${prefix}State').textContent==='INDISPONIBLE'&&document.querySelector('#${prefix}Select').value===''&&document.querySelector('#${prefix}Screen').style.display==='none'${work?"&&document.querySelector('#workComputerView').getAttribute('aria-disabled')==='true'&&!document.querySelector('#workComputerControlConsent').checked":""})()`);
   }
   const statuses=requests.slice(completed).filter(r=>r.path==='/api/computer/v1/status').map(r=>r.status);
   const traffic=navigationTraffic.slice(start),risk=traffic.filter(r=>r.method!=='GET'||!['HTTP_READ','COMPUTER_LOCAL_STATUS_READ'].includes(r.operation_class)).length;
   const control=snapshot.controls.find(c=>c.id===id&&c.tag==='BUTTON'&&!c.disabled&&c.panel===(work?'multi':'computer'));
   const passed=Boolean(control&&observations.length===2&&observations.every(o=>o.clicked&&o.exact&&o.unchanged)&&failedClick&&failureObserved&&risk===0&&statuses.length===3&&statuses[0]===200&&statuses[1]===200&&statuses[2]>=400);
   const evidence=JSON.stringify({observations,failedClick,failureObserved,statuses,risk});
   record(path,'companion:refresh:'+id,'real pointer, scoped authenticated SQLite status GET','Direct engine proof required; missing DB clears stale status; no command or row mutation',evidence,passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(control,passed,'Actual local status refresh; synthetic heartbeat fixture, no physical Companion certified',evidence);
  };

  const checkComputerAuthority=async(work)=>{
   const now=Date.now(),prefix=work?'workComputer':'computer',haltId=work?'workComputerStop':'computerHalt';
   const db=computerAuditDB;
   for(const path of ['0020_companion_proposal_queue.sql','0021_companion_mission_leases.sql']){
    const sql=await readFile(new URL('../migrations/'+path,import.meta.url),'utf8');
    for(const stmt of sql.replace(/^--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
   }
   const meta=JSON.stringify({remote_access_enabled:true,engine_heartbeat_at:now-500,engine_direct_heartbeat_at:now-500});
   await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(computerAuditSecondId,'synthetic-audit-hash',computerAuditSecondId,'windows','[]','[]',1,now-1500,now-1000,meta).run();
   for(const [command,target,status] of [['audit-pending',computerAuditId,'PENDING'],['audit-running',computerAuditId,'RUNNING'],['audit-other',computerAuditSecondId,'FAILED']])
    await db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)').bind(command,target,'synthetic-audit-session','{}',status,now-1000).run();
   await db.prepare('INSERT INTO computer_signed_proposals(nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES(?,?,?,?,?,?,?)').bind('local-audit-nonce',computerAuditId,'synthetic','{}',now-1000,now+30000,'PENDING').run();
   await db.prepare('INSERT INTO companion_mission_leases(lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind('local-audit-lease-001',computerAuditId,'local-audit-mission','a'.repeat(64),'ACTIVE',now-1000,now+30000,now-500,now-1000,now-500).run();
   const state=async()=>({devices:(await db.prepare('SELECT id,halted FROM computer_devices ORDER BY id').all()).results,commands:(await db.prepare('SELECT id,status,error_code FROM computer_commands ORDER BY id').all()).results,lease:(await db.prepare('SELECT state FROM companion_mission_leases').first())?.state,proposal:(await db.prepare('SELECT status FROM computer_signed_proposals WHERE nonce=?').bind('local-audit-nonce').first())?.status});
   const readUI=()=>evaluate(`(()=>({selected:document.querySelector('#${prefix}Select').value,state:document.querySelector('#${prefix}State').textContent,screen:document.querySelector('#${prefix}Screen').style.display,message:document.querySelector('${work?"#workComputerControlOut":"#computerOut"}').textContent}))()`);
   const hit=async(controlId,operation,target)=>{
    const start=navigationTraffic.length,completed=requests.length,r0=computerAuditAuthorityReplies.length;
    computerAuditAuthorityArm={path:'/api/computer/v1/'+operation,id:target};
    const clicked=await pointerClick('#'+controlId);
    for(let i=0;i<100;i++){if(computerAuditAuthorityReplies.length>r0&&requests.slice(completed).some(x=>x.path==='/api/computer/v1/status'))break;await pause(50)}
    await pause(150);computerAuditAuthorityArm=null;
    const replies=computerAuditAuthorityReplies.slice(r0);
    const traffic=navigationTraffic.slice(start),risk=traffic.filter(r=>!['HTTP_READ','COMPUTER_LOCAL_STATUS_READ','COMPUTER_LOCAL_AUTHORITY_WRITE'].includes(r.operation_class)||r.method!=='GET'&&r.operation_class!=='COMPUTER_LOCAL_AUTHORITY_WRITE').length;
    const writes=traffic.filter(r=>r.operation_class==='COMPUTER_LOCAL_AUTHORITY_WRITE').length;
    return {clicked,risk,writes,replies:replies.map(x=>({status:x.status,ok:x.data?.ok,code:x.data?.code,id:x.data?.computer?.id,halted:x.data?.computer?.halted,cancelled_pending:x.data?.cancelled_pending,cancelled_running:x.data?.cancelled_running})),db:await state(),ui:await readUI()};
   };
   const halt=await hit(haltId,'halt',computerAuditId);
   const r=halt.replies[0], halted=halt.clicked&&halt.risk===0&&halt.writes===1&&halt.replies.length===1&&r.status===200&&r.ok===true&&r.id===computerAuditId&&r.halted===true&&r.cancelled_pending===1&&r.cancelled_running===1&&halt.db.lease==='RELEASING'&&halt.db.proposal==='REVOKED'&&halt.db.devices.every(x=>x.halted===1)&&halt.db.commands.filter(x=>x.id!=='audit-other').every(x=>x.status==='FAILED'&&x.error_code==='OWNER_HALT_ACTIVE')&&halt.db.commands.find(x=>x.id==='audit-other')?.error_code===null&&halt.ui.selected===computerAuditId&&halt.ui.state===(work?'ARRÊTÉ':'CONTRÔLE ARRÊTÉ')&&halt.ui.screen==='none'&&halt.ui.message.includes(work?'ARRÊT CONFIRMÉ CÔTÉ SERVEUR':'HALT confirmé côté serveur');
   const control=snapshot.controls.find(c=>c.id===haltId&&c.tag==='BUTTON'&&!c.disabled&&c.panel===(work?'multi':'computer'));
   const haltEvidence=JSON.stringify(halt);
   record(path,'companion:authority:'+haltId,'real pointer, scoped real authenticated STOP','Synthetic pending/running cancelled, proposal revoked, lease quarantined, no device execution',haltEvidence,halted&&control?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(control,halted,'STOP server-side on isolated SQL fixture; physical STOP not certified',haltEvidence);
   if(work)return;
   const locked=await hit('computerResume','resume',computerAuditId);
   const denied=locked.clicked&&locked.risk===0&&locked.writes===1&&locked.replies.length===1&&locked.replies[0].status===409&&locked.replies[0].code==='COMPANION_MISSION_RESUME_LEASE_LOCKED'&&JSON.stringify(locked.db)===JSON.stringify(halt.db)&&locked.ui.state==='CONTRÔLE ARRÊTÉ'&&locked.ui.message.includes('Reprise non confirmée');
   const selectionStart=navigationTraffic.length,selectionReadStart=computerAuditReads.length;
   const focused=await evaluate(`(()=>{const e=document.querySelector('#computerSelect');e.focus();return {focused:document.activeElement===e&&!e.disabled,from:e.selectedIndex,to:[...e.options].findIndex(x=>x.value===${JSON.stringify(computerAuditSecondId)})}})()`);
   const next=focused.focused&&focused.to>=0&&Math.abs(focused.from-focused.to)===1;
   if(next){const up=focused.to<focused.from,key=up?'ArrowUp':'ArrowDown',code=up?38:40;await send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code});await send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code})}
   for(let i=0;i<100;i++){if(computerAuditReads.length>selectionReadStart)break;await pause(50)}
   await pause(150);
   const preResume=await readUI(),selectionReads=computerAuditReads.slice(selectionReadStart);
   const selectionExact=next&&preResume.selected===computerAuditSecondId&&preResume.state==='CONTRÔLE ARRÊTÉ'&&selectionReads.length===1&&selectionReads[0].selected_id===computerAuditSecondId&&navigationTraffic.slice(selectionStart).every(x=>x.method==='GET'&&['HTTP_READ','COMPUTER_LOCAL_STATUS_READ'].includes(x.operation_class));
   // Never dispatch when the real selected fixture is not the expected one.
   const resume=selectionExact?await hit('computerResume','resume',computerAuditSecondId):{clicked:false,risk:0,writes:0,replies:[]};
   const rr=resume.replies[0],resumed=selectionExact&&resume.clicked&&resume.risk===0&&resume.writes===1&&resume.replies.length===1&&rr.status===200&&rr.ok===true&&rr.id===computerAuditSecondId&&rr.halted===false&&resume.db.devices.find(x=>x.id===computerAuditId)?.halted===1&&resume.db.devices.find(x=>x.id===computerAuditSecondId)?.halted===0&&JSON.stringify(resume.db.commands)===JSON.stringify(halt.db.commands)&&resume.db.lease==='RELEASING'&&resume.db.proposal==='REVOKED'&&resume.ui.selected===computerAuditSecondId&&resume.ui.state==='CONTRÔLE PC PRÊT'&&resume.ui.message.includes('Reprise confirmée côté serveur');
   const resumeControl=snapshot.controls.find(c=>c.id==='computerResume'&&c.tag==='BUTTON'&&!c.disabled&&c.panel==='computer');
   const evidence=JSON.stringify({locked,denied,preResume,selectionExact,resume,resumed});
   record(path,'companion:authority:computerResume','real pointer, isolated synthetic lease','Resume refused locked A; only explicit unlocked B resumes, prior work not revived',evidence,denied&&resumed&&resumeControl?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(resumeControl,denied&&resumed,'Server-side resume guard and isolated fixture only; no physical operation',evidence);
  };

  // Real keyboard selection, with a second synthetic registry device and
  // a disappearance between reads. No command, capture or physical consent.
  const checkComputerSelection=async(work)=>{
   const prefix=work?'workComputer':'computer', id=prefix+'Select', refresh=work?'workRefresh':'computerRefresh';
   await pause(450);computerAuditDB=sqliteD1();
   const start=navigationTraffic.length,completed=requests.length,observations=[];let selectionEnd,selectionCompleted;
   try{
    await migrate(computerAuditDB);
    const now=Date.now();
    const meta=JSON.stringify({remote_access_enabled:true,engine_heartbeat_at:now-500,engine_direct_heartbeat_at:now-500});
    for(const [device,seen] of [[computerAuditId,now-500],[computerAuditSecondId,now-1000]])
     await computerAuditDB.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(device,'synthetic-audit-hash',device,'windows','[]','[]',0,now-1500,seen,meta).run();
    const rows=async()=>JSON.stringify({devices:(await computerAuditDB.prepare('SELECT * FROM computer_devices ORDER BY id').all()).results,commands:(await computerAuditDB.prepare('SELECT * FROM computer_commands ORDER BY id').all()).results});
    const render=()=>evaluate(`(()=>({selected:document.querySelector('#${id}').value,state:document.querySelector('#${prefix}State').textContent,screen:document.querySelector('#${prefix}Screen').style.display,options:[...document.querySelector('#${id}').options].map(x=>x.value)}))()`);
    const read=async(action,expected,selectedId=null)=>{
     const before=await rows(), readStart=computerAuditReads.length;
     const acted=await action();
     for(let i=0;i<100;i++){if(computerAuditReads.length>readStart)break;await pause(50)}
     await pause(150);
     const received=computerAuditReads.slice(readStart),rendered=await render();
     const exact=received.length===1&&received[0]?.ok===true&&(!selectedId||received[0].selected_id===selectedId)&&rendered.selected===expected&&rendered.state===(expected?(work?'CONNECTÉ':'CONTRÔLE PC PRÊT'):'SÉLECTION REQUISE')&&rendered.screen==='none';
     observations.push({acted,expected,selectedId,exact,unchanged:before===await rows(),rendered});
    };
    const next=async()=>{
     const focused=await evaluate(`(()=>{const e=document.querySelector('#${id}');if(!e?.getClientRects().length||e.disabled)return false;e.focus();return document.activeElement===e})()`);
     if(!focused)return false;
     await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
     await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
     return true;
    };
    await read(()=>pointerClick('#'+refresh),'');
    await read(next,computerAuditId,computerAuditId);
    await read(next,computerAuditSecondId,computerAuditSecondId);
    await computerAuditDB.prepare('DELETE FROM computer_devices WHERE id=?').bind(computerAuditSecondId).run();
    await read(()=>pointerClick('#'+refresh),'',computerAuditSecondId);
    await read(next,computerAuditId,computerAuditId);
    selectionEnd=navigationTraffic.length;selectionCompleted=requests.length;
    if(work){
     const readState=()=>evaluate(`(()=>({checked:document.querySelector('#workComputerControlConsent').checked,consentDisabled:document.querySelector('#workComputerControlConsent').disabled,state:document.querySelector('#workComputerControlState').textContent,draft:document.querySelector('#workComputerControlText').value,key:document.querySelector('#workComputerControlKey').value,draftDisabled:document.querySelector('#workComputerControlText').disabled,keyDisabled:document.querySelector('#workComputerControlKey').disabled,sendDisabled:document.querySelector('#workComputerSendText').disabled&&document.querySelector('#workComputerSendKey').disabled,interpretDisabled:document.querySelector('#workComputerInterpretConsent').disabled,screen:document.querySelector('#workComputerScreen').style.display}))()`);
     const before=await rows(), readStart=computerAuditReads.length, consentStart=navigationTraffic.length,consentCompleted=requests.length;
     const initial=await readState();
     const on=await pointerClick('#workComputerControlConsent');
     for(let i=0;i<100;i++){if(computerAuditReads.length>readStart)break;await pause(50)}
     await pause(150);
     const armed=await readState(),received=computerAuditReads.slice(readStart);
     const draftStart=navigationTraffic.length;
     const clicked=await pointerClick('#workComputerControlText');
     const focused=clicked&&await evaluate("document.activeElement?.id==='workComputerControlText'&&!document.activeElement.disabled");
     if(focused)await send('Input.insertText',{text:'Local audit draft only'});
     const edited=await readState();
     if(focused){await evaluate("document.querySelector('#workComputerControlText').select()");await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8})}
     const restored=await readState();
     const keyFocus=await evaluate("(()=>{const e=document.querySelector('#workComputerControlKey');e.focus();return document.activeElement===e&&!e.disabled})()");
     if(keyFocus){await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40})}
     const keyChanged=await readState();
     if(keyFocus){await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowUp',code:'ArrowUp',windowsVirtualKeyCode:38});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowUp',code:'ArrowUp',windowsVirtualKeyCode:38})}
     const keyRestored=await readState();
     const draftTraffic=navigationTraffic.slice(draftStart).length;
     const off=await pointerClick('#workComputerControlConsent');await pause(100);
     const final=await readState();
     const statuses=requests.slice(consentCompleted).filter(r=>r.path==='/api/computer/v1/status').map(r=>r.status);
     const risk=navigationTraffic.slice(consentStart).filter(r=>r.method!=='GET'||!['HTTP_READ','COMPUTER_LOCAL_STATUS_READ'].includes(r.operation_class)).length;
     const gated=armed.checked&&armed.state==='CONSENTEMENT LOCAL · CAPTURE REQUISE'&&!armed.draftDisabled&&!armed.keyDisabled&&armed.sendDisabled&&armed.interpretDisabled&&armed.screen==='none';
     const safe=on&&off&&!initial.checked&&!initial.consentDisabled&&initial.draftDisabled&&initial.keyDisabled&&initial.sendDisabled&&gated&&!final.checked&&final.draftDisabled&&final.keyDisabled&&final.sendDisabled&&final.interpretDisabled&&final.state==='DÉSACTIVÉ'&&before===await rows()&&risk===0&&draftTraffic===0&&received.length===1&&received[0].selected_id===computerAuditId&&statuses.length===1&&statuses[0]===200;
     const draftOk=safe&&focused&&edited.draft==='Local audit draft only'&&edited.sendDisabled&&restored.draft===initial.draft;
     const keyOk=safe&&keyFocus&&keyChanged.key==='TAB'&&keyChanged.sendDisabled&&keyRestored.key===initial.key;
     for(const [controlId,tag,observed] of [['workComputerControlConsent','INPUT',safe],['workComputerControlText','TEXTAREA',draftOk],['workComputerControlKey','SELECT',keyOk]]){
      const control=snapshot.controls.find(c=>c.id===controlId&&c.tag===tag&&c.panel==='multi');
      const passed=Boolean(control&&observed);
      const evidence=JSON.stringify({on,off,initial,armed,edited,restored,keyChanged,keyRestored,final,statuses,risk,draftTraffic});
      record(path,'companion:local-consent:'+controlId,'real pointer or keyboard; scoped synthetic registry status GET','Local consent and reversible drafts, send stays disabled without capture, no command',evidence,passed?'PASS':'FAIL','browser-results.json');
      linkLocalReceipt(control,passed,'Local consent or draft only, no physical consent or command certified',evidence);
     }
    }
    await checkComputerAuthority(work);
   }finally{computerAuditAuthorityArm=null;computerAuditDB.close();computerAuditDB=null;}
   const statuses=requests.slice(completed,selectionCompleted).filter(r=>r.path==='/api/computer/v1/status').map(r=>r.status);
   const risk=navigationTraffic.slice(start,selectionEnd).filter(r=>r.method!=='GET'||!['HTTP_READ','COMPUTER_LOCAL_STATUS_READ'].includes(r.operation_class)).length;
   const control=snapshot.controls.find(c=>c.id===id&&c.tag==='SELECT'&&!c.disabled&&c.panel===(work?'multi':'computer'));
   const passed=Boolean(control&&observations.length===5&&observations.every(o=>o.acted&&o.exact&&o.unchanged)&&risk===0&&statuses.length===5&&statuses.every(x=>x===200));
   const evidence=JSON.stringify({observations,statuses,risk});
   record(path,'companion:selection:'+id,'real keyboard, exact authenticated SQLite status GET','Explicit selection, no fallback on disappearance, explicit reselection and no command',evidence,passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(control,passed,'Local exact device selection only; no physical control certified',evidence);
  };

  // Actual service reads under two fail-closed configurations with no storage,
  // secrets other than the synthetic audit login, or external provider.
  const checkShardVaultRefresh=async id=>{
   await pause(450);
   const start=navigationTraffic.length,completed=requests.length,observations=[];
   for(const [mode,status,label] of [['disabled','DISABLED','DÉSACTIVÉ'],['missing','CONFIG_MISSING','CONFIGURATION MANQUANTE']]){
    const before=shardAuditReads.length;let clicked=false;
    shardAuditMode=mode;
    try{
     clicked=await pointerClick('#'+id);
     for(let i=0;i<100;i++){if(shardAuditReads.length>before)break;await pause(50);}
     await pause(150);
     const received=shardAuditReads.slice(before);
     const view=await evaluate(id==='refresh'?
      "(()=>({label:document.querySelector('#summary .big')?.textContent,healthy:document.querySelectorAll('#summary .big')[1]?.textContent,external:document.querySelectorAll('#summary .big')[4]?.textContent,autonomy:document.querySelectorAll('#summary .big')[5]?.textContent,snapshot:document.querySelector('#snapshotInfo').textContent,raw:JSON.parse(document.querySelector('#raw').textContent)}))()":
      "(()=>({label:document.querySelector('#shardVaultState').textContent,out:document.querySelector('#shardVaultOut').textContent}))()");
     const real=received.length===1&&received[0].status===status&&received[0].ok===(mode==='disabled')&&received[0].enabled===(mode==='missing');
     const exact=real&&view.label===label&&(id==='refresh'?view.healthy==='—'&&view.external==='—'&&view.autonomy==='—'&&view.snapshot==='État du snapshot non vérifié.'&&view.raw?.status===status:view.out.includes('Cibles sélectionnées : —')&&view.out.includes('"selected_endpoints": null'));
     observations.push({status,clicked,exact,label:view.label});
    }finally{shardAuditMode=null;}
   }
   const receipt=localShardVaultReceipt({controls:snapshot.controls,id,observations,traffic:navigationTraffic.slice(start),completed:requests.slice(completed)});
   const evidence=JSON.stringify({observations,reads:receipt.reads,statuses:receipt.statuses,risk:receipt.risk});
   record(path,'shardvault:truthful-refresh:'+id,'real pointer and actual isolated Worker status','Disabled and missing configuration distinct; unknown counts, no command',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(receipt.control,receipt.passed,'Actual local status reads; no snapshot or external storage certified',evidence);
  };
  if(path==='/shardvault')await checkShardVaultRefresh('refresh');
  if(path==='/veille'){
   // Exact authenticated GET and explicitly armed synthetic owner decisions
   // on a disposable DB with STOP active. No research or Teacher handoff.
   let success=null,approval=null;
   watchAuditDB=sqliteD1();
   try{
    await migrate(watchAuditDB);const now=Date.now();
    const item={fingerprint:'capability:local-audit-watch',action:'REUSE_EXISTING',evidence_status:'SOURCED_OBSERVATION',
      best_match:{id:'web.research'},capability_hint:'local-audit-observation',observed_on:['local-fixture'],citations_count:1,sources:[{title:'Synthetic audit source',url:'https://example.invalid/audit'}]};
    const item2={...item,fingerprint:watchAuditIds[1],capability_hint:'local-audit-second-observation',action:'REVIEW_EXISTING'};
    await setAutonomyControl(watchAuditDB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
    for(const [id,value] of [['ecosystem-canonical',{run_count:7,last_run_at:now}],['ecosystem-discoveries-canonical',{items:[item,item2]}]])
     await watchAuditDB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)').bind(id,JSON.stringify(value),now).run();
    const rows=async()=>JSON.stringify({watch:(await watchAuditDB.prepare('SELECT * FROM capability_watch_state ORDER BY id').all()).results,jobs:(await watchAuditDB.prepare('SELECT * FROM dev_jobs').all()).results});
    const before=await rows(),start=navigationTraffic.length,completed=requests.length,readStart=watchAuditReads.length;
    const clicked=await pointerClick('#refresh');
    for(let i=0;i<100;i++){if(requests.slice(completed).some(r=>r.operation_class==='WATCH_LOCAL_READ')&&await evaluate("!document.querySelector('#refresh').disabled"))break;await pause(50)}
    const data=watchAuditReads.slice(readStart);
    const view=await evaluate("(()=>({targets:document.querySelector('#targetCount').textContent,runs:document.querySelector('#runCount').textContent,discoveries:document.querySelector('#discoveryCount').textContent,labels:[...document.querySelectorAll('#targets .target strong')].map(e=>e.textContent),proposal:document.querySelector('#proposals .proposal strong')?.textContent,buttons:document.querySelectorAll('#proposals [data-act]').length,ready:document.querySelector('#actionState').textContent==='Veille actualisée.'}))()");
    const exact=data.length===1&&data[0]?.ok===true&&data[0].state.run_count===7&&data[0].discoveries.items.length===2&&
     view.targets===String(data[0].catalog.targets.length)&&JSON.stringify(view.labels)===JSON.stringify(data[0].catalog.targets.map(t=>t.metadata?.label||t.id))&&view.runs==='7'&&view.discoveries==='2'&&view.proposal===item.capability_hint&&view.buttons===8&&view.ready;
    const unchanged=before===await rows();
    const traffic=navigationTraffic.slice(start),statuses=requests.slice(completed).filter(r=>r.operation_class==='WATCH_LOCAL_READ').map(r=>r.status);
    const risk=traffic.filter(r=>r.method!=='GET'||!['HTTP_READ','WATCH_LOCAL_READ'].includes(r.operation_class)).length;
    success={clicked,exact,unchanged,statuses,risk,passed:clicked&&exact&&unchanged&&risk===0&&statuses.length===1&&statuses[0]===200};
    // Approve only the exact two synthetic fingerprints, once each, after
    // observing the owner STOP in this same DB. The server verifies it again.
    const approvalStart=navigationTraffic.length,approvalCompleted=requests.length,decisionStart=watchAuditDecisions.length,egressBefore=blockedWorkerFetches;
    const stopBefore=await readAutonomyControl(watchAuditDB);
    const bridgeBefore=JSON.stringify((await watchAuditDB.prepare('SELECT * FROM dev_bridge_state ORDER BY bridge_id').all()).results);
    const runBefore=await watchAuditDB.prepare('SELECT state_json,updated_at FROM capability_watch_state WHERE id=?').bind('ecosystem-canonical').first();
    watchAuditApprovalArm=new Set(watchAuditIds);
    const approvalClicked=stopBefore.paused&&stopBefore.owner_stopped===true&&stopBefore.max_autonomy===false&&await pointerClick('#approveAll');
    for(let i=0;i<120;i++){
     if(watchAuditDecisions.length-decisionStart===2&&await evaluate("!document.querySelector('#approveAll').disabled&&document.querySelector('#actionState').textContent.includes('approbation(s) confirmée(s)')"))break;
     await pause(50);
    }
    const receipt=watchAuditDecisions.slice(decisionStart);
    const ledger=JSON.parse((await watchAuditDB.prepare('SELECT state_json FROM capability_watch_state WHERE id=?').bind('ecosystem-discoveries-canonical').first()).state_json);
    const stopAfter=await readAutonomyControl(watchAuditDB);
    const stopUnchanged=stopAfter.paused===true&&stopAfter.owner_stopped===true&&stopAfter.max_autonomy===false&&stopBefore.updated_at===stopAfter.updated_at&&
      bridgeBefore===JSON.stringify((await watchAuditDB.prepare('SELECT * FROM dev_bridge_state ORDER BY bridge_id').all()).results);
    const jobs=(await watchAuditDB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n;
    const watchUnchanged=JSON.stringify(runBefore)===JSON.stringify(await watchAuditDB.prepare('SELECT state_json,updated_at FROM capability_watch_state WHERE id=?').bind('ecosystem-canonical').first());
    const exactDecisions=receipt.length===2&&JSON.stringify(receipt.map(r=>r.fingerprint).sort())===JSON.stringify([...watchAuditIds].sort())&&receipt.every(r=>r.status===200&&r.ok===true&&r.action==='APPROVE'&&r.decision==='APPROVED'&&r.deferred==='AUTONOMY_PAUSED'&&r.handoff===null&&r.activation===false)&&
      ledger.items.length===2&&ledger.items.every(x=>watchAuditIds.includes(x.fingerprint)&&x.owner_decision?.status==='APPROVED'&&!x.handoff);
    const rendered=await evaluate("(()=>({status:document.querySelector('#actionState').textContent,tags:[...document.querySelectorAll('#proposals .proposal .tag')].map(e=>e.textContent)}))()");
    const exactUI=rendered.status.includes('2 approbation(s) confirmée(s)')&&rendered.status.includes('0 transmission(s) Teacher confirmée(s)')&&rendered.status.includes('2 transmission(s) différée(s)')&&rendered.tags.length===2&&rendered.tags.every(x=>x==='APPROVED');
    const approvalTraffic=navigationTraffic.slice(approvalStart),writeStatuses=requests.slice(approvalCompleted).filter(r=>r.operation_class==='WATCH_LOCAL_APPROVAL_WRITE').map(r=>r.status);
    const approvalRisk=approvalTraffic.filter(r=>!((r.method==='GET'&&['WATCH_LOCAL_READ','HTTP_READ'].includes(r.operation_class))||(r.method==='POST'&&r.operation_class==='WATCH_LOCAL_APPROVAL_WRITE'))).length;
    const noEgress=blockedWorkerFetches===egressBefore,armExhausted=watchAuditApprovalArm.size===0;
    approval={clicked:approvalClicked,exactDecisions,exactUI,stopUnchanged,jobs,watchUnchanged,writeStatuses,risk:approvalRisk,noEgress,armExhausted};
    approval.passed=approvalClicked&&exactDecisions&&exactUI&&stopUnchanged&&jobs===0&&watchUnchanged&&writeStatuses.length===2&&writeStatuses.every(x=>x===200)&&approvalRisk===0&&noEgress&&armExhausted;
    const approvalControl=snapshot.controls.filter(c=>c.id==='approveAll'&&c.tag==='BUTTON');
    record(path,'watch:bulk-owner-decision-stop','real pointer, two exact authenticated SQL decisions with owner STOP','APPROVED receipts and durable rows, zero Teacher transmissions and jobs, STOP unchanged',JSON.stringify(approval),approval.passed&&approvalControl.length===1?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(approvalControl[0],approval.passed&&approvalControl.length===1,'Actual isolated owner approval under STOP only; no Teacher transmission or release certified',JSON.stringify(approval));
   }finally{watchAuditApprovalArm=null;watchAuditDB.close();watchAuditDB=null;}
   const start=navigationTraffic.length,completed=requests.length;
   const clicked=await pointerClick('#refresh');
   for(let i=0;i<100;i++){if(requests.slice(completed).some(r=>r.path==='/api/mel/capability-watch')&&await evaluate("!document.querySelector('#refresh').disabled"))break;await pause(50)}
   const cleared=await evaluate("['targetCount','runCount','discoveryCount'].every(id=>document.getElementById(id).textContent==='—')&&!document.querySelector('#targets .target,#proposals .proposal,#proposals [data-act]')&&document.querySelector('#approveAll').disabled&&document.querySelector('#actionState').textContent.startsWith('Erreur :')");
   const statuses=requests.slice(completed).filter(r=>r.path==='/api/mel/capability-watch').map(r=>r.status);
   const risk=navigationTraffic.slice(start).filter(r=>r.method!=='GET'||r.operation_class!=='HTTP_READ').length;
   const control=snapshot.controls.filter(c=>c.id==='refresh'&&c.tag==='BUTTON');
   const passed=control.length===1&&success?.passed&&clicked&&cleared&&risk===0&&statuses.length===1&&statuses[0]===503;
   const evidence=JSON.stringify({success,failure:{clicked,cleared,statuses,risk}});
   record(path,'watch:verified-refresh','real pointer, scoped authenticated SQLite GET then unavailable DB','Exact catalog and persisted synthetic observation; unchanged rows; stale proposals cleared on failure',evidence,passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(control[0],passed,'Real isolated read only; research and proposals not executed',evidence);
  }


  const checkComputePreference=async()=>{
   const adapter=path==='/'?'#uncensored':'#chatLoraMode';
   const readState=()=>evaluate(`(()=>{const box=document.querySelector('#melLocalChat'),adapter=document.querySelector('${adapter}'),hint=document.querySelector('#melLocalChatHint');return {
    checked:box.checked,disabled:box.disabled,visible:box.getClientRects().length>0,adapterPressed:adapter.getAttribute('aria-pressed'),
    adapterDisabled:adapter.disabled,hintHidden:hint.hidden,saved:sessionStorage.getItem('mel.tab.localChat')};})()`);
   const first=await readState(),start=navigationTraffic.length;
   const initial=first.checked===false&&first.disabled===false&&first.visible===true&&first.adapterPressed==='false'&&
    first.adapterDisabled===false&&first.hintHidden===true&&(first.saved===null||first.saved==='0');
   const clicked=initial&&await pointerClick(adapter);
   const armed=await readState();
   const adapterSelected=clicked&&armed.adapterPressed==='true'&&!armed.checked&&!armed.adapterDisabled;
   const localClicked=adapterSelected&&await pointerClick('#melLocalChat');
   const selected=await readState();
   const localSelected=localClicked&&selected.checked===true&&selected.saved==='1'&&selected.hintHidden===false&&
    selected.adapterPressed==='false'&&selected.adapterDisabled===true;
   // Restore by real pointer; no send, no change of server-side authority.
   const offClicked=selected.checked&&await pointerClick('#melLocalChat');
   const off=await readState();
   if(first.saved===null&&off.saved==='0')await evaluate("sessionStorage.removeItem('mel.tab.localChat')");
   const final=await readState();
   const restored=offClicked&&off.saved==='0'&&JSON.stringify(final)===JSON.stringify(first);
   const receipt=computePreferenceReceipt({path,controls:snapshot.controls,initial,adapterSelected,localSelected,restored,
    traffic:navigationTraffic.slice(start)});
   const evidence=JSON.stringify({initial,adapterSelected,localSelected,restored,first,armed,selected,off,final,commandRisk:receipt.commandRisk});
   record(path,'chat:local-compute-preference','real pointer selection then restoration','PC-only hint and tab preference toggle, disables conflicting adapter, no operational request',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(receipt.control,receipt.passed,'Local compute tab preference only; no Companion availability or execution certified',evidence);
   if(path==='/')linkLocalReceipt(receipt.adapter,receipt.passed,'Local required-adapter button only, reset by PC preference; no inference or permissions certified',evidence);
  };

  // Exercise an actual draft via Chromium input, not a synthetic assignment.
  // Immediately restore the isolated fixture and never press Enter/send.
  const checkDraft=async(id,logSelector,countId=null,observeText=false)=>{
   const selector='#'+id;
   const initial=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e?{value:e.value,users:document.querySelectorAll(${JSON.stringify(logSelector)}).length,output:${observeText?'Array.from(document.querySelectorAll('+JSON.stringify(logSelector)+'),n=>n.textContent)':'null'}}:null})()`);
   const fixture='Local audit draft 27';
   const start=navigationTraffic.length;
   const clicked=!!initial&&initial.value!==fixture&&await pointerClick(selector);
   const focus=clicked&&await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(document.activeElement!==e||e.disabled||e.readOnly)return false;e.select();return true;})()`);
   const countMatches=value=>countId?`&&document.getElementById(${JSON.stringify(countId)}).textContent.startsWith((${value.length}).toLocaleString('fr-FR')+' / ')`:'';
   let edited=false,restored=false;
   if(focus){
    await send('Input.insertText',{text:fixture});
    edited=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return document.activeElement===e&&e.value===${JSON.stringify(fixture)}${countMatches(fixture)}})()`);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
    if(initial.value)await send('Input.insertText',{text:initial.value});
    else{
     await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
     await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
    }
    restored=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return document.activeElement===e&&e.value===${JSON.stringify(initial.value)}${countMatches(initial.value)}})()`);
   }
   await pause(100);
   const unchangedLog=!!initial&&(!observeText||initial.users>0)&&await evaluate(`document.querySelectorAll(${JSON.stringify(logSelector)}).length===${initial.users} ${observeText?'&&JSON.stringify(Array.from(document.querySelectorAll('+JSON.stringify(logSelector)+'),n=>n.textContent))==='+JSON.stringify(JSON.stringify(initial.output)):''}`);
   const receipt=draftEditReceipt({path,id,controls:snapshot.controls,clicked,edited,restored,unchangedLog,traffic:navigationTraffic.slice(start)});
   const evidence=JSON.stringify({clicked,edited,restored,unchangedLog,commandRisk:receipt.commandRisk});
   record(path,'draft:'+id,'real browser input, restore draft','Draft changes and restores without submitting or altering the output',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(receipt.control,receipt.passed,'Local draft editing only; no message sent or service result certified',evidence);
  };

  // Use only empty, isolated inputs; never retrieve or log an actual value.
  // Synthetic endpoint/secret drafts must be erased without ANY request.
  const trySetupField=async(key,selector,fixture)=>{
   const initialEmpty=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return Boolean(e&&e.tagName==='INPUT'&&!e.disabled&&!e.readOnly&&e.value==='')})()`);
   const start=navigationTraffic.length;
   const clicked=initialEmpty&&await pointerClick(selector);
   const focused=clicked&&await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e===document.activeElement&&e.value===''})()`);
   let edited=false,restored=false;
   if(focused){
    await send('Input.insertText',{text:fixture});
    edited=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e===document.activeElement&&e.value===${JSON.stringify(fixture)}})()`);
    const selected=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(e!==document.activeElement)return false;e.select();return true})()`);
    if(selected){
     await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
     await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
     // Real Tab key commits the local blur, never Enter or a submit button.
     await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
     await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
     restored=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e.value===''&&e!==document.activeElement})()`);
    }
   }
   await pause(120);
   const attempt={initialEmpty,focused,edited,restored,traffic:navigationTraffic.slice(start)};
   const receipt=setupFieldReceipt({path,key,controls:snapshot.controls,...attempt});
   return {attempt,receipt};
  };
  const checkSetupField=async(key,selector,fixture)=>{
   const first=await trySetupField(key,selector,fixture);
   let last=first;
   if(!first.receipt.passed&&setupFieldRetryAllowed(first.attempt)){
    // Periodic GET was recorded; this attempt never counts as PASS.
    // Retry once from the verified empty field and demand zero traffic.
    await pause(200);
    last=await trySetupField(key,selector,fixture);
   }
   const describe=({attempt,receipt})=>({...attempt,traffic:attempt.traffic.map(r=>({method:r.method,path:r.path,operation_class:r.operation_class})),requestCount:receipt.requestCount});
   const evidence=JSON.stringify({first:describe(first),...(last!==first?{retry:describe(last)}:{})});
   record(path,'setup-draft:'+key,'real pointer and keyboard, erase fixture and blur','Empty isolated input changed and restored, one complete attempt with zero requests; interrupted attempt recorded',evidence,last.receipt.passed?'PASS':last.attempt.initialEmpty?'FAIL':'BLOCKED','browser-results.json');
   linkLocalReceipt(last.receipt.control,last.receipt.passed,'Local draft only, no credential stored, connection or pairing attempted',evidence);
  };
  if(path==='/revenus'){
   await checkSetupField('api_key','#devtoForm input[name="api_key"]','local-audit-fixture');
   await checkSetupField('handle','#blueskyForm input[name="handle"]','fixture.invalid');
   await checkSetupField('app_password','#blueskyForm input[name="app_password"]','local-audit-fixture');
   // Isolate only the publishing-credential endpoint; no publishing, AI,
   // revenue work, or external provider is ever authorized in this fixture.
   const db=sqliteD1();
   try{
    await migrate(db);
    revenueAuditEnv={...env,DB:db,MEL_OAUTH_ENCRYPTION_KEY_ID:'isolated-revenue-audit',MEL_OAUTH_ENCRYPTION_KEY_B64:randomBytes(32).toString('base64')};
    const vault=createD1OAuthVaults(revenueAuditEnv);await vault.ready();
    const rows=async()=>(await db.prepare('SELECT owner,connector_id,envelope_json FROM mel_oauth_tokens ORDER BY connector_id').all()).results;
    await navigateAuditDocument({send,evaluate,pause});
    for(let i=0;i<120;i++){if(await evaluate("document.querySelector('#channelState')?.textContent.includes('aucun identifiant lisible')"))break;await pause(50)}
    const enter=async(selector,value)=>{if(!await pointerClick(selector))return false;await evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);await send('Input.insertText',{text:value});return await evaluate(`document.querySelector(${JSON.stringify(selector)}).value===${JSON.stringify(value)}`)};
    for(const channel of ['devto','bluesky']){
     const form='#'+channel+'Form',fixture=revenueAuditFixtures[channel],bad={...fixture,[channel==='devto'?'api_key':'app_password']:'invalid'},invalidCode=channel==='devto'?'DEVTO_API_KEY_INVALID':'BLUESKY_APP_PASSWORD_INVALID';
     const populate=async data=>{for(const [name,value] of Object.entries(data).filter(([k])=>k!=='channel'))if(!await enter(form+' input[name="'+name+'"]',value))return false;return true};
     const observed=()=>evaluate(`(()=>{const f=document.querySelector(${JSON.stringify(form)}),out=document.querySelector('#channelState');return {empty:[...f.querySelectorAll('input')].every(e=>e.value===''),disabled:f.querySelector('button').disabled,status:document.querySelector('#'+${JSON.stringify(channel)}+'SaveStatus')?.textContent,state:out.textContent,secretVisible:${JSON.stringify(Object.values(revenueAuditFixtures).map(f=>f.api_key||f.app_password))}.some(v=>document.body.textContent.includes(v))}})()`);
     const start=navigationTraffic.length,completed=requests.length,r0=revenueAuditReplies.length,egressBefore=blockedWorkerFetches,before=await rows();
     const badFilled=await populate(bad);revenueAuditArm=bad;
     const badClicked=badFilled&&await pointerClick(form+' button');
     let invalid;
     for(let i=0;i<120;i++){invalid=await observed();if(revenueAuditReplies.length===r0+1&&!invalid.disabled&&invalid.status?.includes('format invalide'))break;await pause(50)}
     const badReceipt=revenueAuditReplies[r0],unchanged=JSON.stringify(await rows())===JSON.stringify(before);
     const draftRetained=await evaluate(`Array.from(document.querySelector(${JSON.stringify(form)}).querySelectorAll('input')).every(e=>e.value===${JSON.stringify(bad)}[e.name])`);
     const goodFilled=await populate(fixture);revenueAuditArm=fixture;
     const goodClicked=goodFilled&&await pointerClick(form+' button');
     let ui;
     for(let i=0;i<120;i++){ui=await observed();if(revenueAuditReplies.length===r0+2&&!ui.disabled&&ui.empty&&ui.status?.includes('Identifiant enregistré dans le coffre')&&requests.slice(completed).some(x=>x.method==='GET'&&x.path==='/api/revenue/channels'&&x.status===200&&x.operation_class==='REVENUE_LOCAL_VAULT_READ'))break;await pause(50)}
     const goodReceipt=revenueAuditReplies[r0+1],after=await rows(),entry=after.find(r=>r.connector_id==='work.'+channel),decoded=await vault.getToken({owner:env.MELITURGOS_USER,connector_id:'work.'+channel});
     const envelope=entry?JSON.parse(entry.envelope_json):null;
     const encrypted=entry?.owner===env.MELITURGOS_USER&&envelope?.algorithm==='AES-GCM-256'&&typeof envelope.ciphertext_b64==='string'&&!entry.envelope_json.includes(fixture.api_key||fixture.app_password);
     const exact=decoded?.access_token===(fixture.api_key||fixture.app_password)&&(channel==='devto'||decoded.handle===fixture.handle);
     const priorPreserved=after.length===before.length+1&&before.every(row=>after.some(r=>JSON.stringify(row)===JSON.stringify(r)));
     const freshRead=requests.slice(completed).some(x=>x.method==='GET'&&x.path==='/api/revenue/channels'&&x.status===200&&x.operation_class==='REVENUE_LOCAL_VAULT_READ');
     const writes=requests.slice(completed).filter(r=>r.method==='POST'),risk=navigationTraffic.slice(start).filter(r=>!((r.method==='GET'&&['HTTP_READ','REVENUE_LOCAL_VAULT_READ'].includes(r.operation_class))||(r.method==='POST'&&r.operation_class==='REVENUE_LOCAL_VAULT_WRITE'))).length;
     const passed=badFilled&&badClicked&&badReceipt?.status===400&&badReceipt.ok===false&&badReceipt.code===invalidCode&&!badReceipt.leaked&&unchanged&&draftRetained&&invalid.status?.includes('format invalide')&&goodFilled&&goodClicked&&goodReceipt?.status===200&&goodReceipt.ok===true&&goodReceipt[channel]===true&&!goodReceipt.leaked&&(channel==='devto'||goodReceipt.handleMatches)&&encrypted&&exact&&priorPreserved&&freshRead&&ui.empty&&!ui.disabled&&ui.status?.includes('connexion externe non vérifiée')&&ui.state.includes('identifiant enregistré')&&!ui.secretVisible&&writes.length===2&&risk===0&&revenueAuditArm===null&&blockedWorkerFetches===egressBefore;
     const evidence=JSON.stringify({badFilled,badClicked,badReceipt,unchanged,draftRetained,goodFilled,goodClicked,goodReceipt,encrypted,exact,priorPreserved,freshRead,ui,writes:writes.map(x=>x.status),risk,noEgress:blockedWorkerFetches===egressBefore});
     record(path,'revenue:credential:'+channel,'real pointer and input, authenticated SQLite AES-GCM vault','Invalid credential rejected with draft intact; valid synthetic credential encrypted, read back and truthfully displayed, no publication',evidence,passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(snapshot.controls.find(c=>c.formId===channel+'Form'&&c.type==='submit'),passed,'Real isolated credential storage only; provider connectivity and publication not certified',evidence);
    }
   }finally{revenueAuditArm=null;revenueAuditEnv=null;db.close();}

  }

  // A CDP acknowledgement only confirms delivery to the window. Wait for
  // a stable hit after hover, then require a trusted change on the input.
  const toggleContinuation=async expected=>{
   const selector='#melCodeAutoContinue';
   const ready=await evaluate(`(()=>{
    const input=document.querySelector('#melCodeAutoContinue');
    if(!input||input.disabled||input.checked===${expected})return false;
    input.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    return true;
   })()`);
   if(!ready)return false;
   let last=null,stable=0,stableSince=0;
   for(let frame=0;frame<60;frame++){
    const point=await evaluate(`(async()=>{
     await new Promise(resolve=>requestAnimationFrame(resolve));
     const input=document.querySelector('${selector}');
     return (${pointerHitPoint.toString()})(input,document,innerWidth,innerHeight);
    })()`);
    if(!point){last=null;stable=0;continue;}
    if(!last||last.x!==point.x||last.y!==point.y){
     stable=0;last=point;stableSince=performance.now();
     await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
     continue;
    }
    if(++stable<5||performance.now()-stableSince<160)continue;
    const armed=await evaluate(`(()=>{
     const input=document.querySelector('${selector}');
     if(!input||input.disabled||input.checked===${expected}||document.elementFromPoint(${point.x},${point.y})!==input)return false;
     input.addEventListener('change',event=>{
      if(event.isTrusted&&event.target.checked===${expected})input.dataset.auditTransition=String(event.target.checked);
     },{once:true});
     return true;
    })()`);
    if(!armed)return false;
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    return await evaluate(`(async()=>{
     await new Promise(resolve=>requestAnimationFrame(resolve));
     const input=document.querySelector('${selector}');
     return input?.dataset.auditTransition===String(${expected})&&input.checked===${expected};
    })()`);
   }
   return false;
  };
  const checkChatInterruption=async(normal,partial)=>{
   const input=normal?'#promptInput':'#chatInput',submit=normal?'#send':'#chatSend',interrupt=normal?'#interrupt':'#chatInterrupt',status=normal?'#status':'#chatStatus',log=normal?'#messages':'#chatlog';
   const surface=normal?'mel-normal':'mel-full',fixture=chatAbortFixturePrefix+surface+(partial?' partial':' waiting'),queued='Local synthetic queued turn fixture',draft='Local synthetic unsent draft fixture';
   const read=()=>evaluate(`(()=>{const q=s=>document.querySelector(s),l=q(${JSON.stringify(log)});return {draft:q(${JSON.stringify(input)}).value,status:q(${JSON.stringify(status)})?.textContent||'',pending:${normal?"l.querySelectorAll('.pending').length":"q('#chatPendingCount')?.textContent||''"},busy:${normal?"q('#send').textContent==='Ajouter'":"!q('#chatSendAfter').disabled"},cancelled:l.querySelectorAll('[data-outcome=CANCELLED]').length,partial:l.querySelectorAll('[data-outcome=PARTIAL_ERROR]').length,partialText:l.textContent.includes('Local synthetic partial transport fixture'),errors:l.querySelectorAll('[data-outcome=ERROR]').length,restore:l.querySelectorAll('[data-restore-draft]').length,auto:${normal?"false":"q('#melCodeAutoContinue').checked"}}})()`);
   const enter=async value=>{if(!await pointerClick(input))return false;await evaluate(`document.querySelector(${JSON.stringify(input)}).select()`);await send('Input.insertText',{text:value});return await evaluate(`document.querySelector(${JSON.stringify(input)}).value===${JSON.stringify(value)}`)};
   const initial=await read(),start=navigationTraffic.length,completed=requests.length,r0=chatAbortAuditEvents.length,egressBefore=blockedWorkerFetches;
   chatAbortAuditActive=true;
   try{
    let autoOn=true;
    let autoClick=null,autoReset=null;
    if(!normal){
     // A restored form may arrive checked. Establish a real off-to-on transition.
     if(initial.auto)autoReset=await toggleContinuation(false)&&!(await read()).auto;
     autoClick=autoReset!==false&&await toggleContinuation(true);
     autoOn=autoClick&&(await read()).auto;
    }
    chatAbortAuditArm={surface,text:fixture,partial};
    const sent=await enter(fixture)&&await pointerClick(submit);
    let active;
    for(let i=0;i<120;i++){active=await read();if(chatAbortAuditEvents.length===r0+1&&active.busy&&(!partial||active.partialText))break;await pause(50)}
    const enqueued=active?.busy&&await enter(queued)&&await pointerClick(normal?submit:'#chatSendAfter');
    let waiting;
    for(let i=0;i<40;i++){waiting=await read();if(normal?waiting.pending>0:waiting.pending.includes('1 message'))break;await pause(50)}
    const draftEntered=await enter(draft),clicked=draftEntered&&await pointerClick(interrupt);
    let final;
    for(let i=0;i<120;i++){final=await read();if(!final.busy&&chatAbortAuditEvents[r0]?.closed)break;await pause(50)}
    await pause(1700);final=await read();
    const event=chatAbortAuditEvents[r0],posts=navigationTraffic.slice(start).filter(r=>r.method==='POST'),risk=navigationTraffic.slice(start).filter(r=>!((r.method==='GET'&&r.operation_class==='HTTP_READ')||(r.method==='POST'&&r.operation_class==='CHAT_LOCAL_ABORT_TRANSPORT'))).length;
    const passed=autoOn&&sent&&active?.busy&&(normal||active.auto)&&(!partial||active.partialText)&&enqueued&&(normal?waiting.pending>0:waiting.pending.includes('1 message'))&&draftEntered&&clicked&&
     final.draft===draft&&!final.busy&&(normal?final.pending===0:!final.pending)&&!final.auto&&final.errors===initial.errors&&final.restore===initial.restore&&
     (normal?final.cancelled===initial.cancelled+2:final.status.includes('interrompue localement')&&final.status.includes('résultat serveur non confirmé')&&final.status.includes('MAX inchangée'))&&(!partial||(final.partial===initial.partial+1&&final.partialText))&&
     chatAbortAuditEvents.length===r0+1&&event?.closed&&!event.timedOut&&posts.length===1&&risk===0&&blockedWorkerFetches===egressBefore&&chatAbortAuditArm===null&&requests.slice(completed).filter(r=>r.operation_class==='CHAT_LOCAL_ABORT_TRANSPORT'&&r.aborted).length===1;
    const evidence=JSON.stringify({normal,partial,initialAuto:initial.auto,autoReset,autoClick,autoOn,sent,active,enqueued,waiting,draftEntered,clicked,final,event,posts:posts.length,risk,noEgress:blockedWorkerFetches===egressBefore});
    record(path,'chat:local-transport-interrupt:'+(partial?'partial':'waiting'),'real pointer, real local HTTP transport abort, queue and new draft','One transport disconnected; queued turn cancelled, new draft kept, no replay, no provider or remote stop claimed',evidence,passed?'PASS':'FAIL','browser-results.json');
    if(normal)linkLocalReceipt(snapshot.controls.find(c=>c.id==='interrupt'),passed,'Real local transport interruption only, not remote execution cancellation',evidence);
    return {passed,evidence};
   }finally{chatAbortAuditArm=null;chatAbortAuditActive=false;}
  };
  if(path==='/')await checkDraft('promptInput','#messages .user','charCount');
  if(path==='/public/wordpress-chat')await checkDraft('q','#answer,#status,#sources',null,true);
  if(path==='/fides'){
   const check=async(control,selector,observation,expected)=>{
    const start=navigationTraffic.length;
    const clicked=await pointerClick(selector);
    await pause(80);
    const observed=await evaluate(observation);
    const traffic=navigationTraffic.slice(start);
    const passed=fidesLocalReceipt({control,clicked,observed,traffic});
    const obtained=JSON.stringify({clicked,observed,requests:traffic.length});
    if(passed)linkLocalReceipt(control,true,expected,obtained);
    else record(path,selector,'local browser interaction only',expected,obtained,'FAIL','browser-results.json');
   };
   for(const view of ['presentation','method','chat']){
    const control=snapshot.controls.find(c=>c.view===view);
    const before=await evaluate('document.body.dataset.currentPanel');
    await check(control,'button[data-view="'+view+'"]',`(()=>{
     const view=${JSON.stringify(view)},nav=[...document.querySelectorAll('button[data-view]')];
     const panels=[...document.querySelectorAll('[data-panel]')];
     return ${JSON.stringify(before)}!==view && document.body.dataset.currentPanel===view &&
      nav.length===3 && nav.every(b=>b.getAttribute('aria-pressed')===String(b.dataset.view===view)&&b.classList.contains('active')===(b.dataset.view===view)) &&
      panels.length===3 && panels.some(p=>p.dataset.panel===view) &&
      panels.every(p=>(p.getClientRects().length>0)===(p.dataset.panel===view));
    })()`,'Switch to '+view+' only, with matching pressed state and no request');
   }
   for(let i=1;i<=4;i++){
    const selector='.suggestions button:nth-of-type('+i+')';
    const control=snapshot.controls.filter(c=>c.tag==='BUTTON'&&c.panel==='chat'&&!c.id)[i-1];
    const opened=await pointerClick('.chat-head summary');
    const ready=opened&&await evaluate(`(()=>{
     const b=document.querySelector(${JSON.stringify(selector)});
     return !!b && b.type==='button' && b.closest('details').open &&
      b.textContent.trim()===${JSON.stringify(control?.label)} && b.textContent!==document.querySelector('#message').value;
    })()`);
    if(!ready){record(path,selector,'open example','Example available',false,'FAIL','browser-results.json');continue;}
    await check(control,selector,`(()=>{
     const input=document.querySelector('#message');
     return document.activeElement===input && input.value===${JSON.stringify(control.label)} &&
       !document.querySelector('.chat-head details').open && !document.querySelector('#chatlog .user');
    })()`,'Insert exact example, close choices and focus draft without sending');
   }
   await checkDraft('message','#chatlog .user');
  }

  // Exercise only explicit same-origin document links in the isolated browser.
  // Include the three visible return links observed in the audit inventory.
  // API/download, command, and live-dependent inventory rows remain untouched.
  const allowedTarget=({'/about':'/privacy','/privacy':'/about','/revenus':'/professor','/veille':'/professor','/shardvault':'/'})[path];
  if(allowedTarget){
   for(const c of snapshot.controls.filter(c=>c.tag==='A'&&c.visible&&!c.disabled&&c.href===allowedTarget)){
    const prepared=await evaluate(`(()=>{const e=[...document.querySelectorAll('button,a[href],input,textarea,select,[role="button"]')][${c.index}];if(!e||e.tagName!=='A'||e.getAttribute('href')!==${JSON.stringify(allowedTarget)}||e.getAttribute('target')&&e.getAttribute('target')!=='_self')return false;e.setAttribute('data-audit-public-link','true');return true;})()`);
    const previous=(await send('Page.getFrameTree')).frameTree.frame.loaderId;
    const start=navigationTraffic.length;
    const clicked=prepared&&await pointerClick('[data-audit-public-link="true"]');
    const destination=clicked&&await observePointerDocument({send,evaluate,pause},previous,allowedTarget,
      "document.querySelector('h1,h2')?.textContent?.trim()");
    await pause(100);
    const commandRisk=navigationTraffic.slice(start).filter(r=>!['HTTP_READ','SKILL_LIST_READ'].includes(r.operation_class)).length;
    const passed=clicked&&destination&&commandRisk===0;
    const evidence=JSON.stringify({clicked,destination,commandRisk});
    record(path,'document-link:'+c.index,'visible browser pointer click','Local destination rendered with no command-risk request',evidence,passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(c,passed,'Local document navigation only; no command-risk request observed',evidence);
    await navigateAuditDocument({send,evaluate,pause},'http://127.0.0.1:'+server.address().port+path);
   }
  }

  if(path==='/professor'){
   // Exercise two real local HTTP 503 responses, not a successful synthetic provider.
   // Observe controls without clicking any operational command.
   refuseAutonomyReads=true;
   const guardStart=navigationTraffic.length;
   let guard=null;
   try{
    await navigateAuditDocument({send,evaluate,pause});
    for(let n=0;n<100;n++){
     guard=await evaluate(`(()=>({unknown:document.querySelector('#autonomyBadge')?.textContent==='NON CONFIRMÉ',
       note:document.querySelector('#autonomyNote')?.dataset.observation==='unavailable'&&document.querySelector('#autonomyNote')?.textContent==='État autonomie indisponible : aucune lecture confirmée.',
       starts:['melFullMax','mobileMax'].every(id=>document.getElementById(id)?.disabled===true),
       stops:['melFullStop','mobilePauseAutonomy'].every(id=>document.getElementById(id)?.textContent==='Pause'&&document.getElementById(id)?.disabled===false)
     }))()`);
     if(guard.unknown&&guard.note&&refusedAutonomyReads.size===2)break;
     await pause(50);
    }
    const commands=navigationTraffic.slice(guardStart).filter(r=>r.method==='POST'&&r.path.startsWith('/api/gen2/autonomy/')).length;
    const passed=guard?.unknown&&guard.note&&guard.starts&&guard.stops&&refusedAutonomyReads.size===2&&commands===0;
    record(path,'autonomy:unknown-read-guard','real browser local HTTP 503 failures, inspect only','Both reads refused, starts disabled, explicit stop retained, no operational request',JSON.stringify({guard,refused:[...refusedAutonomyReads],commands}),passed?'PASS':'FAIL','browser-results.json');
   }finally{
    refuseAutonomyReads=false;
    await navigateAuditDocument({send,evaluate,pause});
    await pause(350);
   }
   // Two independent disposable DBs, no engine binding and no actual jobs.
   // First verify normal desktop STOP, then mobile STOP despite failed reads.
   for(const [id,width,reason,unknown,feedbackId] of [
    ['melFullStop',1440,'owner-control-center-pause',false,'melFullFeedback'],
    ['mobilePauseAutonomy',390,'owner-mobile-standby',true,'mobileAutonomyFeedback'],
   ]){
    pauseAuditDB=sqliteD1();
    try{
     await migrate(pauseAuditDB);
     await setAutonomyControl(pauseAuditDB,{paused:false,max_autonomy:false,source:'owner-ui'});
     const before=await readAutonomyControl(pauseAuditDB);
     if(before.paused!==false||before.max_autonomy!==false||before.owner_stopped===true)throw Error('LOCAL_AUDIT_STOP_FIXTURE_NOT_READY');
     await send('Emulation.setDeviceMetricsOverride',{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:width!==1440});
     refuseAutonomyReads=unknown;if(unknown)refusedAutonomyReads.clear();
     await navigateAuditDocument({send,evaluate,pause});
     let overviewReached=true;
     if(width!==1440&&await evaluate("document.querySelector('.view.active')?.dataset.panel")!=='overview'){
      overviewReached=await pointerClick('#mobileMoreNav')&&await pointerClick('#mobileMoreMenu [data-jump="overview"]')&&await evaluate("document.querySelector('.view.active')?.dataset.panel==='overview'");
     }
     await pointerClick(width===1440?'#melFullActivity':'#mobileActivityAutonomy');
     let ready=false;
     for(let i=0;i<120;i++){
      ready=await evaluate(`(()=>{const b=document.getElementById(${JSON.stringify(id)}),note=document.querySelector('#autonomyNote');return b?.getClientRects().length>0&&!b.disabled&&b.textContent==='Pause'&&note?.dataset.observation===${JSON.stringify(unknown?'unavailable':'confirmed')}})()`);
      if(ready&&(!unknown||refusedAutonomyReads.size===2))break;
      await pause(50);
     }
     const initialUnknown=unknown?refusedAutonomyReads.size===2:true;
     const start=navigationTraffic.length,completed=requests.length,receiptStart=pauseAuditReplies.length;
     pauseAuditArm=reason;
     const clicked=overviewReached&&ready&&initialUnknown&&await pointerClick('#'+id);
     for(let i=0;i<120;i++){
      if(pauseAuditReplies.length>receiptStart&&await evaluate(`document.getElementById(${JSON.stringify(feedbackId)})?.textContent.includes('Arrêt physique non confirmé')`))break;
      await pause(50);
     }
     const receipt=pauseAuditReplies.slice(receiptStart),after=await readAutonomyControl(pauseAuditDB);
     const exact=receipt.length===1&&receipt[0].status===200&&receipt[0].ok===true&&receipt[0].paused===true&&receipt[0].max===false&&receipt[0].ownerStopped===true&&
      receipt[0].source==='owner-ui'&&receipt[0].reason===reason&&after.paused===true&&after.max_autonomy===false&&after.owner_stopped===true&&after.source==='owner-ui'&&after.reason===reason&&
      after.updated_at===receipt[0].updated_at&&after.owner_control_version===receipt[0].owner_control_version&&after.updated_at>before.updated_at;
     const jobs=(await pauseAuditDB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n;
     const ui=await evaluate(`(()=>({feedback:document.getElementById(${JSON.stringify(feedbackId)})?.textContent,read:document.querySelector('#autonomyNote')?.dataset.observation,paused:document.querySelector('#autonomyBadge')?.textContent==='PAUSE',starts:['melFullMax','mobileMax'].every(x=>document.getElementById(x)?.disabled),stops:['melFullStop','mobilePauseAutonomy'].every(x=>document.getElementById(x)?.textContent==='En pause')}))()`);
     const observed=ui.feedback?.includes('STOP propriétaire confirmé côté serveur')&&ui.feedback?.includes('Arrêt physique non confirmé')&&ui.read==='confirmed'&&ui.paused&&ui.starts&&ui.stops;
     const writes=requests.slice(completed).filter(r=>r.method==='POST'),reads=requests.slice(completed).filter(r=>r.method==='GET'&&r.path==='/api/gen2/autonomy/state'&&r.status===200&&r.operation_class==='AUTONOMY_LOCAL_READ').length;
     const risk=navigationTraffic.slice(start).filter(r=>!((r.method==='GET'&&['HTTP_READ','AUTONOMY_LOCAL_READ'].includes(r.operation_class))||(r.method==='POST'&&r.operation_class==='AUTONOMY_LOCAL_PAUSE_WRITE'))).length;
     const control=snapshot.controls.filter(c=>c.id===id&&c.tag==='BUTTON');
     const passed=control.length===1&&ready&&initialUnknown&&clicked&&exact&&jobs===0&&observed&&writes.length===1&&writes[0].status===200&&writes[0].operation_class==='AUTONOMY_LOCAL_PAUSE_WRITE'&&reads>0&&risk===0&&pauseAuditArm===null;
     const evidence=JSON.stringify({overviewReached,ready,initialUnknown,clicked,exact,jobs,observed,writes:writes.map(r=>r.status),reads,risk,ui});
     record(path,'autonomy:owner-stop:'+id,'real pointer, scoped authenticated SQLite STOP and full readback','Owner STOP persisted; starts disabled; no job, cycle, resume or physical stop certified',evidence,passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(control[0],passed,'Real isolated STOP and readback only; no physical stop or resume certified',evidence);
    }finally{pauseAuditArm=null;refuseAutonomyReads=false;pauseAuditDB.close();pauseAuditDB=null;}
   }
   // Real confirm dialogs, fresh local SQLite per viewport; no user's data.
   for(const [id,width,trigger,panel,feedback] of [
    ['melClearActivity',1440,'melFullActivity','desktopActivityBody','activityResetResult'],
    ['mobileClearActivity',390,'mobileActivityAutonomy','mobileActivityPanel','mobileAutonomyFeedback'],
   ]){
    activityAuditDB=sqliteD1();
    try{
     await migrate(activityAuditDB);
     await setAutonomyControl(activityAuditDB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
     const control=await readAutonomyControl(activityAuditDB),old=Date.now()-60000;
     const fixtures=[['mel-autonomy','PLANNING'],['owner-chat-test','QUEUED'],['mel-autonomy','COMPLETED'],['external-fixture','QUEUED']];
     for(let i=0;i<fixtures.length;i++){
      await activityAuditDB.prepare('INSERT INTO dev_jobs(id,created_at,updated_at,status,requested_by,goal,optional_context,result_json) VALUES(?,?,?,?,?,?,?,?)')
       .bind(activityFixtureIds[i],old,old,fixtures[i][1],fixtures[i][0],'isolated reset fixture '+i,'{}',JSON.stringify({preserve:'fixture-'+i})).run();
     }
     const rows=async()=>(await activityAuditDB.prepare('SELECT id,status,error,result_json,updated_at FROM dev_jobs ORDER BY id').all()).results;
     const before=await rows();
     await send('Emulation.setDeviceMetricsOverride',{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:width!==1440});
     await navigateAuditDocument({send,evaluate,pause});await pause(350);
     if(width!==1440&&await evaluate("document.querySelector('.view.active')?.dataset.panel")!=='overview'){
      await pointerClick('#mobileMoreNav');await pointerClick('#mobileMoreMenu [data-jump="overview"]');
     }
     const opened=await pointerClick('#'+trigger);
     const panelState=()=>evaluate(`(()=>{const p=document.getElementById(${JSON.stringify(panel)});return {loaded:!!p?.querySelector('.act-sec'),old:p?.textContent.includes('local-audit-reset-done'),empty:p?.textContent.includes('Aucune activité récente observée.'),feedback:document.getElementById(${JSON.stringify(feedback)})?.textContent}})()`);
     let initial;
     for(let i=0;i<120;i++){initial=await panelState();if(initial.loaded&&initial.old)break;await pause(50);}
     const start=navigationTraffic.length,completed=requests.length,receiptStart=activityAuditReplies.length,egressBefore=blockedWorkerFetches;
     const cancelled=await confirmPointer('#'+id,false);
     await pause(150);
     const unchanged=JSON.stringify(await rows())===JSON.stringify(before)&&!requests.slice(completed).some(r=>r.method==='POST');
     activityAuditArmed=true;
     const accepted=await confirmPointer('#'+id,true);
     let ui;
     for(let i=0;i<120;i++){ui=await panelState();if(ui.empty&&!ui.old&&ui.feedback?.includes('2 travaux annulés.'))break;await pause(50);}
     const after=await rows(),receipt=activityAuditReplies.slice(receiptStart),r=receipt[0];
     const preserved=after.length===before.length&&after.every((row,i)=>row.id===before[i].id&&row.result_json===before[i].result_json&&
      (['local-audit-reset-max','local-audit-reset-chat'].includes(row.id)?row.status==='CANCELLED'&&row.error==='ACTIVITY_LIST_RESET'&&row.updated_at===r?.reset?.epoch:JSON.stringify(row)===JSON.stringify(before[i])));
     const epoch=await activityAuditDB.prepare("SELECT last_seen,status FROM dev_bridge_state WHERE bridge_id='activity-list-epoch'").first();
     const stopped=JSON.stringify(await readAutonomyControl(activityAuditDB))===JSON.stringify(control)&&control.paused===true&&control.owner_stopped===true&&control.max_autonomy===false;
     const writes=requests.slice(completed).filter(r=>r.method==='POST');
     const risk=navigationTraffic.slice(start).filter(r=>!((r.method==='GET'&&['HTTP_READ','ACTIVITY_LOCAL_READ'].includes(r.operation_class))||(r.method==='POST'&&r.operation_class==='ACTIVITY_LOCAL_RESET_WRITE'))).length;
     const passed=opened&&initial?.old&&cancelled.clicked&&cancelled.confirmed&&unchanged&&accepted.clicked&&accepted.confirmed&&preserved&&stopped&&receipt.length===1&&r.status===200&&r.ok===true&&r.reset?.ok===true&&r.reset.cancelled_active===2&&r.reset.policy==='hide-before-epoch-do-not-delete'&&epoch?.status==='RESET'&&epoch.last_seen===r.reset.epoch&&r.epoch===epoch.last_seen&&r.jobIds?.length===0&&ui?.empty&&!ui.old&&ui.feedback?.includes('2 travaux annulés.')&&writes.length===1&&risk===0&&!activityAuditArmed&&blockedWorkerFetches===egressBefore;
     const evidence=JSON.stringify({opened,initial,cancelled,unchanged,accepted,preserved,stopped,receipt,epoch,ui,writes:writes.map(x=>x.status),risk,noEgress:blockedWorkerFetches===egressBefore});
     record(path,'activity:reset:'+id,'real pointer and native confirmation, scoped SQLite reset','Cancel leaves rows unchanged; confirm cancels two synthetic jobs, preserves all rows, hides old activity and leaves STOP intact',evidence,passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(snapshot.controls.find(c=>c.id===id),passed,'Actual local reset only, no production data or physical interruption certified',evidence);
    }finally{activityAuditArmed=false;activityAuditDB.close();activityAuditDB=null;}
   }
   // The two controls move between desktop/mobile panels; each viewport and
   // operation receives its own single synthetic mission, owner STOP and
   // one-shot exact route. A second request with no active mission must be
   // refused by the genuine API, never invoke a runtime tick.
   // These dev_jobs fixtures exercise the non-Cloud fallback only. MAX3
   // uses its own SHA-scoped queue, tested in max3-cloud-activity and w2-cloud-receipts.
   const missionPasses=new Map();
   for(const [width,trigger,panel,feedback] of [
    [1440,'melFullActivity','desktopActivityBody','activityResetResult'],
    [390,'mobileActivityAutonomy','mobileActivityPanel','mobileAutonomyFeedback'],
   ])for(const [id,action,expectedStatus,expectedTick,marker,feedbackText,denial] of [
    ['melFullNextMission','next-mission','QUEUED','MISSION_SKIPPED','autonomy_owner_skip','mission remise en file.','AUTONOMY_PAUSED'],
    ['melFullDeleteMission','delete-mission','CANCELLED','MISSION_CANCELLED','autonomy_owner_cancel','mission annulée, trace conservée.','NO_ACTIVE_ROADMAP_MISSION'],
   ]){
    missionAuditDB=sqliteD1();
    try{
     await migrate(missionAuditDB);
     await setAutonomyControl(missionAuditDB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
     const control=await readAutonomyControl(missionAuditDB),old=Date.now()-60000,route='/api/gen2/autonomy/'+action;
     const fixture={preserved_receipt:'fixture',teacher_bridge:{status:'ANSWERED'}};
     await missionAuditDB.prepare('INSERT INTO dev_jobs(id,created_at,updated_at,status,requested_by,goal,optional_context,result_json,files_json,tests_json) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(missionFixtureId,old,old,'TEACHER_APPROVED','mel-autonomy','isolated owner mission fixture','{}',JSON.stringify(fixture),'[]','[]').run();
     const rows=async()=>(await missionAuditDB.prepare('SELECT * FROM dev_jobs').all()).results;
     const before=await rows();
     await send('Emulation.setDeviceMetricsOverride',{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:width!==1440});
     await navigateAuditDocument({send,evaluate,pause});await pause(350);
     if(width!==1440&&await evaluate("document.querySelector('.view.active')?.dataset.panel")!=='overview'){
      await pointerClick('#mobileMoreNav');await pointerClick('#mobileMoreMenu [data-jump="overview"]');
     }
     const opened=await pointerClick('#'+trigger);
     const panelState=()=>evaluate(`(()=>{const p=document.getElementById(${JSON.stringify(panel)}),b=document.getElementById(${JSON.stringify(id)});return {loaded:!!p?.querySelector('.act-sec'),visible:b?.getClientRects().length>0&&!b.disabled,ownerPaused:document.querySelector('#autonomyBadge')?.textContent==='PAUSE',feedback:document.getElementById(${JSON.stringify(feedback)})?.textContent,queued:p?.textContent.includes('QUEUED : 1'),cancelled:p?.textContent.includes('CANCELLED : 1')}})()`);
     let initial;
     for(let i=0;i<120;i++){initial=await panelState();if(initial.loaded&&initial.visible&&initial.ownerPaused)break;await pause(50);}
     const start=navigationTraffic.length,completed=requests.length,receiptStart=missionAuditReplies.length,egressBefore=blockedWorkerFetches;
     const deleting=action==='delete-mission',dialogText='Sa trace d’audit sera conservée.';
     let cancelled=null,unchanged=true;
     if(deleting){
      cancelled=await confirmPointer('#'+id,false,dialogText);await pause(100);
      unchanged=cancelled.clicked&&cancelled.confirmed&&JSON.stringify(await rows())===JSON.stringify(before)&&!requests.slice(completed).some(x=>x.method==='POST');
     }
     missionAuditArm={path:route,status:'TEACHER_APPROVED'};
     const clicked=deleting?await confirmPointer('#'+id,true,dialogText):{clicked:await pointerClick('#'+id),confirmed:true};
     let ui;
     for(let i=0;i<120;i++){ui=await panelState();if(ui.feedback?.includes(feedbackText)&&ui.visible&&(deleting?ui.cancelled:ui.queued))break;await pause(50);}
     const after=await rows(),changed=after[0],data=JSON.parse(changed?.result_json||'{}');
     const preserved=after.length===1&&changed.id===missionFixtureId&&changed.status===expectedStatus&&changed.goal===before[0].goal&&changed.created_at===old&&data.preserved_receipt===fixture.preserved_receipt&&data.teacher_bridge?.status==='ANSWERED'&&data[marker]?.previous_status==='TEACHER_APPROVED';
     const first=missionAuditReplies[receiptStart],firstExact=first?.status===200&&first.ok===true&&first.tick?.status===expectedTick&&first.tick?.mission_job_id===missionFixtureId&&first.tick?.next_job_id===null&&first.state?.status===expectedStatus;
     const firstUi=ui?.feedback?.includes(feedbackText)&&ui.feedback.includes('MEL reste en pause.')&&ui.ownerPaused&&(deleting?ui.cancelled:ui.queued);
     const firstWrites=requests.slice(completed).filter(r=>r.method==='POST');
     const freshRead=requests.slice(completed).some(r=>r.method==='GET'&&r.path==='/api/gen2/autonomy/state'&&r.status===200&&r.operation_class==='MISSION_LOCAL_READ');
     missionAuditArm={path:route,status:expectedStatus};
     const rejected=deleting?await confirmPointer('#'+id,true,dialogText):{clicked:await pointerClick('#'+id),confirmed:true};
     let deniedUi;
     for(let i=0;i<120;i++){deniedUi=await panelState();if(missionAuditReplies.length===receiptStart+2&&deniedUi.visible&&!deniedUi.feedback?.includes(feedbackText))break;await pause(50);}
     const second=missionAuditReplies[receiptStart+1],denied=second?.status===409&&second.ok===false&&second.code===denial&&deniedUi.ownerPaused&&!deniedUi.feedback?.includes(' : OK')&&deniedUi.feedback?.includes(denial)&&JSON.stringify(await rows())===JSON.stringify(after);
     const stopped=JSON.stringify(await readAutonomyControl(missionAuditDB))===JSON.stringify(control)&&control.paused===true&&control.owner_stopped===true&&control.max_autonomy===false;
     const writes=requests.slice(completed).filter(r=>r.method==='POST'),risk=navigationTraffic.slice(start).filter(r=>!((r.method==='GET'&&['HTTP_READ','MISSION_LOCAL_READ'].includes(r.operation_class))||(r.method==='POST'&&r.operation_class==='MISSION_LOCAL_WRITE'))).length;
     const passed=opened&&initial?.visible&&initial.loaded&&initial.ownerPaused&&unchanged&&clicked.clicked&&clicked.confirmed&&preserved&&firstExact&&firstUi&&freshRead&&firstWrites.length===1&&rejected.clicked&&rejected.confirmed&&denied&&stopped&&writes.length===2&&risk===0&&missionAuditArm===null&&blockedWorkerFetches===egressBefore;
     const evidence=JSON.stringify({opened,initial,cancelled,unchanged,clicked,preserved,firstExact,firstUi,ui,freshRead,rejected,denied,deniedUi,stopped,receipts:[first&&{status:first.status,tick:first.tick,jobStatus:first.state?.status},second],writes:writes.map(x=>x.status),risk,noEgress:blockedWorkerFetches===egressBefore});
     record(path,'mission:'+id+':'+width,'real pointer, native confirm for delete, authenticated SQLite action and refusal','Exact mission changes with preserved receipts, STOP and no next job; second command safely refused',evidence,passed?'PASS':'FAIL','browser-results.json');
     const previous=missionPasses.get(id)||[];previous.push({passed,evidence});missionPasses.set(id,previous);
    }finally{missionAuditArm=null;missionAuditDB.close();missionAuditDB=null;}
   }
   for(const [id,receipts] of missionPasses)linkLocalReceipt(snapshot.controls.find(c=>c.id===id),receipts.length===2&&receipts.every(r=>r.passed),'Real isolated mission mutation and refusal across both layouts; not physical execution',JSON.stringify(receipts));
   await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
   await navigateAuditDocument({send,evaluate,pause});await pause(350);
   const modeStart=navigationTraffic.length;
   const modeOpened=await pointerClick('#melModeSwitcher');
   const menuOpen=await evaluate("document.querySelector('.mel-mode-switch').open");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   const modeClosed=await evaluate("!document.querySelector('.mel-mode-switch').open&&document.activeElement?.id==='melModeSwitcher'");
   const modeRisk=navigationTraffic.slice(modeStart).filter(r=>r.operation_class!=='HTTP_READ').length;
   record(path,'mode-switch:escape','open mode selector and press Escape','Local dismissal and focus return, no command',JSON.stringify({modeOpened,menuOpen,modeClosed,commandRisk:modeRisk}),modeOpened&&menuOpen&&modeClosed&&modeRisk===0?'PASS':'FAIL','browser-results.json');
   const linkCases=[
    ['desktop-mode','/','.mel-mode-menu a[href="/"]',1440,"document.querySelector('#promptInput')"],
    ['desktop-mode','/professor?mode=workshop','.mel-mode-menu a[href="/professor?mode=workshop"]',1440,"document.querySelector('h1')?.textContent==='Mode Workshop'&&document.querySelector('.notice')?.textContent.includes('indisponibles')"],
    ['mobile-mode','/','#mobileMoreMenu a[href="/"]',390,"document.querySelector('#promptInput')"],
    ['mobile-mode','/professor?mode=workshop','#mobileMoreMenu a[href="/professor?mode=workshop"]',390,"document.querySelector('h1')?.textContent==='Mode Workshop'&&document.querySelector('.notice')?.textContent.includes('indisponibles')"],
    ['primary-nav','/revenus','#nav a[href="/revenus"]',1440,"document.querySelector('h1')?.textContent==='MEL WORK'"],
    ['primary-nav','/test/contingence','#nav a[href="/test/contingence"]',1440,"document.title==='Test de contingence MEL'"],
    ['home','/','a.home[href="/"]',1440,"document.querySelector('#promptInput')"],
    ['desktop-watch','/veille','a.canonical-watch-link[href="/veille"]',1440,"document.querySelector('h1')?.textContent==='Veille MEL'"],
    ['mobile-watch','/veille','a.mobile-watch-link[href="/veille"]',390,"document.querySelector('h1')?.textContent==='Veille MEL'"],
    ['memory-shardvault','/shardvault','[data-panel=memory] a[href="/shardvault"]',1440,"document.querySelector('h1')?.textContent==='ShardVault · statut'&&document.querySelector('#summary')"],
   ];
   for(const [scope,href,selector,width,marker] of linkCases){
    await send('Emulation.setDeviceMetricsOverride',{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:width!==1440});
    await navigateAuditDocument({send,evaluate,pause},'http://127.0.0.1:'+server.address().port+path);
    await pause(350);
    const start=navigationTraffic.length;
    let exposed=true;
    if(scope==='desktop-mode')exposed=await pointerClick('#melModeSwitcher');
    if(scope==='mobile-mode'||scope==='mobile-watch')exposed=await pointerClick('#mobileMoreNav');
    if(scope==='memory-shardvault')exposed=await pointerClick('#nav button[data-view="memory"]');
    if(scope==='mobile-watch')exposed=exposed&&await pointerClick('#mobileMoreMenu [data-jump="overview"]');
    const exact=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e?.tagName==='A'&&e.getAttribute('href')===${JSON.stringify(href)}&&(!e.target||e.target==='_self')})()`);
    const previous=(await send('Page.getFrameTree')).frameTree.frame.loaderId;
    const clicked=Boolean(exposed&&exact&&await pointerClick(selector));
    const destination=clicked&&await observePointerDocument({send,evaluate,pause},previous,href,marker);
    await pause(100);
    const receipt=professorDocumentLinkReceipt({controls:snapshot.controls,scope,href,clicked,destination,traffic:navigationTraffic.slice(start)});
    const evidence=JSON.stringify({scope,href,exposed,clicked,destination,commandRisk:receipt.commandRisk});
    record(path,'document-link:'+scope+':'+href,'real pointer navigation','Exact local document committed and rendered; no operational command',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Local document navigation only; no engine or service action certified',evidence);
   }
   await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
   await navigateAuditDocument({send,evaluate,pause},'http://127.0.0.1:'+server.address().port+path);
   await pause(350);
  }

  if(path==='/'||path==='/professor'){
   const attachmentSelector=path==='/'?'#attachments':'#chatAttachments';
   const inputSelector=path==='/'?'#fileInput':'#chatFileInput';
   const start=navigationTraffic.length, completedStart=requests.length;
   const initialEmpty=await evaluate(`!document.querySelector('${attachmentSelector} button')&&document.querySelector('${inputSelector}')?.files.length===0`);
   const fixture=join(directory,'attachment-reselect.txt');await writeFile(fixture,'Local text fixture for file-picker reselection.');
   const dom=await send('DOM.getDocument');const inputNode=await send('DOM.querySelector',{nodeId:dom.root.nodeId,selector:inputSelector});
   const uploads=()=>requests.filter(r=>r.path==='/api/files/upload'&&r.method==='POST').length;
   const expectedInput=(await send('DOM.describeNode',{nodeId:inputNode.nodeId})).node.backendNodeId;
   const opener=path==='/'?'#drop':'#chatAttach';
   const chooserStart=chooserEvents.length;
   let clicked=false,matchedInput=false,chooserCount=0;
   await send('Page.setInterceptFileChooserDialog',{enabled:true});
   try{
    clicked=await pointerClick(opener);
    for(let i=0;i<40&&chooserEvents.length===chooserStart;i++)await pause(50);
    const opened=chooserEvents.slice(chooserStart);
    chooserCount=opened.length;
    matchedInput=chooserCount===1&&opened[0].backendNodeId===expectedInput&&
      (opened[0].mode==='selectMultiple'||opened[0].mode==='selectSingle');
    if(matchedInput)await send('DOM.setFileInputFiles',{backendNodeId:expectedInput,files:[fixture]});
   }finally{await send('Page.setInterceptFileChooserDialog',{enabled:false});}
   for(let i=0;i<100;i++){if(await evaluate(`!!document.querySelector('${attachmentSelector} button')`))break;await pause(50);}
   const staged=await evaluate(`document.querySelector('${attachmentSelector}')?.textContent.includes('attachment-reselect.txt')`);
   record(path,'attachment:first-selection','real Chromium file selection','Text file uploaded and staged',staged,staged?'PASS':'FAIL','browser-results.json');
   const removedClick=await pointerClick(attachmentSelector+' button');
   const removed=removedClick&&await evaluate(`!document.querySelector('${attachmentSelector} button')&&document.querySelector('${inputSelector}')?.files.length===0`);
   const initial=uploads();
   await send('DOM.setFileInputFiles',{nodeId:inputNode.nodeId,files:[fixture]});await pause(700);
   const reselected=await evaluate(`document.querySelector('${attachmentSelector}')?.textContent.includes('attachment-reselect.txt')`);
   record(path,'attachment:same-file-reselection','remove then select same local file again','Second upload and staged attachment',JSON.stringify({staged:reselected,requests:uploads()-initial}),reselected&&uploads()>initial?'PASS':'FAIL','browser-results.json');
   const finalRemove=await pointerClick(attachmentSelector+' button');
   const restored=finalRemove&&await evaluate(`!document.querySelector('${attachmentSelector} button')&&document.querySelector('${inputSelector}')?.files.length===0`);
   const localTraffic=navigationTraffic.slice(start),completed=requests.slice(completedStart);
   const receipt=attachmentPickerReceipt({path,controls:snapshot.controls,initialEmpty,staged,removed,reselected,restored,traffic:localTraffic,completed});
   const evidence=JSON.stringify({initialEmpty,staged,removed,reselected,restored,uploads:completed.filter(r=>r.method==='POST'&&r.path==='/api/files/upload').map(r=>r.status),otherWrites:localTraffic.filter(r=>r.method!=='GET'&&r.path!=='/api/files/upload').length});
   record(path,'attachment:picker-inventory','two actual Chromium selections and removals','Two successful isolated uploads, no other write, restored empty attachment area',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(receipt.control,receipt.passed,'Isolated local file upload and reversible staging only; no chat submission or durable production storage certified',evidence);
   const openerReceipt=attachmentOpenerReceipt({path,controls:snapshot.controls,clicked,chooserCount,matchedInput,attached:receipt.passed});
   const openerEvidence=JSON.stringify({clicked,chooserCount,matchedInput,attached:receipt.passed});
   record(path,'attachment:visible-opener','real pointer then intercept Chromium chooser','One chooser for exact hidden input followed by successful uploads and restoration',openerEvidence,openerReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(openerReceipt.control,openerReceipt.passed,'Local chooser opening and attachment staging; no chat delivered',openerEvidence);
  }
  if(path==='/'){
   await checkComputePreference();
   await checkChatInterruption(true,false);
   await navigateAuditDocument({send,evaluate,pause});await pause(350);
   const noObjective=await evaluate("!document.querySelector('#objectivePanel')");
   record(path,'objective:normal-isolation','inspect Normal UI','Objective panel entirely absent',noObjective,noObjective?'PASS':'FAIL','browser-results.json');
   const originalTheme=await evaluate('document.documentElement.dataset.theme');
   const beforeTheme=requests.filter(r=>r.method==='POST').length;
   const choices=await evaluate(`(()=>{const all=[...document.querySelectorAll('button,a[href],input,textarea,select,[role="button"]')];
    return [...document.querySelectorAll('[data-mel-theme-choice]')].map(e=>({theme:e.dataset.melThemeChoice,index:all.indexOf(e)}))})()`);
   for(const choice of choices){
    const opened=await pointerClick('#themeTrigger');
    const expanded=await evaluate("document.querySelector('#themeTrigger').getAttribute('aria-expanded')==='true'");
    const clicked=opened&&expanded&&await pointerClick('[data-mel-theme-choice="'+choice.theme+'"]');
    const result=await evaluate(`(()=>{const chosen=${JSON.stringify(choice.theme)},buttons=[...document.querySelectorAll('[data-mel-theme-choice]')];
     return {applied:document.documentElement.dataset.theme===chosen,persisted:localStorage.getItem('mel.theme.v4')===chosen,
       selected:buttons.filter(e=>e.getAttribute('aria-pressed')==='true').map(e=>e.dataset.melThemeChoice).join()===chosen,
       closed:document.querySelector('#themeTrigger').getAttribute('aria-expanded')==='false',
       focus:document.activeElement?.id==='themeTrigger'};})()`);
    const passed=clicked&&Object.values(result).every(Boolean)&&requests.filter(r=>r.method==='POST').length===beforeTheme;
    record(path,'theme:'+choice.theme,'real pointer selection','Apply only local theme; selected state, focus and persistence agree',JSON.stringify(result),passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(snapshot.controls.find(c=>c.index===choice.index),passed,'Local theme selection, no server mutation',JSON.stringify(result));
   }
   const openTheme=await pointerClick('#themeTrigger');
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   const escapeTheme=await evaluate("document.querySelector('#themeTrigger').getAttribute('aria-expanded')==='false'&&document.activeElement?.id==='themeTrigger'&&!document.querySelector('#themePanelV3').classList.contains('open')");
   const noThemePost=requests.filter(r=>r.method==='POST').length===beforeTheme;
   record(path,'theme:keyboard-dismissal','open and press Escape','Disclosure closes and returns focus without mutation',escapeTheme,openTheme&&escapeTheme&&noThemePost?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(snapshot.controls.find(c=>c.id==='themeTrigger'),openTheme&&escapeTheme&&noThemePost,'Open and dismiss local theme menu',String(escapeTheme));
   const reopened=await pointerClick('#themeTrigger');
   const lastChoiceFocused=await evaluate(`(()=>{
    const option=[...document.querySelectorAll('#themePanelV3 [data-mel-theme-choice]')].at(-1);
    option?.focus();
    return !!option&&document.activeElement===option&&document.querySelector('#themeTrigger').getAttribute('aria-expanded')==='true';
   })()`);
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
   const tabExit=await evaluate(`({
    focus:document.activeElement?.id,
    closed:document.querySelector('#themeTrigger').getAttribute('aria-expanded')==='false'&&!document.querySelector('#themePanelV3').classList.contains('open'),
    theme:document.documentElement.dataset.theme
   })`);
   const tabPassed=reopened&&lastChoiceFocused&&tabExit.closed&&tabExit.focus==='melAvatar'&&
     tabExit.theme===choices.at(-1)?.theme&&requests.filter(r=>r.method==='POST').length===beforeTheme;
   record(path,'theme:tab-exit','Tab from the last theme','Close the menu and move focus to the avatar without changing the theme or posting a request',JSON.stringify(tabExit),tabPassed?'PASS':'FAIL','browser-results.json');
   const last=await evaluate('document.documentElement.dataset.theme');
   await navigateAuditDocument({send,evaluate,pause});
   const restored=await evaluate('document.documentElement.dataset.theme');
   record(path,'theme:reload','reload Normal page','Selected theme remains after reload',restored,restored===last?'PASS':'FAIL','browser-results.json');
   if(choices.some(c=>c.theme===originalTheme)){
    await pointerClick('#themeTrigger');await pointerClick('[data-mel-theme-choice="'+originalTheme+'"]');
   }
   const navigationStart=navigationTraffic.length;
   const previous=(await send('Page.getFrameTree')).frameTree.frame.loaderId;
   const fullClicked=await pointerClick('#full');
   const fullDestination=fullClicked&&await observePointerDocument({send,evaluate,pause},previous,'/professor',"document.querySelector('#nav')&&document.querySelector('#chatForm')");
   await pause(100);
   const fullReceipt=normalFullNavigationReceipt({controls:snapshot.controls,clicked:fullClicked,destination:fullDestination,traffic:navigationTraffic.slice(navigationStart)});
   const fullEvidence=JSON.stringify({clicked:fullClicked,destination:fullDestination,commandRisk:fullReceipt.commandRisk});
   record(path,'document-link:full-mode','real pointer navigation','Professor document newly committed, no command',fullEvidence,fullReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(fullReceipt.control,fullReceipt.passed,'Local Normal to Professor navigation only',fullEvidence);
   await navigateAuditDocument({send,evaluate,pause},'http://127.0.0.1:'+server.address().port+path);
   await pause(350);
  }
  if(path==='/professor'){
   // Removed controls are intentionally absent, not a browser exception.
   // Keep the remaining activity-panel pointer, scroll and reload tests below.
   const absent=await evaluate("!document.querySelector('#objectivePanel,#objectiveShow,#chatCapabilityHelp,#chatCapRefresh,#councilOwner,#max2MandateDialog')");
   record(path,'cleanup:retired-panels','inspect Professor UI','All retired controls absent',absent,absent?'PASS':'FAIL','browser-results.json');
   await navigateAuditDocument({send,evaluate,pause});
   for(const width of [1440,390,768]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:width!==1440});
    await pause(120);
    // The full interface deliberately opens on chat. On narrow screens the
    // quick controls belong to Overview, accessible through the More menu.
    // Navigate there by actual pointer interaction, not by forcing CSS.
    if(width!==1440&&await evaluate("document.querySelector('.view.active')?.dataset.panel")!=='overview'){
     const opened=await pointerClick('#mobileMoreNav');
     const clicked=opened&&await pointerClick('#mobileMoreMenu [data-jump="overview"]');
     const active=await evaluate("document.querySelector('.view.active')?.dataset.panel");
     record(path,'cleanup:overview-navigation:'+width,'open More and select Overview','Overview active via visible pointer',active,clicked&&active==='overview'?'PASS':'FAIL','browser-results.json');
     await pause(100);
    }
    const state=await evaluate(`(()=>{
     const mobile=${width!==1440};
     const max=document.querySelector(mobile?'#mobileMax':'#melFullMax');
     const alternate=document.querySelector(mobile?'#melFullMax':'#mobileMax');
     return {visible:!!max?.getClientRects().length,alternateHidden:!alternate?.getClientRects().length,
      disabled:max?.disabled===true,label:max?.textContent.trim(),
      clean:!document.querySelector('.advanced-controls,#melFullCycle,#mobileStartCycle'),
      quota:!!document.querySelector('#pcMode + .cloud-quota #neuronBudget')};
     })()`);
    record(path,'cleanup:primary-controls:'+width,'measure real Chromium layout without launching','One guarded MAX start, quota beside Companion',JSON.stringify(state),
     state.visible&&state.alternateHidden&&state.disabled&&state.label==='Démarrer MAX'&&state.clean&&state.quota?'PASS':'FAIL','browser-results.json');
   }
   // Replay only a labelled historical notification in the local browser.
   // No Council action or production command may be invoked.
   for(const width of [1440,390]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:width!==1440});
    await navigateAuditDocument({send,evaluate,pause});
    const result=await evaluate(`(()=>{
     show('chat');
     const key='council-local-audit-'+${width},at=Date.now();
     showCoreMessages([{key,title:'Notification historique de test',text:'Exemple local, aucune mission lancée.',at}],at);
     const notice=document.querySelector('[data-core-key="'+key+'"]'),button=notice?.querySelector('button');
     if(button?.textContent!=='Voir l’activité')return {opened:false};
     button.click();
     const panel=document.querySelector(${width===1440?"'#desktopActivityPanel'":"'#mobileActivityPanel'"});
     const visible=!!panel?.getClientRects().length&&!panel.hidden;
     return {opened:visible,view:document.querySelector('.view.active')?.dataset.panel,label:button.textContent};
    })()`);
    record(path,'cleanup:historical-notice:'+width,'open Activity from labelled local notification','Surviving Activity panel opens; mobile switches to overview',JSON.stringify(result),
      result.opened&&result.label==='Voir l’activité'&&(width===1440||result.view==='overview')?'PASS':'FAIL','browser-results.json');
   }
   await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
   await navigateAuditDocument({send,evaluate,pause});
   // Verify the exact surviving local controls without executing a mission,
   // clearing work or certifying the remote Activity payload.
   const activityState=async(trigger,panel,expanded)=>evaluate(`(()=>{
     const t=document.querySelector(${JSON.stringify(trigger)}),p=document.querySelector(${JSON.stringify(panel)});
     return Boolean(t&&p&&t.getAttribute('aria-controls')===p.id&&t.getAttribute('aria-expanded')===${JSON.stringify(String(expanded))}
       &&p.hidden===${!expanded}&&Boolean(p.getClientRects().length)===${expanded});
   })()`);
   const localButton=async(id,before,after,description)=>{
     const start=navigationTraffic.length;
     const clicked=await pointerClick('#'+id);await pause(120);
     const observed=before===true&&await after();
     const receipt=localControlReceipt({controls:snapshot.controls,id,clicked,observed,traffic:navigationTraffic.slice(start)});
     const evidence=JSON.stringify({clicked,observed,commandRisk:receipt.commandRisk});
     record(path,'activity:'+id,'real browser pointer click',description,evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(receipt.control,receipt.passed,description,evidence);
     return receipt.passed;
   };
   await localButton('melFullActivity',await activityState('#melFullActivity','#desktopActivityPanel',false),
     async()=>await activityState('#melFullActivity','#desktopActivityPanel',true)&&await evaluate("document.activeElement?.id==='desktopActivityClose'"),
     'Open Activity panel and place focus on close; live contents not certified');
   await localButton('desktopActivityClose',await activityState('#melFullActivity','#desktopActivityPanel',true),
     async()=>await activityState('#melFullActivity','#desktopActivityPanel',false)&&await evaluate("document.activeElement?.id==='melFullActivity'"),
     'Close Activity panel with focus restored, no operational effect');
   await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
   await navigateAuditDocument({send,evaluate,pause});
   const overviewOpened=await pointerClick('#mobileMoreNav')&&await pointerClick('#mobileMoreMenu [data-jump="overview"]');
   await pause(120);
   const mobileStart=navigationTraffic.length;
   const mobileBefore=overviewOpened&&await activityState('#mobileActivityAutonomy','#mobileActivityPanel',false);
   const mobileOpened=await pointerClick('#mobileActivityAutonomy');await pause(120);
   const mobileExpanded=await activityState('#mobileActivityAutonomy','#mobileActivityPanel',true);
   const mobileClosed=await pointerClick('#mobileActivityAutonomy');await pause(120);
   const mobileCollapsed=await activityState('#mobileActivityAutonomy','#mobileActivityPanel',false);
   const mobileReceipt=localControlReceipt({controls:snapshot.controls,id:'mobileActivityAutonomy',
     clicked:mobileOpened&&mobileClosed,observed:mobileBefore&&mobileExpanded&&mobileCollapsed,
     traffic:navigationTraffic.slice(mobileStart)});
   const mobileEvidence=JSON.stringify({mobileBefore,mobileOpened,mobileExpanded,mobileClosed,mobileCollapsed,commandRisk:mobileReceipt.commandRisk});
   record(path,'activity:mobileActivityAutonomy','real browser pointer toggle','Expand and collapse mobile Activity with matching ARIA state, no operational effect',mobileEvidence,mobileReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(mobileReceipt.control,mobileReceipt.passed,'Local mobile Activity toggle only',mobileEvidence);
   // Learning details are local disclosure only, not a claim about XP or a model.
   const learningStart=navigationTraffic.length;
   const learningBefore=await evaluate("document.querySelector('#learningChip')?.getAttribute('aria-expanded')==='false'&&!document.querySelector('#learningDetails')?.getClientRects().length");
   const learningClicked=await pointerClick('#learningChip');await pause(80);
   const learningOpened=await evaluate("document.querySelector('#learningChip')?.getAttribute('aria-controls')==='learningDetails'&&document.querySelector('#learningChip')?.getAttribute('aria-expanded')==='true'&&!!document.querySelector('#learningDetails')?.getClientRects().length&&document.activeElement?.id==='learningChip'");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   const learningClosed=await evaluate("document.querySelector('#learningChip')?.getAttribute('role')==='button'&&document.querySelector('#learningChip')?.getAttribute('aria-expanded')==='false'&&!document.querySelector('#learningDetails')?.getClientRects().length&&document.activeElement?.id==='learningChip'");
   const learningReceipt=learningDisclosureReceipt({controls:snapshot.controls,clicked:learningClicked,opened:learningBefore&&learningOpened,keyboardClosed:learningClosed,traffic:navigationTraffic.slice(learningStart)});
   const learningEvidence=JSON.stringify({learningBefore,learningClicked,learningOpened,learningClosed,commandRisk:learningReceipt.commandRisk});
   record(path,'activity:learningDetails','real pointer and keyboard','Open learning details and close with Enter, state/focus consistent, no qualification of XP',learningEvidence,learningReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(learningReceipt.control,learningReceipt.passed,'Local disclosure only; XP and learning service not certified',learningEvidence);
   await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
   await navigateAuditDocument({send,evaluate,pause});
   const quotaHidden=await evaluate("document.querySelector('#neuronAddDay')?.hidden===true&&!document.querySelector('#neuronAddDay')?.getClientRects().length");
   record(path,'cleanup:unverified-cloud-quota','inspect initial unverified quota','Extra-day action is hidden until a valid low quota is proven',quotaHidden,quotaHidden?'PASS':'FAIL','browser-results.json');
   // Real keyboard navigation within Development/Manual consultation.
   // Preview only: no work job, model consultation or control command.
   const beforeWork=requests.filter(r=>r.method==='POST'&&['/api/work/jobs','/api/gen2/augmentio/fanout'].includes(r.path)).length;
   const moreOpened=await pointerClick('#mobileMoreNav');
   const workOpened=moreOpened&&await pointerClick('#mobileMoreMenu [data-open-mode="development"]');
   const privacy=await evaluate(`(()=>{const dev=document.querySelector('[data-mode-panel="development"]');return {
     visible:!!dev?.getClientRects().length&&!dev.hidden,consent:!!document.querySelector('#workComputerInterpretConsent'),
     noCouncil:!document.querySelector('#workComputerShareText'),noStaticProgress:!dev?.textContent.includes('Cycle d’évolution'),
     checkboxOff:document.querySelector('#workComputerInterpretConsent')?.checked===false};})()`);
   record(path,'cleanup:work-privacy','open Development from visible menu','Work visible with explicit interpretation consent and no Council sharing/static progress',JSON.stringify(privacy),
     workOpened&&privacy.visible&&privacy.consent&&privacy.noCouncil&&privacy.noStaticProgress&&privacy.checkboxOff?'PASS':'FAIL','browser-results.json');
   await evaluate("document.querySelector('#melUnifiedTabs [data-mode=development]').focus()");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
   const consultation=await evaluate(`(()=>{const tab=document.querySelector('#melUnifiedTabs [data-mode="meeting"]');
     return document.activeElement===tab&&tab.getAttribute('aria-selected')==='true'&&
       !!document.querySelector('[data-mode-panel="meeting"]')?.getClientRects().length&&
       document.querySelector('[data-mode-panel="development"]')?.hidden===true;})()`);
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
   const returned=await evaluate("document.activeElement?.dataset.mode==='development'&&document.activeElement.getAttribute('aria-selected')==='true'&&document.querySelector('[data-mode-panel=meeting]').hidden===true");
   const mutations=requests.filter(r=>r.method==='POST'&&['/api/work/jobs','/api/gen2/augmentio/fanout'].includes(r.path)).length-beforeWork;
   record(path,'cleanup:development-keyboard','ArrowLeft and ArrowRight through tabs','Keyboard focus and selected panel agree, no job or consultation submitted',JSON.stringify({consultation,returned,mutations}),
     consultation&&returned&&mutations===0?'PASS':'FAIL','browser-results.json');
   // Qualify each exact tab as a local selection, separately from any real
   // model consultation or job execution. The keyboard test above leaves
   // Development selected, so both pointer clicks must change state.
   for(const [id,mode] of [['melUnifiedMeetingTab','meeting'],['melUnifiedDevelopmentTab','development']]){
    const before=await evaluate("document.querySelector('#melUnifiedTabs [aria-selected=true]')?.dataset.mode");
    const start=navigationTraffic.length;
    const clicked=await pointerClick('#'+id);await pause(100);
    const observed=await evaluate(`(()=>{const mode=${JSON.stringify(mode)};
      const tabs=[...document.querySelectorAll('#melUnifiedTabs [data-mode]')];
      const panels=[...document.querySelectorAll('[data-mode-panel]')];
      return document.querySelector('.view.active')?.dataset.panel==='multi' &&
        tabs.length===2 && tabs.every(t=>t.getAttribute('aria-selected')===String(t.dataset.mode===mode)&&t.tabIndex===(t.dataset.mode===mode?0:-1)) &&
        panels.length===2 && panels.every(p=>p.hidden===(p.dataset.modePanel!==mode) && Boolean(p.getClientRects().length)===(p.dataset.modePanel===mode));
    })()`);
    const changed=before!==mode&&observed;
    const receipt=localControlReceipt({controls:snapshot.controls,id,clicked,observed:changed,traffic:navigationTraffic.slice(start)});
    const evidence=JSON.stringify({before,mode,clicked,observed,commandRisk:receipt.commandRisk});
    record(path,'tab:'+id,'real browser pointer click','Exact active tab, visible matching panel, no command-risk request',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Local tab selection only; no consultation or job executed',evidence);
    if(mode==='meeting'){
     await checkDraft('multiInput','#multiOut',null,true);
     // Closed select + actual key presses: change and restore local options.
     // No click on the consultation action, no inferred provider capability.
     for(const id of ['multiN','multiTeacher']){
      const selector='#'+id;
      const initial=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return {value:e.value,index:e.selectedIndex,count:e.options.length,output:document.querySelector('#multiOut').textContent}})()`);
      const start=navigationTraffic.length;
      const focused=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e?.getClientRects().length||e.disabled)return false;e.focus();return document.activeElement===e})()`);
      const forward=initial.index+1<initial.count;
      const key=async(next)=>{const k=next?'ArrowDown':'ArrowUp',code=next?40:38;await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k,windowsVirtualKeyCode:code});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k,windowsVirtualKeyCode:code});};
      if(focused)await key(forward);
      const changed=await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
      if(focused&&changed!==initial.value)await key(!forward);
      await pause(100);
      const final=await evaluate(`(()=>({value:document.querySelector(${JSON.stringify(selector)}).value,output:document.querySelector('#multiOut').textContent}))()`);
      const receipt=consultationOptionReceipt({controls:snapshot.controls,id,focused,before:initial.value,changed,restored:final.value,unchangedOutput:final.output===initial.output,traffic:navigationTraffic.slice(start)});
      const evidence=JSON.stringify({focused,before:initial.value,changed,restored:final.value,unchangedOutput:final.output===initial.output,commandRisk:receipt.commandRisk});
      record(path,'consultation-option:'+id,'real keyboard selection and restore','Selection changed/restored with output untouched and no consultation',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
      linkLocalReceipt(receipt.control,receipt.passed,'Local option selection only; no model/Teacher invoked',evidence);
     }
    }
    else{
     await checkComputerRefresh('workRefresh');
     await checkComputerSelection(true);
     await checkDraft('workGoal','#workOut',null,true);
     const blank=await evaluate("document.querySelector('#workGoal').value.trim()===''");
     const emptyStart=navigationTraffic.length;
     const emptyClicked=blank&&await pointerClick('#workCreate');
     const emptyRefused=await evaluate("document.activeElement?.id==='workGoal'&&document.querySelector('#workGoalFeedback').textContent.length>0&&document.querySelector('#workCreate').disabled===false");
     await pause(100);
     const emptyRisk=navigationTraffic.slice(emptyStart).filter(r=>r.operation_class!=='HTTP_READ').length;
     record(path,'work:empty-goal','click prepare with empty goal','Local validation and focus; no job, not proof of preparation',JSON.stringify({blank,emptyClicked,emptyRefused,commandRisk:emptyRisk}),blank&&emptyClicked&&emptyRefused&&emptyRisk===0?'PASS':'FAIL','browser-results.json');
     const openStart=navigationTraffic.length;
     const openClicked=await pointerClick('#workComputerOpen');await pause(450);
     const openObserved=await evaluate("document.querySelector('.view.active')?.dataset.panel==='computer'");
     const openRisk=navigationTraffic.slice(openStart).filter(r=>r.method!=='GET'||r.operation_class!=='HTTP_READ').length;
     const openControl=snapshot.controls.find(c=>c.id==='workComputerOpen'&&!c.disabled&&c.panel==='multi');
     const openPassed=Boolean(openControl&&openClicked&&openObserved&&openRisk===0);
     const openEvidence=JSON.stringify({openClicked,openObserved,openRisk});
     record(path,'companion:open-computer','real pointer navigation','Computer panel opened; no command',openEvidence,openPassed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(openControl,openPassed,'Navigation only, no command or physical proof',openEvidence);

    }
   }
   await navigateAuditDocument({send,evaluate,pause});
   await pause(100);
  }
  if(path==='/professor'){
   for(const view of await evaluate('[...document.querySelectorAll("#nav [data-view]")].map(e=>e.dataset.view)')){
    const start=navigationTraffic.length;
    const directClicked=await pointerClick('#nav button[data-view="'+view+'"]');
    let clicked=directClicked;
    if(!clicked){const opened=await pointerClick('#mobileMoreNav');clicked=opened&&await pointerClick('#mobileMoreMenu [data-jump="'+view+'"]');}
    const result=await evaluate(`({active:document.querySelector('.view.active')?.dataset.panel,title:document.querySelector('#viewTitle')?.textContent})`);
    await pause(100);
    const receipt=directNavigationReceipt({controls:snapshot.controls,view,directClicked,active:result.active,traffic:navigationTraffic.slice(start)});
    const evidence={active:result.active,directClicked,commandRisk:receipt.commandRisk,registryReads:receipt.registryReads};
    record(path,'navigation:'+view,'visible browser pointer click','Requested section visible',JSON.stringify(evidence),clicked&&result.active===view?'PASS':'FAIL','browser-results.json');
    // A fallback via Plus cannot certify the direct nav button. Unknown
    // traffic leaves the inventory row BLOCKED; visibility alone is not
    // proof of a read-only local interaction or a durable service result.
    linkLocalReceipt(receipt.control,receipt.passed,'Local direct navigation only; no command-risk request observed',JSON.stringify(evidence));
   }
   // Select an inert local file, not a ChatGPT archive; never pre-audit or import.
   let memoryOpened=await pointerClick('#nav button[data-view="memory"]');
   if(!memoryOpened){const opened=await pointerClick('#mobileMoreNav');memoryOpened=opened&&await pointerClick('#mobileMoreMenu [data-jump="memory"]');}
   await pause(300);
   const archiveStart=navigationTraffic.length;
   const archiveState=()=>evaluate("(()=>{const e=document.querySelector('#chatgptFile');return {active:document.querySelector('.view.active')?.dataset.panel==='memory',files:[...e.files].map(f=>({name:f.name,size:f.size})),importDisabled:document.querySelector('#chatgptImport').disabled,verdict:document.querySelector('#chatgptJourneyVerdict').textContent}})()");
   const archiveInitial=await archiveState();
   const archiveFixture=join(directory,'local-audit-inert.json');await writeFile(archiveFixture,'{}');
   const archiveDom=await send('DOM.getDocument');
   const archiveInput=await send('DOM.querySelector',{nodeId:archiveDom.root.nodeId,selector:'#chatgptFile'});
   const archiveBackend=(await send('DOM.describeNode',{nodeId:archiveInput.nodeId})).node.backendNodeId;
   const archiveChooserStart=chooserEvents.length;
   let archiveClicked=false,archiveMatched=false;
   await send('Page.setInterceptFileChooserDialog',{enabled:true});
   try{
    archiveClicked=memoryOpened&&await pointerClick('#chatgptFile');
    for(let i=0;i<40&&chooserEvents.length===archiveChooserStart;i++)await pause(50);
    const opened=chooserEvents.slice(archiveChooserStart);
    archiveMatched=opened.length===1&&opened[0].backendNodeId===archiveBackend&&opened[0].mode==='selectSingle';
    if(archiveMatched)await send('DOM.setFileInputFiles',{backendNodeId:archiveBackend,files:[archiveFixture]});
   }finally{await send('Page.setInterceptFileChooserDialog',{enabled:false});}
   const archiveSelected=await archiveState();
   // Cleanup the audit-only selection; this is not a user-facing erase control.
   if(archiveMatched)await evaluate("document.querySelector('#chatgptFile').value=''");
   const archiveCleared=await archiveState();
   await pause(100);
   const archiveReceipt=memoryArchivePickerReceipt({controls:snapshot.controls,clicked:archiveClicked,matched:archiveMatched,
    initial:archiveInitial,selected:archiveSelected,cleared:archiveCleared,traffic:navigationTraffic.slice(archiveStart)});
   const archiveEvidence=JSON.stringify({archiveClicked,archiveMatched,archiveInitial,archiveSelected,archiveCleared,commandRisk:archiveReceipt.commandRisk});
   record(path,'memory:local-archive-picker','real pointer file chooser, select inert JSON then audit cleanup','Local selection requests pre-audit; import stays disabled; no upload',archiveEvidence,archiveReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(archiveReceipt.control,archiveReceipt.passed,'Local file selection only, not pre-audit or import',archiveEvidence);
   // Real authenticated pre-audit endpoint, with synthetic JSON only. No
   // archive import, D1 write or provider simulation. The local server holds
   // the actual preview request briefly so the in-flight lock is observable.
   const previewPositive=join(directory,'local-audit-preview-mapping.json');
   const previewNegative=join(directory,'local-audit-preview-empty.json');
   await writeFile(previewPositive,JSON.stringify([{id:'local-audit-only',mapping:{a:{id:'a',parent:null,message:{id:'local-message',author:{role:'user'},content:{parts:['LOCAL AUDIT FIXTURE']}}}}}]));
   await writeFile(previewNegative,JSON.stringify({conversations:[]}));
   const previewStart=navigationTraffic.length,previewCompleted=requests.length;
   const previewState=()=>evaluate("(()=>({busy:chatgptArchiveBusy,fileDisabled:document.querySelector('#chatgptFile').disabled,preauditDisabled:document.querySelector('#chatgptPreaudit').disabled,importDisabled:document.querySelector('#chatgptImport').disabled,tag:document.querySelector('#chatgptJourneyState').textContent,official:document.querySelector('#chatgptPreOfficial').textContent,conversations:document.querySelector('#chatgptPreConversations').textContent,messages:document.querySelector('#chatgptPreMessages').textContent,coverage:document.querySelector('#chatgptPreCoverage').textContent,prepared:!!chatgptPrepared,exact:chatgptArchivePreparedForSelection()}))()");
   await send('DOM.setFileInputFiles',{backendNodeId:archiveBackend,files:[previewPositive]});
   let positiveClick=false,locked=false,lockedState=null;
   holdArchivePreview=true;
   try{
    positiveClick=await pointerClick('#chatgptPreaudit');
    for(let i=0;i<40&&!navigationTraffic.slice(previewStart).some(r=>r.operation_class==='ARCHIVE_PREVIEW_READ');i++)await pause(50);
    lockedState=await previewState();locked=lockedState.busy&&lockedState.fileDisabled&&lockedState.preauditDisabled&&lockedState.importDisabled&&!lockedState.prepared;
   }finally{holdArchivePreview=false;}
   for(let i=0;i<100;i++){if(!(await previewState()).busy)break;await pause(50);}
   const accepted=await previewState();
   const positive=accepted.tag==='PRÉ-AUDIT OK'&&accepted.official==='OUI'&&accepted.conversations==='1'&&accepted.messages==='1'&&accepted.coverage==='OUI'&&!accepted.importDisabled&&accepted.exact&&!accepted.fileDisabled&&!accepted.preauditDisabled;
   await send('DOM.setFileInputFiles',{backendNodeId:archiveBackend,files:[previewNegative]});
   const changed=await previewState();
   const invalidated=changed.importDisabled&&!changed.prepared&&!changed.exact&&changed.official==='—'&&changed.conversations==='—'&&changed.messages==='—'&&changed.coverage==='—'&&changed.tag==='À PRÉ-AUDITER';
   const negativeClick=await pointerClick('#chatgptPreaudit');
   for(let i=0;i<100;i++){if(!(await previewState()).busy)break;await pause(50);}
   const rejected=await previewState();
   const negative=rejected.tag==='SOURCE INCOMPLÈTE'&&rejected.official==='NON / NON PROUVÉ'&&rejected.conversations==='0'&&rejected.messages==='0'&&rejected.coverage==='NON'&&rejected.importDisabled&&!rejected.exact&&!rejected.fileDisabled&&!rejected.preauditDisabled;
   await evaluate("(()=>{const e=document.querySelector('#chatgptFile');e.value='';e.dispatchEvent(new Event('change'))})()");
   await pause(100);
   const previewReceipt=memoryArchivePreviewReceipt({controls:snapshot.controls,positiveClick,locked,positive,invalidated,negativeClick,negative,
    traffic:navigationTraffic.slice(previewStart),completed:requests.slice(previewCompleted)});
   const previewEvidence=JSON.stringify({positiveClick,locked,positive,invalidated,negativeClick,negative,lockedState,accepted,changed,rejected,risk:previewReceipt.risk,reads:previewReceipt.reads,statuses:previewReceipt.statuses});
   record(path,'memory:real-archive-preview','real pointer clicks and real local API, synthetic inputs','Positive and negative preview, file change invalidates prior receipt, locked while pending, no import',previewEvidence,previewReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(previewReceipt.control,previewReceipt.passed,'Real local preview only; no durable archive import or corpus coverage certified',previewEvidence);
   // Actual SQL import/backfill on a fresh isolated database, not production
   // D1. Only the exact fixture and bounded backfill may access this binding.
   const importFile=join(directory,'local-audit-import.json');
   await writeFile(importFile,JSON.stringify(localMemoryArchiveFixture));
   await send('DOM.setFileInputFiles',{backendNodeId:archiveBackend,files:[importFile]});
   const importPreviewClicked=await pointerClick('#chatgptPreaudit');
   for(let i=0;i<100;i++){if(!(await previewState()).busy)break;await pause(50);}
   const importPreview=await previewState();
   const previewQualified=importPreviewClicked&&importPreview.exact&&importPreview.conversations==='1'&&importPreview.messages==='2'&&
    await evaluate("document.querySelector('#chatgptPreAttachments').textContent==='1'&&document.querySelector('#chatgptPreBinary').textContent==='1'&&!document.querySelector('#chatgptImport').disabled");
   memoryAuditDB=sqliteD1();await migrate(memoryAuditDB);
   const count=async(table)=>Number((await memoryAuditDB.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n);
   const initiallyEmpty=(await count('conversations'))===0&&(await count('archive_messages'))===0&&(await count('memory_candidates'))===0;
   const importStart=navigationTraffic.length,importCompleted=requests.length;
   let importClicked=false,finished=false,stored=null,importFinishedState=null,refreshClicked=false,refreshObserved=false,refreshReceipt=null;
   memoryAuditActive=true;
   try{
    importClicked=initiallyEmpty&&previewQualified&&await pointerClick('#chatgptImport');
    for(let i=0;i<160;i++){if(!(await previewState()).busy)break;await pause(50);}
    importFinishedState=await evaluate("(()=>{let result=null;try{result=JSON.parse(document.querySelector('#chatgptOut').textContent)}catch{}return {tag:document.querySelector('#chatgptJourneyState').textContent,complete:result?.verdict?.complete===true,coverage:result?.archive?.full_archive_confirmed===true,remaining:result?.memory?.remaining_eligible_messages,attachments:result?.archive?.attachment_index?.indexed_descriptors,imported:result?.import?.ok===true}})()");
    finished=importFinishedState.tag==='MEL-MEM-05 COMPLET'&&importFinishedState.complete&&importFinishedState.coverage&&importFinishedState.remaining===0&&importFinishedState.attachments===1&&importFinishedState.imported;
    const rows=(await memoryAuditDB.prepare('SELECT id,conversation_id,content FROM archive_messages ORDER BY id').all()).results;
    const candidates=(await memoryAuditDB.prepare('SELECT message_id,content FROM memory_candidates ORDER BY message_id').all()).results;
    const exact=rows.length===2&&rows.every(r=>r.conversation_id==='chatgpt:local-browser-memory-fixture')&&
     rows.map(r=>r.content).join('|')==='LOCAL AUDIT USER|LOCAL AUDIT ASSISTANT'&&JSON.stringify(rows.map(r=>[r.id,r.content]))===JSON.stringify(candidates.map(r=>[r.message_id,r.content]));
    stored={conversations:await count('conversations'),messages:await count('archive_messages'),candidates:await count('memory_candidates'),exact};
    const importReceipt=memoryArchiveImportReceipt({controls:snapshot.controls,previewQualified,clicked:importClicked,finished,stored,
     traffic:navigationTraffic.slice(importStart),completed:requests.slice(importCompleted)});
    const importEvidence=JSON.stringify({initiallyEmpty,previewQualified,importClicked,finished,importFinishedState,stored,risk:importReceipt.risk,writes:importReceipt.writes,reads:importReceipt.reads,statuses:importReceipt.statuses});
    record(path,'memory:isolated-sql-import','real browser command, scoped SQLite, actual worker routes','Exact fixture stored and memory synchronized; no other command',importEvidence,importReceipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(importReceipt.control,importReceipt.passed,'Real isolated SQL archive import and backfill; production D1 not certified',importEvidence);
    memoryAuditVerified=importReceipt.passed;
    const refreshStart=navigationTraffic.length,refreshCompleted=requests.length;
    refreshClicked=await pointerClick('#chatgptStatusRefresh');
    for(let i=0;i<100;i++){if(requests.slice(refreshCompleted).some(r=>r.path==='/api/gen2/import/chatgpt-status'&&r.status===200))break;await pause(50);}
    await pause(100);
    refreshObserved=await evaluate("document.querySelector('#chatgptServerState').textContent==='ACTIF'&&document.querySelector('#chatgptServerConversations').textContent==='1'&&document.querySelector('#chatgptServerMessages').textContent==='2'&&document.querySelector('#chatgptServerAttachments').textContent==='1'&&document.querySelector('#chatgptServerFull').textContent==='CONFIRMÉE'");
    const refreshTraffic=navigationTraffic.slice(refreshStart);
    const refreshRead=requests.slice(refreshCompleted).filter(r=>r.method==='GET'&&r.path==='/api/gen2/import/chatgpt-status'&&r.operation_class==='ARCHIVE_LOCAL_READ'&&r.status===200).length===1;
    // The local read is scoped separately from navigation; no write allowed.
    refreshReceipt=localControlReceipt({controls:snapshot.controls,id:'chatgptStatusRefresh',clicked:refreshClicked,observed:memoryAuditVerified&&refreshObserved&&refreshRead,
     traffic:refreshTraffic.map(r=>r.operation_class==='ARCHIVE_LOCAL_READ'&&r.method==='GET'?{...r,operation_class:'HTTP_READ'}:r)});
    const refreshEvidence=JSON.stringify({refreshClicked,refreshObserved,refreshRead,risk:refreshReceipt.commandRisk});
    record(path,'memory:isolated-status-refresh','real pointer and isolated SQL-backed GET','Exact persisted counts and coverage shown; no command',refreshEvidence,refreshReceipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(refreshReceipt.control,refreshReceipt.passed,'Actual isolated archive status only; production identity not certified',refreshEvidence);
    // Bind only exact GET status/export to the same disposable database.
    // The exported file is read and cryptographically verified, then deleted
    // with the Chromium audit directory; no owner data or external upload.
    const memorySchema=GEN2_SCHEMA.find(sql=>sql.startsWith('CREATE TABLE IF NOT EXISTS memories ('));
    if(!memorySchema)throw Error('LOCAL_MEMORY_SCHEMA_MISSING');
    await memoryAuditDB.prepare(memorySchema).run();
    await memoryAuditDB.prepare('INSERT INTO memories(created_at,content,source,provenance) VALUES(?,?,?,?)')
     .bind(1700001002,'LOCAL AUDIT MEMORY','local-audit','local-audit').run();
    const portableRows=async()=>JSON.stringify({
     memories:(await memoryAuditDB.prepare('SELECT * FROM memories ORDER BY id').all()).results,
     conversations:(await memoryAuditDB.prepare('SELECT * FROM conversations ORDER BY id').all()).results,
     archive_messages:(await memoryAuditDB.prepare('SELECT * FROM archive_messages ORDER BY id').all()).results});
    const portableBefore=await portableRows();
    memoryPortableAuditActive=true;
    const memoryReadStart=navigationTraffic.length,memoryCompleted=requests.length;
    const memoryClicked=await pointerClick('#memoryRefresh');
    for(let i=0;i<100;i++){if(requests.slice(memoryCompleted).some(r=>r.path==='/api/memory/status'&&r.operation_class==='MEMORY_LOCAL_PORTABLE_READ'))break;await pause(50);}
    await pause(150);
    const memoryRendered=await evaluate("(()=>{try{return JSON.parse(document.querySelector('#memoryOut').textContent)}catch{return null}})()");
    const memoryObserved=memoryRendered?.status==='ONLINE'&&memoryRendered.counts_verified===true&&memoryRendered.memory_count===1&&memoryRendered.archive_count===2&&memoryRendered.conversation_count===1;
    const memoryReceipt=localMemoryPortableReceipt({controls:snapshot.controls,id:'memoryRefresh',clicked:memoryClicked,observed:memoryObserved,unchanged:portableBefore===await portableRows(),traffic:navigationTraffic.slice(memoryReadStart),completed:requests.slice(memoryCompleted)});
    const memoryEvidence=JSON.stringify({memoryClicked,memoryObserved,counts:memoryRendered?{status:memoryRendered.status,memory:memoryRendered.memory_count,archive:memoryRendered.archive_count,conversations:memoryRendered.conversation_count}:null,risk:memoryReceipt.risk,reads:memoryReceipt.reads,statuses:memoryReceipt.statuses});
    record(path,'memory:verified-count-refresh','real pointer, scoped real SQL status','Exact verified counts, no command',memoryEvidence,memoryReceipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(memoryReceipt.control,memoryReceipt.passed,'Actual isolated memory counts; no production D1 certified',memoryEvidence);
    const downloadPath=join(directory,'memory-download');await mkdir(downloadPath);
    await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath,eventsEnabled:true});
    const exportStart=navigationTraffic.length,exportCompleted=requests.length;
    let exportClicked=false,downloaded=null;
    try{
     exportClicked=await pointerClick('[data-panel="memory"] a[href="/api/export"]');
     for(let i=0;i<100;i++){const files=(await readdir(downloadPath)).filter(name=>/^meliturgos-memory-\d{4}-\d{2}-\d{2}\.json$/.test(name));if(files.length===1){downloaded=JSON.parse(await readFile(join(downloadPath,files[0]),'utf8'));break;}await pause(50);}
    }finally{await send('Browser.setDownloadBehavior',{behavior:'deny'});}
    const manifest=downloaded?await verifyPortableMemorySnapshot(downloaded):null;
    const exportObserved=manifest?.ok===true&&manifest.complete===true&&manifest.total_records===4&&downloaded.owner==='local-audit'&&
     downloaded.memories.length===1&&downloaded.memories[0].content==='LOCAL AUDIT MEMORY'&&downloaded.conversations.length===1&&
     downloaded.conversations[0].id==='chatgpt:local-browser-memory-fixture'&&downloaded.archive_messages.length===2&&
     downloaded.archive_messages.every(r=>r.conversation_id==='chatgpt:local-browser-memory-fixture')&&
     downloaded.archive_messages.map(r=>r.content).sort().join('|')==='LOCAL AUDIT ASSISTANT|LOCAL AUDIT USER';
    const exportReceipt=localMemoryPortableReceipt({controls:snapshot.controls,id:'export',clicked:exportClicked,observed:exportObserved,unchanged:portableBefore===await portableRows(),traffic:navigationTraffic.slice(exportStart),completed:requests.slice(exportCompleted)});
    const exportEvidence=JSON.stringify({exportClicked,exportObserved,manifestVerified:manifest?.ok===true,complete:manifest?.complete===true,records:manifest?.total_records??null,risk:exportReceipt.risk,reads:exportReceipt.reads,statuses:exportReceipt.statuses});
    record(path,'memory:portable-download','real pointer and actual downloaded JSON','Verified complete manifest and exact synthetic records, unchanged SQL',exportEvidence,exportReceipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(exportReceipt.control,exportReceipt.passed,'Actual download and manifest validation of isolated synthetic data only',exportEvidence);
    memoryPortableAuditActive=false;
    memoryAuditActive=false;
    const unavailableStart=navigationTraffic.length,unavailableCompleted=requests.length;
    const unavailableClicked=await pointerClick('#memoryRefresh');
    for(let i=0;i<100;i++){if(requests.slice(unavailableCompleted).some(r=>r.path==='/api/memory/status'&&r.method==='GET'))break;await pause(50);}
    await pause(150);
    const unavailable=await evaluate("(()=>{try{return JSON.parse(document.querySelector('#memoryOut').textContent)}catch{return null}})()");
    const unavailableObserved=unavailable?.status==='UNAVAILABLE'&&unavailable.counts_verified===false&&unavailable.memory_count===null&&unavailable.archive_count===null&&unavailable.conversation_count===null;
    const unavailableRisk=navigationTraffic.slice(unavailableStart).filter(r=>r.method!=='GET'||r.operation_class!=='HTTP_READ').length;
    const unavailableEvidence=JSON.stringify({unavailableClicked,unavailableObserved,risk:unavailableRisk,actualRead:requests.slice(unavailableCompleted).filter(r=>r.path==='/api/memory/status'&&r.status===200).length});
    const unavailablePassed=unavailableClicked&&unavailableObserved&&unavailableRisk===0&&requests.slice(unavailableCompleted).filter(r=>r.path==='/api/memory/status'&&r.status===200).length===1;
    record(path,'memory:unavailable-count-fail-closed','real refresh with no database binding','Unknown counts instead of invented zero or stale value',unavailableEvidence,unavailablePassed?'PASS':'FAIL','browser-results.json');
    memoryPortableAuditVerified=memoryReceipt.passed&&exportReceipt.passed&&unavailablePassed;
   }finally{memoryPortableAuditActive=false;memoryAuditActive=false;}
   await checkShardVaultRefresh('shardVaultRefresh');
   await evaluate("(()=>{const e=document.querySelector('#chatgptFile');e.value='';e.dispatchEvent(new Event('change'))})()");
   // Filter actual locally authenticated roadmap data, not injected rows.
   let roadmapOpened=await pointerClick('#nav button[data-view="roadmap"]');
   if(!roadmapOpened){const opened=await pointerClick('#mobileMoreNav');roadmapOpened=opened&&await pointerClick('#mobileMoreMenu [data-jump="roadmap"]');}
   for(let i=0;i<60;i++){
    if(await evaluate("document.querySelector('.view.active')?.dataset.panel==='roadmap'&&Array.isArray(roadmapCache?.phases)&&document.querySelector('#roadmapList .road-item')"))break;
    await pause(50);
   }
   const roadmapState=()=>evaluate(`(()=>{const status=document.querySelector('#rmStatus'),priority=document.querySelector('#rmPriority');
    const items=(roadmapCache?.phases||[]).flatMap(p=>p.items||[]);
    const rows=[...document.querySelectorAll('#roadmapList .road-item .road-id')].map(e=>e.textContent);
    const expected=items.filter(i=>(!status.value||i.status===status.value)&&(!priority.value||i.priority===priority.value)).map(i=>i.id+' · '+i.priority);
    const choice=(select,key)=>[...select.options].map((o,index)=>({value:o.value,index,count:items.filter(i=>i[key]===o.value).length}))
      .find(o=>o.value&&o.count>0&&o.count<items.length);
    return {active:document.querySelector('.view.active')?.dataset.panel==='roadmap',status:status.value,priority:priority.value,
     count:rows.length,total:items.length,exact:JSON.stringify(rows)===JSON.stringify(expected),
     choices:{rmStatus:choice(status,'status')||null,rmPriority:choice(priority,'priority')||null}};
   })()`);
   const selectRoadmap=async(id,index)=>{
    const clicked=await pointerClick('#'+id);
    const focused=clicked&&await evaluate(`document.activeElement?.id===${JSON.stringify(id)}`);
    if(!focused)return false;
    const keys=[['Home','Home',36],...Array.from({length:index},()=>['ArrowDown','ArrowDown',40]),['Enter','Enter',13],['Tab','Tab',9]];
    for(const [key,code,vk] of keys){await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk});
     await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk});}
    return true;
   };
   for(const id of ['rmStatus','rmPriority']){
    const initial=await roadmapState(),choice=initial.choices[id],start=navigationTraffic.length;
    const readSucceeded=roadmapOpened&&requests.some(r=>r.method==='GET'&&r.path==='/api/gen2/roadmap'&&r.status===200);
    const initialMatches=initial.active&&initial.status===''&&initial.priority===''&&initial.exact&&initial.count===initial.total&&initial.total>0;
    const selected=initialMatches&&choice!==null&&await selectRoadmap(id,choice.index);
    const filtered=await roadmapState();
    const filteredMatches=selected&&filtered.exact&&filtered.count===choice.count&&
     (id==='rmStatus'?filtered.status===choice.value&&filtered.priority==='':filtered.priority===choice.value&&filtered.status==='');
    const properSubset=filtered.count>0&&filtered.count<initial.count;
    const reset=selected&&await selectRoadmap(id,0);
    const final=await roadmapState();
    const restored=reset&&final.status===initial.status&&final.priority===initial.priority&&final.exact&&final.count===initial.count;
    const receipt=roadmapFilterReceipt({id,controls:snapshot.controls,readSucceeded,initialMatches,selected,filteredMatches,properSubset,restored,
     traffic:navigationTraffic.slice(start)});
    const evidence=JSON.stringify({readSucceeded,initialMatches,selected,filteredMatches,properSubset,restored,choice,initialCount:initial.count,
     filteredCount:filtered.count,finalCount:final.count,commandRisk:receipt.commandRisk});
    record(path,'roadmap:filter:'+id,'real pointer and keyboard on authenticated local roadmap','Exact IDs filtered and restored without command',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Local roadmap response filtering only; no durable status qualification',evidence);
   }
   // Real diagnostic reads: compare rendered claims to the exact response,
   // never count registry health or declared roadmap status as execution.
   let diagnosticsOpened=await pointerClick('#nav button[data-view="diagnostics"]');
   if(!diagnosticsOpened){const opened=await pointerClick('#mobileMoreNav');diagnosticsOpened=opened&&await pointerClick('#mobileMoreMenu [data-jump="diagnostics"]');}
   await pause(300);
   for(const [id,endpoint] of [['diagRoadmap',roadmapSnapshotURL],['diagCaps','/api/gen2/capabilities?refresh=1'],['diagAug','/api/gen2/capabilities?refresh=1']]){
    const start=navigationTraffic.length,readStart=diagnosticReads.length;
    diagnosticCapture=true;
    let clicked=false;
    try{
     clicked=diagnosticsOpened&&await pointerClick('#'+id);
     for(let i=0;i<200;i++){if(await evaluate("!document.querySelector('#"+id+"').disabled")&&diagnosticReads.length>readStart)break;await pause(50);}
    }finally{diagnosticCapture=false;}
    const responses=diagnosticReads.slice(readStart).filter(r=>r.path===endpoint);
    const response=responses.length===1?responses[0]:null;
    const displayed=await evaluate("document.querySelector('#"+id+"Out').textContent");
    let matches=false,details=null;
    if(id==='diagRoadmap'&&response?.summary){
     const by=response.summary.by_status,total=response.summary.total,done=by?.DONE_VERIFIED||0;
     const blocked=['BLOCKED_HUMAN','BLOCKED_EXTERNAL','FAILED','ERROR'].reduce((n,k)=>n+(by?.[k]||0),0);
     matches=Number.isSafeInteger(total)&&total>0&&Object.values(by||{}).reduce((a,b)=>a+b,0)===total&&
      displayed==='DÉCLARÉ SEULEMENT · '+done+'/'+total+' étapes déclarées terminées · '+blocked+' blocage(s)/échec(s) déclaré(s) · exécution non démontrée par ce contrôle.';
     details={total,done,blocked};
    }else if(id==='diagCaps'&&Array.isArray(response?.capabilities)){
     const caps=response.capabilities,healthy=caps.filter(x=>x.enabled!==false&&['HEALTHY','ONLINE'].includes(String(x.health).toUpperCase())).length;
     const protectedCount=caps.filter(x=>x.enabled!==false&&String(x.health).toUpperCase()==='PROTECTED').length;
     const others=caps.length-healthy-protectedCount;
     matches=caps.length>0&&displayed.startsWith('SANTÉ SEULEMENT · '+healthy+'/'+caps.length+' saines · '+protectedCount+' protégées · '+others+' à vérifier')&&displayed.endsWith('exécution non démontrée par ce contrôle.');
     details={total:caps.length,healthy,protectedCount,others};
    }else if(id==='diagAug'&&Array.isArray(response?.capabilities)){
     const aug=response.capabilities.filter(x=>x.id==='augmentio.fanout');
     if(aug.length===1){const health=aug[0].enabled===false?'DISABLED':String(aug[0].health||'UNKNOWN').toUpperCase();
      const label=({PROTECTED:'PROTÉGÉ',HEALTHY:'SANTÉ OK',ONLINE:'SANTÉ OK',DISABLED:'DÉSACTIVÉ'})[health]||'À VÉRIFIER';
      matches=displayed===label+' · '+health+' · exécution non démontrée par ce contrôle.';details={health};}
     else{matches=aug.length===0?displayed==='NON ENREGISTRÉ':displayed==='NON PROUVÉ · capacité dupliquée';details={matches:aug.length};}
    }
    const receipt=localControlReceipt({controls:snapshot.controls,id,clicked,observed:!!response&&matches,traffic:navigationTraffic.slice(start)});
    const evidence=JSON.stringify({clicked,reads:responses.length,status:response?.status,details,matches,commandRisk:receipt.commandRisk});
    record(path,'diagnostic:read:'+id,'real pointer and actual authenticated local reads','Exact declared status, never execution proof',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Local authenticated diagnostic read only; no capability execution certified',evidence);
   }
   // Registry refresh is a distinct button, not inferred from diagnostic
   // navigation. Compare the rendered IDs to the real returned registry.
   let skillsOpened=await pointerClick('#nav button[data-view="skills"]');
   if(!skillsOpened){const opened=await pointerClick('#mobileMoreNav');skillsOpened=opened&&await pointerClick('#mobileMoreMenu [data-jump="skills"]');}
   await pause(450);
   const skillsReadStart=diagnosticReads.length,skillsTrafficStart=navigationTraffic.length;
   let skillsClicked=false,skillsRendered=null;
   diagnosticCapture=true;
   try{
    skillsClicked=skillsOpened&&await pointerClick('#refreshSkills');
    for(let i=0;i<200;i++){
     if(diagnosticReads.length>skillsReadStart&&await evaluate("document.querySelectorAll('#skillsList .skill').length>0"))break;
     await pause(50);
    }
    await pause(200);
    skillsRendered=await evaluate("(()=>({capCount:document.querySelector('#capCount').textContent,items:[...document.querySelectorAll('#skillsList .skill .code-proof')].map(e=>e.textContent.split(' · ')[0]),active:document.querySelector('.view.active')?.dataset.panel}))()");
   }finally{diagnosticCapture=false;}
   const skillsResponses=diagnosticReads.slice(skillsReadStart).filter(r=>r.path==='/api/gen2/capabilities?refresh=1');
   const skillsResponse=skillsResponses.length===1?skillsResponses[0]:null;
   const expectedSkills=skillsResponse?.capabilities?.map(c=>c.id)||[];
   const skillsExact=skillsRendered?.active==='skills'&&expectedSkills.length>0&&skillsRendered.capCount===String(expectedSkills.length)&&JSON.stringify(skillsRendered.items)===JSON.stringify(expectedSkills);
   const skillsReceipt=localControlReceipt({controls:snapshot.controls,id:'refreshSkills',clicked:skillsClicked,observed:skillsExact,traffic:navigationTraffic.slice(skillsTrafficStart)});
   const skillsEvidence=JSON.stringify({skillsClicked,reads:skillsResponses.length,expected:expectedSkills.length,rendered:skillsRendered?.items?.length,skillsExact,commandRisk:skillsReceipt.commandRisk});
   record(path,'skills:registry-refresh','real pointer, authenticated local registry read','Exact capability IDs rendered and no command',skillsEvidence,skillsReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(skillsReceipt.control,skillsReceipt.passed,'Local registry refresh only; no capability execution certified',skillsEvidence);
   const pcModeStart=navigationTraffic.length;
   const pcModeBefore=await evaluate("document.querySelector('.view.active')?.dataset.panel");
   const pcModeClicked=await pointerClick('#pcMode');await pause(450);
   const pcModeObserved=pcModeBefore==='skills'&&await evaluate("document.querySelector('.view.active')?.dataset.panel==='computer'");
   const pcModeReceipt=localControlReceipt({controls:snapshot.controls,id:'pcMode',clicked:pcModeClicked,observed:pcModeObserved,traffic:navigationTraffic.slice(pcModeStart)});
   const pcModeEvidence=JSON.stringify({pcModeClicked,pcModeObserved,risk:pcModeReceipt.commandRisk});
   record(path,'computer:header-navigation','real pointer on Companion badge','Computer view opens; no command sent',pcModeEvidence,pcModeReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(pcModeReceipt.control,pcModeReceipt.passed,'Local navigation only; no Companion connection certified',pcModeEvidence);
   if(!pcModeObserved){await pointerClick('#nav button[data-view="computer"]');await pause(450);}
   await checkComputerRefresh('computerRefresh');
   await checkComputerSelection(false);
   await checkDraft('computerText','#computerOut',null,true);
   // Pairing endpoint drafts only. RFC 5737 documentation addresses never
   // leave this local browser: no Android command or connection is attempted.
   await pointerClick('#nav button[data-view="terminal"]');await pause(450);
   // Read a disposable SQL registry through the real authenticated Worker.
   // No hardware, heartbeat, or command is manufactured by HTTP.
   let pairSuccess=null;
   terminalAuditDB=sqliteD1();
   try{
    await migrate(terminalAuditDB);
    const now=Date.now();
    const samples=[['local-mini-fresh',now-1000,null],['local-mini-stale',now-120000,null],
     ['local-mini-future',now+120000,null],['local-mini-revoked',now-1000,now]];
    for(const [id,seen,revoked] of samples){
     await terminalAuditDB.prepare('INSERT INTO device_tokens(device_id,token_hash,model,created_at,last_seen_at,revoked_at) VALUES(?,?,?,?,?,?)')
      .bind(id,'synthetic-audit-hash','local-audit-mini',now-240000,seen,revoked).run();
     await terminalAuditDB.prepare('INSERT INTO device_status(device_id,payload_json,updated_at) VALUES(?,?,?)')
      .bind(id,JSON.stringify({name:id,firmware:'audit-v1',battery:73}),seen).run();
    }
    const terminalRows=async()=>JSON.stringify({
     tokens:(await terminalAuditDB.prepare('SELECT * FROM device_tokens ORDER BY device_id').all()).results,
     status:(await terminalAuditDB.prepare('SELECT * FROM device_status ORDER BY device_id').all()).results});
    const before=await terminalRows(),start=navigationTraffic.length,completed=requests.length,readStart=terminalReads.length;
    const clicked=await pointerClick('#terminalRefresh');
    for(let i=0;i<100;i++){if(requests.slice(completed).some(r=>r.operation_class==='TERMINAL_LOCAL_READ'))break;await pause(50);}
    await pause(150);
    const rendered=await evaluate(`(()=>({state:document.querySelector('#terminalState').textContent,items:[...document.querySelectorAll('#terminalDevices .skill')].map(e=>({name:e.querySelector('strong').textContent,tag:e.querySelector('.tag').textContent,body:e.textContent}))}))()`);
    const data=terminalReads.slice(readStart);
    const labels={'local-mini-fresh':'EN LIGNE','local-mini-stale':'HORS LIGNE','local-mini-future':'HORS LIGNE','local-mini-revoked':'RÉVOQUÉ'};
    const observed=rendered?.state==='EN LIGNE'&&rendered.items?.length===4&&rendered.items.every(x=>labels[x.name]===x.tag&&x.body.includes('audit-v1')&&x.body.includes('73%'))&&
     data.length===1&&data[0]?.ok===true&&data[0].devices?.length===4&&data[0].devices.every(x=>x.online===(x.device_id==='local-mini-fresh')&&x.revoked===(x.device_id==='local-mini-revoked'));
    const receipt=localTerminalReceipt({controls:snapshot.controls,clicked,observed,unchanged:before===await terminalRows(),traffic:navigationTraffic.slice(start),completed:requests.slice(completed)});
    const evidence=JSON.stringify({clicked,observed,labels:rendered.items?.map(x=>[x.name,x.tag]),reads:receipt.reads,risk:receipt.risk,statuses:receipt.statuses});
    record(path,'terminal:verified-registry-refresh','real pointer, scoped authenticated SQL GET','Fresh/stale/future/revoked distinguished; rows unchanged',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Actual isolated terminal registry read only; physical hardware not certified',evidence);
    // Issue exactly one actual owner code in disposable SQL; never pair a device.
    const pairStart=navigationTraffic.length,pairCompleted=requests.length,pairReceiptStart=terminalPairReceipts.length;
    terminalPairAuditArmed=true;
    const pairClicked=await pointerClick('#terminalPairCreate');
    for(let i=0;i<100;i++){if(requests.slice(pairCompleted).some(r=>r.path==='/api/device/v1/pair-code')&&await evaluate("!document.querySelector('#terminalPairCreate').disabled"))break;await pause(50);}
    const pairData=terminalPairReceipts.slice(pairReceiptStart),pairRow=(await terminalAuditDB.prepare('SELECT * FROM device_pair_codes').all()).results;
    const displayed=await evaluate("document.querySelector('#terminalPairCode').textContent");
    const formatted=/^[A-HJ-NP-Z2-9]{4} [A-HJ-NP-Z2-9]{4}$/.test(displayed);
    const digest=createHash('sha256').update(displayed.replace(/ /g,'')).digest('hex');
    const exact=pairData.length===1&&pairData[0].ok&&pairData[0].format&&pairData[0].hash===digest&&pairRow.length===1&&pairRow[0].code_hash===digest&&
     pairData[0].ttl_seconds===600&&pairRow[0].expires_at===pairData[0].expires_at&&pairRow[0].expires_at-pairRow[0].created_at===600000&&pairRow[0].used_at===null&&pairRow[0].expires_at>Date.now();
    const expiryLabel=await evaluate("document.querySelector('#terminalPairNote').textContent.includes('Code valable jusqu’à ')");
    const pairWrites=requests.slice(pairCompleted).filter(r=>r.method==='POST');
    const risk=navigationTraffic.slice(pairStart).filter(r=>!(r.method==='GET'&&r.operation_class==='HTTP_READ')&&r.operation_class!=='TERMINAL_LOCAL_PAIR_CODE_WRITE').length;
    const registryUnchanged=before===await terminalRows();
    pairSuccess={clicked:pairClicked,formatted,exact,expiryLabel,registryUnchanged,writeStatuses:pairWrites.map(r=>r.status),risk,
     passed:pairClicked&&formatted&&exact&&expiryLabel&&registryUnchanged&&risk===0&&pairWrites.length===1&&pairWrites[0].status===200&&pairWrites[0].operation_class==='TERMINAL_LOCAL_PAIR_CODE_WRITE'};
   }finally{terminalPairAuditArmed=false;terminalAuditDB.close();terminalAuditDB=null;}
   // Real unavailable response without DB must erase the previously displayed code.
   const pairFailStart=navigationTraffic.length,pairFailCompleted=requests.length;
   const pairFailClicked=await pointerClick('#terminalPairCreate');
   for(let i=0;i<100;i++){if(requests.slice(pairFailCompleted).some(r=>r.path==='/api/device/v1/pair-code')&&await evaluate("!document.querySelector('#terminalPairCreate').disabled"))break;await pause(50);}
   const pairFailObserved=await evaluate("document.querySelector('#terminalPairCode').textContent==='—'&&document.querySelector('#terminalPairNote').textContent.includes('Code indisponible')");
   const pairFailWrites=requests.slice(pairFailCompleted).filter(r=>r.method==='POST');
   const pairFailRisk=navigationTraffic.slice(pairFailStart).filter(r=>!(r.method==='GET'&&r.operation_class==='HTTP_READ')&&!(r.method==='POST'&&r.path==='/api/device/v1/pair-code')).length;
   const pairControl=snapshot.controls.filter(c=>c.id==='terminalPairCreate'&&c.tag==='BUTTON'&&!c.disabled);
   const pairPassed=pairControl.length===1&&pairSuccess?.passed&&pairFailClicked&&pairFailObserved&&pairFailRisk===0&&pairFailWrites.length===1&&pairFailWrites[0].path==='/api/device/v1/pair-code'&&pairFailWrites[0].status===503;
   const pairEvidence=JSON.stringify({success:pairSuccess,failure:{clicked:pairFailClicked,cleared:pairFailObserved,statuses:pairFailWrites.map(r=>r.status),risk:pairFailRisk}});
   record(path,'terminal:pair-code-generation','real pointer, scoped authenticated SQL POST then missing DB','Hashed unused code, 600s TTL, no device changes; unavailable clears UI',pairEvidence,pairPassed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(pairControl[0],pairPassed,'Actual local pair code issuance only; no physical pairing',pairEvidence);
   const terminalFailureStart=navigationTraffic.length,terminalFailureCompleted=requests.length;
   const terminalFailureClick=await pointerClick('#terminalRefresh');
   for(let i=0;i<100;i++){if(requests.slice(terminalFailureCompleted).some(r=>r.path==='/api/device/v1/status'))break;await pause(50);}
   await pause(150);
   const terminalFailureObserved=await evaluate("document.querySelector('#terminalState').textContent==='INDISPONIBLE'&&document.querySelector('#terminalDevices .skill')===null");
   const terminalFailureRisk=navigationTraffic.slice(terminalFailureStart).filter(r=>r.method!=='GET'||r.operation_class!=='HTTP_READ').length;
   const terminalFailureEvidence=JSON.stringify({terminalFailureClick,terminalFailureObserved,terminalFailureRisk});
   record(path,'terminal:unavailable-clears-registry','real refresh without DB','No stale devices or online state',terminalFailureEvidence,terminalFailureClick&&terminalFailureObserved&&terminalFailureRisk===0?'PASS':'FAIL','browser-results.json');
   for(const [id,value] of [['androidPairHost','192.0.2.1:12345'],['androidPairCode','123456'],['androidConnectHost','192.0.2.2:12345']])
    await checkSetupField(id,'#'+id,value);
   const connectionMenu=await pointerClick('#mobileMoreNav');
   if(connectionMenu)await pointerClick('#mobileMoreMenu [data-jump="connections"]');
   await pause(300);
   for(const id of ['pipedreamProjectId','pipedreamClientId','pipedreamClientSecret'])
    await checkSetupField(id,'#'+id,'local-audit-fixture');
   // The existing environment selector intentionally offers only free Development.
   // Operate it with real pointer and keyboard; never click Save or Test.
   const readEnvironment=()=>evaluate(`(()=>{const e=document.querySelector('#pipedreamEnvironment');return {value:e.value,
    options:[...e.options].map(o=>({value:o.value,disabled:o.disabled,selected:o.selected,label:o.textContent.trim()}))};})()`);
   const environmentInitial=await readEnvironment();
   const environmentStart=navigationTraffic.length;
   const environmentClicked=await pointerClick('#pipedreamEnvironment');
   const environmentFocused=environmentClicked&&await evaluate("document.activeElement?.id==='pipedreamEnvironment'");
   for(const [key,code,vk] of [['ArrowDown','ArrowDown',40],['End','End',35],['Escape','Escape',27],['Tab','Tab',9]]){
    await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk});
   }
   const environmentAfter=await readEnvironment();
   const environmentBlurred=await evaluate("document.activeElement?.id!=='pipedreamEnvironment'");
   const environmentReceipt=pipedreamFreeSelectorReceipt({controls:snapshot.controls,focused:environmentFocused,initial:environmentInitial,
    after:environmentAfter,blurred:environmentBlurred,traffic:navigationTraffic.slice(environmentStart)});
   const environmentEvidence=JSON.stringify({focused:environmentFocused,initial:environmentInitial,after:environmentAfter,
    blurred:environmentBlurred,commandRisk:environmentReceipt.commandRisk});
   record(path,'setup:pipedream-free-environment','real pointer and keyboard','Only free Development selectable; no save/test or command',environmentEvidence,environmentReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(environmentReceipt.control,environmentReceipt.passed,'Local free-only environment selector; no OAuth or real provider status certified',environmentEvidence);
   const googleWasOpen=await evaluate("document.querySelector('#googleAppConfig')?.open===true");
   if(!googleWasOpen)await pointerClick('#googleAppConfig summary');
   await checkSetupField('googleClientId','#googleClientId','local-audit-fixture');
   await checkSetupField('googleClientSecret','#googleClientSecret','local-audit-fixture');
   if(!googleWasOpen)await pointerClick('#googleAppConfig summary');
   // Each overview shortcut is a distinct inventory control. Start from
   // the actual overview, click the shortcut itself, and observe its panel.
   for(const view of ['chat','roadmap','diagnostics']){
    const home=await pointerClick('#nav button[data-view="overview"]');
    const before=await evaluate("document.querySelector('.view.active')?.dataset.panel");
    const start=navigationTraffic.length;
    const clicked=home&&before==='overview'&&await pointerClick('[data-panel="overview"] button[data-jump="'+view+'"]');
    await pause(150);
    const result=await evaluate(`(()=>{const el=document.querySelector('.view.active');return {active:el?.dataset.panel,visible:!!el?.getClientRects().length}})()`);
    const receipt=overviewJumpReceipt({controls:snapshot.controls,view,before,clicked,...result,traffic:navigationTraffic.slice(start)});
    const evidence=JSON.stringify({before,clicked,...result,commandRisk:receipt.commandRisk});
    record(path,'overview-jump:'+view,'real pointer click from overview','Requested visible panel; no diagnosis, consultation or command submitted',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Local shortcut navigation only',evidence);
   }
   // Exercise actual secondary navigation controls rather than treating an
   // inventory entry as a failed or untested live operation.
   const beforeNav=navigationTraffic.length;
   const navigationEffects=()=>{
    const traffic=navigationTraffic.slice(beforeNav);
    return {
     commandRisk:traffic.filter(r=>r.operation_class==='COMMAND_OR_UNKNOWN').length,
     registryReads:traffic.filter(r=>r.operation_class==='SKILL_LIST_READ').length
    };
   };
   const openMore=await pointerClick('#mobileMoreNav');
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   const closedMore=await evaluate("document.querySelector('#mobileMoreMenu').hidden&&document.querySelector('#mobileMoreNav').getAttribute('aria-expanded')==='false'&&document.activeElement?.id==='mobileMoreNav'");
   const escapeEffects=navigationEffects();
   const morePassed=openMore&&closedMore&&escapeEffects.commandRisk===0;
   record(path,'cleanup:more-keyboard','open Plus and press Escape','Menu closes, focus stays on trigger, no command-risk request',JSON.stringify({closedMore,...escapeEffects}),morePassed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(snapshot.controls.find(c=>c.id==='mobileMoreNav'),morePassed,'Local menu opens and dismisses by keyboard',String(closedMore));
   for(const [view,label] of [['skills','Compétences'],['roadmap','Feuille de route'],['connections','Connexions'],['diagnostics','Diagnostic'],['lora','Entraînement']]){
    const opened=await pointerClick('#mobileMoreNav');
    const clicked=opened&&await pointerClick('#mobileMoreMenu [data-jump="'+view+'"]');
    const result=await evaluate(`({active:document.querySelector('.view.active')?.dataset.panel,
      closed:document.querySelector('#mobileMoreMenu').hidden,focus:document.activeElement?.id==='mobileMoreNav'})`);
    await pause(100);
    const effects=navigationEffects();
    const receipt={...result,...effects};
    const passed=clicked&&result.active===view&&result.closed&&result.focus&&effects.commandRisk===0;
    record(path,'navigation:more:'+view,'real Plus menu pointer selection','Requested panel, menu closed, focus restored; no command-risk request (exact registry read allowed)',JSON.stringify(receipt),passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(snapshot.controls.find(c=>c.view===view&&c.label===label),passed,'Local secondary navigation only',JSON.stringify(receipt));
   }
   for(const mode of ['meeting','development']){
    const start=navigationTraffic.length;
    const opened=await pointerClick('#mobileMoreNav');
    const clicked=opened&&await pointerClick('#mobileMoreMenu [data-open-mode="'+mode+'"]');
    await pause(100);
    const observed=await evaluate(`(()=>{const mode=${JSON.stringify(mode)};
      const item=document.querySelector('#mobileMoreMenu [data-open-mode="'+mode+'"]');
      const tab=document.querySelector('#melUnifiedTabs [data-mode="'+mode+'"]');
      return document.querySelector('.view.active')?.dataset.panel==='multi'&&document.querySelector('#mobileMoreMenu').hidden&&
        item?.getAttribute('aria-current')==='page'&&tab?.getAttribute('aria-selected')==='true'&&
        !document.querySelector('[data-mode-panel="'+mode+'"]').hidden&&Boolean(document.querySelector('[data-mode-panel="'+mode+'"]').getClientRects().length)&&document.activeElement?.id==='mobileMoreNav';
    })()`);
    const receipt=delegatedSelectionReceipt({controls:snapshot.controls,family:'secondaryMode',value:mode,clicked,observed,traffic:navigationTraffic.slice(start)});
    const evidence=JSON.stringify({clicked,observed,commandRisk:receipt.commandRisk});
    record(path,'secondary-mode:'+mode,'real pointer selection','Exact mode, active menu item, matching visible panel and restored focus; no operational request',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(receipt.control,receipt.passed,'Local navigation only; no model consultation/job submitted',evidence);
   }
   await pointerClick('#nav [data-view="chat"]');await pause(100);
   // Filter the actual log without sending, inserting fake messages or
   // marking CORE notices read. Verify DOM node identity and restore mode.
   const originalChannel=await evaluate(`(()=>{const log=document.querySelector('#chatlog');
     window.__melAuditChatNodes=[...log.children];
     window.__melAuditCoreRead=localStorage.getItem('mel.core.read.v1');
     return {mode:log.dataset.channelView,saved:localStorage.getItem('mel.chat.channel.v1')};
   })()`);
   try{
    const order=['mel','chat','all'].filter(m=>m!==originalChannel.mode).concat(originalChannel.mode);
    for(const mode of order){
     const before=await evaluate("document.querySelector('#chatlog').dataset.channelView");
     const start=navigationTraffic.length;
     const clicked=await pointerClick('#chatChannelFilter [data-chat-channel="'+mode+'"]');
     await pause(100);
     const state=await evaluate(`(()=>{const mode=${JSON.stringify(mode)},log=document.querySelector('#chatlog');
       const buttons=[...document.querySelectorAll('#chatChannelFilter [data-chat-channel]')];
       const nodes=window.__melAuditChatNodes;
       return {mode:log.dataset.channelView,selected:buttons.length===3&&buttons.every(b=>b.getAttribute('aria-pressed')===String(b.dataset.chatChannel===mode)&&b.getAttribute('aria-controls')==='chatlog'),
         saved:localStorage.getItem('mel.chat.channel.v1'),readStateUnchanged:localStorage.getItem('mel.core.read.v1')===window.__melAuditCoreRead,retained:nodes.every(n=>n.parentNode===log),
         hiddenAsExpected:nodes.filter(n=>mode!=='all'&&(mode==='mel'?!n.dataset.coreKey:!!n.dataset.coreKey)).every(n=>getComputedStyle(n).display==='none'),
         observedNodes:nodes.length};
     })()`);
     const observed=before!==mode&&state.mode===mode&&state.selected&&state.saved===mode&&state.retained&&state.hiddenAsExpected&&state.readStateUnchanged;
     const receipt=delegatedSelectionReceipt({controls:snapshot.controls,family:'chatChannel',value:mode,clicked,observed,traffic:navigationTraffic.slice(start)});
     const evidence=JSON.stringify({before,mode,clicked,...state,commandRisk:receipt.commandRisk});
     record(path,'chat-channel:'+mode,'real pointer selection','Exact filter/ARIA/storage, original DOM retained, no operational request',evidence,receipt.passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(receipt.control,receipt.passed,'Local display filter only; no live feed or send certified',evidence);
    }
   }finally{
    if(await evaluate("document.querySelector('#chatlog').dataset.channelView")!==originalChannel.mode)await pointerClick('#chatChannelFilter [data-chat-channel="'+originalChannel.mode+'"]');
    await evaluate(`(()=>{delete window.__melAuditChatNodes;delete window.__melAuditCoreRead;
      const saved=${JSON.stringify(originalChannel.saved)};
      if(saved===null)localStorage.removeItem('mel.chat.channel.v1');else localStorage.setItem('mel.chat.channel.v1',saved);
    })()`);
   }
   // Deliver explicitly synthetic notices through the real local UI renderer.
   // Preserve the original feed and read-state; do not mark any message read.
   const coreModeBefore=await evaluate("document.querySelector('#chatlog').dataset.channelView");
   const coreModeSaved=await evaluate("localStorage.getItem('mel.chat.channel.v1')");
   if(coreModeBefore!=='all')await pointerClick('#chatChannelFilter [data-chat-channel="all"]');
   const coreStart=navigationTraffic.length;
   let fixtureRendered=false,visibleBefore=false,clicked=false,targetFocused=false,targetVisible=false,scrollChanged=false,readUnchanged=false,restored=false;
   const coreBefore=await evaluate(`(()=>{const log=document.querySelector('#chatlog');
     if(log.querySelector('[data-core-key]')||log.dataset.channelView!=='all')return null;
     window.__melAuditCorePrior={feed:coreFeed,scroll:log.scrollTop,read:localStorage.getItem('mel.core.read.v1'),nodes:[...log.children]};
     const now=Date.now();
     showCoreMessages(Array.from({length:6},(_,i)=>({key:'local-audit-core-'+i,title:'Fixture locale '+i,text:('Notice locale sans livraison réelle. '.repeat(16)),at:now-i})),now);
     log.scrollTop=log.scrollHeight;syncCoreJump();
     const jump=document.querySelector('#coreJump'),box=log.getBoundingClientRect();
     const nodes=[...log.querySelectorAll('[data-core-key]')];
     const target=nodes.find(node=>{const r=node.getBoundingClientRect();return r.top<box.top-3||r.top>=box.bottom-18;});
     return {count:nodes.length,allFixture:nodes.every(n=>n.dataset.coreKey.startsWith('local-audit-core-')),
       visible:!jump.hidden&&jump.getClientRects().length>0,target:target?.dataset.coreKey,scroll:log.scrollTop,
       labelMatches:target&&jump.textContent.includes(target.dataset.coreTitle)};
   })()`);
   try{
    fixtureRendered=coreBefore?.count===6&&coreBefore.allFixture===true;
    visibleBefore=fixtureRendered&&coreBefore.visible===true&&coreBefore.labelMatches===true&&!!coreBefore.target;
    clicked=visibleBefore&&await pointerClick('#coreJump');
    const coreAfter=await evaluate(`(()=>{const log=document.querySelector('#chatlog'),target=[...log.querySelectorAll('[data-core-key]')].find(n=>n.dataset.coreKey===${JSON.stringify(coreBefore?.target||'')});
     const box=log.getBoundingClientRect(),r=target?.getBoundingClientRect();
     return {focused:document.activeElement===target,visible:!!r&&r.top>=box.top-3&&r.top<box.bottom-18,
       scroll:log.scrollTop,readUnchanged:!!window.__melAuditCorePrior&&localStorage.getItem('mel.core.read.v1')===window.__melAuditCorePrior.read};})()`);
    targetFocused=coreAfter.focused===true;targetVisible=coreAfter.visible===true;
    scrollChanged=!!coreBefore&&coreAfter.scroll!==coreBefore.scroll;readUnchanged=coreAfter.readUnchanged===true;
   }finally{
    restored=await evaluate(`(()=>{const prior=window.__melAuditCorePrior,log=document.querySelector('#chatlog');if(!prior)return false;
     const fixtures=[...log.querySelectorAll('[data-core-key]')].filter(n=>n.dataset.coreKey.startsWith('local-audit-core-'));
     fixtures.forEach(n=>n.remove());coreFeed=prior.feed;log.scrollTop=prior.scroll;syncCoreJump();
     const ok=prior.nodes.every(n=>n.parentNode===log)&&!log.querySelector('[data-core-key]')&&
       document.querySelector('#coreJump').hidden&&localStorage.getItem('mel.core.read.v1')===prior.read;
     delete window.__melAuditCorePrior;return ok;})()`);
    if(coreModeBefore!=='all')await pointerClick('#chatChannelFilter [data-chat-channel="'+coreModeBefore+'"]');
    if(coreModeSaved===null)await evaluate("localStorage.removeItem('mel.chat.channel.v1')");
   }
   const coreReceipt=coreJumpReceipt({controls:snapshot.controls,fixtureRendered,visibleBefore,clicked,targetFocused,targetVisible,scrollChanged,readUnchanged,restored,traffic:navigationTraffic.slice(coreStart)});
   const coreEvidence=JSON.stringify({fixtureRendered,visibleBefore,clicked,targetFocused,targetVisible,scrollChanged,readUnchanged,restored,commandRisk:coreReceipt.commandRisk});
   record(path,'chat:core-notice-jump','real local renderer and pointer','Synthetic offscreen notice becomes visible/focused, untouched read-state, fixture removed, no command',coreEvidence,coreReceipt.passed?'PASS':'FAIL','browser-results.json');
   linkLocalReceipt(coreReceipt.control,coreReceipt.passed,'Local synthetic notice navigation only; no authenticated feed delivery certified',coreEvidence);
   await checkDraft('chatInput','#chatlog .user');
    await pointerClick('#melRoleAssistant');await pause(100);
    const codeWasInactive=await evaluate("document.querySelector('#melRoleAssistant').getAttribute('aria-pressed')==='true'&&document.querySelector('#melRoleCode').getAttribute('aria-pressed')==='false'");
    const codeStart=navigationTraffic.length;
    const codeClicked=await pointerClick('#melRoleCode');await pause(100);
   const codeAlone=await evaluate("document.querySelector('#melRoleCode').getAttribute('aria-pressed')==='true'&&document.querySelector('#melRoleStatus').getClientRects().length>0&&document.querySelector('#chatLoraMode').getClientRects().length===0&&document.querySelector('#melLocalChat').getClientRects().length===0");
   record(path,'chat:code-only','select Code','Only the PC coder is offered',codeAlone,codeClicked&&codeAlone?'PASS':'FAIL','browser-results.json');
   const codeReceipt=localControlReceipt({controls:snapshot.controls,id:'melRoleCode',clicked:codeClicked,observed:codeWasInactive&&codeAlone,traffic:navigationTraffic.slice(codeStart)});
   linkLocalReceipt(codeReceipt.control,codeReceipt.passed,'Local Code mode selection only',JSON.stringify({codeWasInactive,codeAlone,commandRisk:codeReceipt.commandRisk}));
   const assistantStart=navigationTraffic.length;
   const assistantClicked=await pointerClick('#melRoleAssistant');await pause(100);
   const assistantSelected=await evaluate("document.querySelector('#melRoleAssistant').getAttribute('aria-pressed')==='true'&&document.querySelector('#chatLoraMode').getClientRects().length>0");
   const assistantReceipt=localControlReceipt({controls:snapshot.controls,id:'melRoleAssistant',clicked:assistantClicked,observed:assistantSelected,traffic:navigationTraffic.slice(assistantStart)});
   linkLocalReceipt(assistantReceipt.control,assistantReceipt.passed,'Local Assistant mode selection only',JSON.stringify({assistantSelected,commandRisk:assistantReceipt.commandRisk}));
   await checkComputePreference();
   const loraWasAutomatic=await evaluate("document.querySelector('#chatLoraMode').value==='automatic'&&document.querySelector('#chatLoraMode').getAttribute('aria-pressed')==='false'");
   const loraStart=navigationTraffic.length;
   const loraClicked=await pointerClick('#chatLoraMode');
   const loraSelected=await evaluate("document.querySelector('#chatLoraMode').value==='uncensored'&&document.querySelector('#chatLoraMode').getAttribute('aria-pressed')==='true'");
   record(path,'chat:lora-mode-pointer','real pointer click on bottom chat button','Explicit required-LoRA mode selected',loraSelected,loraClicked&&loraSelected?'PASS':'FAIL','browser-results.json');
   await pause(100);
   const loraReceipt=localControlReceipt({controls:snapshot.controls,id:'chatLoraMode',clicked:loraClicked,observed:loraWasAutomatic&&loraSelected,traffic:navigationTraffic.slice(loraStart)});
   linkLocalReceipt(loraReceipt.control,loraReceipt.passed,'Local required-LoRA mode selection only, not adapter availability',JSON.stringify({loraWasAutomatic,loraSelected,commandRisk:loraReceipt.commandRisk}));
   const beforeLoraRequests=requests.filter(r=>r.path==='/api/chat'&&r.method==='POST').length;
   await evaluate("document.querySelector('#chatInput').value='Bonjour, ceci est un test local du mode LoRA sans adaptateur.'");
   await pointerClick('#chatSend');
   for(let i=0;i<100;i++){if(requests.filter(r=>r.path==='/api/chat'&&r.method==='POST').length>beforeLoraRequests)break;await pause(50);}
   await pause(200);
   const loraRequests=requests.filter(r=>r.path==='/api/chat'&&r.method==='POST').slice(beforeLoraRequests);
   const rejectedLora=await evaluate("document.querySelector('#chatlog').textContent.includes('LORA_COMPATIBLE_ACTIVE_ADAPTER_REQUIRED')");
   record(path,'chat:lora-no-adapter','submit through real browser and production entrypoint without database','NDJSON transport with a visible adapter error, exactly one request and no replacement',JSON.stringify({requests:loraRequests.map(r=>r.status),visibleError:rejectedLora}),loraRequests.length===1&&loraRequests[0].status===200&&rejectedLora?'PASS':'FAIL','browser-results.json');
   await evaluate("document.querySelector('#chatLoraMode').focus()");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   const loraDisabled=await evaluate("document.querySelector('#chatLoraMode').value==='automatic'&&document.querySelector('#chatLoraMode').getAttribute('aria-pressed')==='false'");
   record(path,'chat:lora-keyboard','Enter on focused mode button','Automatic mode restored without submitting another message',loraDisabled,loraDisabled?'PASS':'FAIL','browser-results.json');
   await pointerClick('#melRoleCode');
   const compact=await evaluate("document.querySelector('#melCodeLivePanel').classList.contains('is-collapsed')&&document.querySelector('#melCodeLiveCollapse').getAttribute('aria-expanded')==='false'");
   record(path,'activity:compact-default','open approved Code surface','Starts compact until explicit expansion',compact,compact?'PASS':'FAIL','browser-results.json');
   await pointerClick('#melCodeLiveCollapse');
   for(const action of ['collapse','reopen']){const result=await evaluate(`(()=>{document.querySelector('#melCodeLiveCollapse').click();return {collapsed:document.querySelector('#melCodeLivePanel').classList.contains('is-collapsed'),expanded:document.querySelector('#melCodeLiveCollapse').getAttribute('aria-expanded')}})()`);const closed=action==='collapse';record(path,'activity:'+action,'click','Collapsed state and aria-expanded agree',JSON.stringify(result),result.collapsed===closed&&result.expanded===String(!closed)?'PASS':'FAIL','browser-results.json');}
   // Use a labelled local row and a two-line summary at the default desktop
   // size. Reaching scrollBottom alone can leave the row behind the header.
   const geometry=await evaluate(`(async()=>{
    const panel=document.querySelector('#melCodeLivePanel');
    const summary=document.querySelector('#melCodeMax');
    const status=document.querySelector('#melCodeLiveStatus');
    const original=[summary.textContent,status.textContent];
    const id='local-layout-check';
    let row;
    try{
     melCodeLiveRecord({id,label:'Exemple local · mise à jour de la mission',source:'local-fixture',
       status:'queued',detail:{example:true}});
     row=document.querySelector('[data-event-key="'+id+'"]');
     summary.textContent='Exemple local · En attente de la confirmation du poste autorisé pour cette mission.';
     status.textContent='En attente d’une demande Code.';
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const top=document.querySelector('#melCodeLiveTop').getBoundingClientRect();
     const event=row.getBoundingClientRect(),box=panel.getBoundingClientRect();
     const end=summary.getBoundingClientRect();
     return {height:box.height,covered:Math.max(0,top.bottom-event.top),overflow:Math.max(0,end.bottom-box.bottom),
       visible:event.height>0&&end.height>0&&event.bottom<=box.bottom+1&&end.top>=top.bottom-1};
    }finally{
     row?.remove();summary.textContent=original[0];status.textContent=original[1];
    }
   })()`);
   record(path,'activity:unobscured-event','measure a local receipt with two lines of MAX context',
    'Newest receipt and summary visible below the sticky header',JSON.stringify(geometry),
    geometry.visible&&geometry.covered<=1&&geometry.overflow<=1?'PASS':'FAIL','browser-results.json');
   const priorActivityCount=await evaluate("document.querySelector('#melCodeLiveEvents').children.length");
   await evaluate(`for(let i=0;i<40;i++)melCodeLiveRecord({id:'local-browser-'+i,label:'Local fixture event '+i+': '+'Local fixture stress details '.repeat(80),status:'done',source:'local-fixture'})`);await pause(1000);
   const scroll=await evaluate(`(()=>{const p=document.querySelector('#melCodeLivePanel');return {bottom:Math.abs(p.scrollHeight-p.clientHeight-p.scrollTop)<3,overflow:p.scrollHeight>p.clientHeight}})()`);
   record(path,'activity:latest','append clearly-labelled local fixture events','Latest event reachable at bottom',JSON.stringify(scroll),scroll.bottom&&scroll.overflow?'PASS':'FAIL','browser-results.json');
   const recent=await evaluate("(()=>{const h=document.querySelector('#melCodeLiveEvents');return {count:h.children.length,last:h.lastElementChild?.textContent.includes('Local fixture event 39')}})()");
   record(path,'activity:history-kept','append labelled fixture events','Whole history kept (scrollable), newest retained',JSON.stringify(recent),recent.count===priorActivityCount+40&&recent.last?'PASS':'FAIL','browser-results.json');
   const control=await evaluate(`(()=>{const e=document.querySelector('#melCodeLiveCollapse'),r=e.getBoundingClientRect();return {visible:r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e,x:r.x+r.width/2,y:r.y+r.height/2}})()`);
   record(path,'activity:collapse-after-growth','hit-test visible collapse button after new events','Header button visible and clickable at latest entry',JSON.stringify(control),control.visible?'PASS':'FAIL','browser-results.json');
   if(control.visible){const collapseStart=navigationTraffic.length;const wasExpanded=await evaluate("!document.querySelector('#melCodeLivePanel').classList.contains('is-collapsed')&&document.querySelector('#melCodeLiveCollapse').getAttribute('aria-expanded')==='true'");await send('Input.dispatchMouseEvent',{type:'mousePressed',x:control.x,y:control.y,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:control.x,y:control.y,button:'left',clickCount:1});const closed=await evaluate("document.querySelector('#melCodeLivePanel').classList.contains('is-collapsed')");record(path,'activity:pointer-collapse','real browser pointer click','Panel collapsed',closed,closed?'PASS':'FAIL','browser-results.json');
    await evaluate("document.querySelector('#melCodeLiveCollapse').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    const reopened=await evaluate("!document.querySelector('#melCodeLivePanel').classList.contains('is-collapsed')&&document.querySelector('#melCodeLiveCollapse').getAttribute('aria-expanded')==='true'&&document.activeElement?.id==='melCodeLiveCollapse'");
    record(path,'activity:keyboard-reopen','Enter on focused button','Panel reopened',reopened,reopened?'PASS':'FAIL','browser-results.json');
     await pause(100);
     const collapseReceipt=localControlReceipt({controls:snapshot.controls,id:'melCodeLiveCollapse',clicked:true,observed:wasExpanded&&closed&&reopened,traffic:navigationTraffic.slice(collapseStart)});
     linkLocalReceipt(collapseReceipt.control,collapseReceipt.passed,'Local activity disclosure, pointer collapse and keyboard reopen',JSON.stringify({wasExpanded,closed,reopened,commandRisk:collapseReceipt.commandRisk}));
    // The local clear button must remove the displayed fixtures only, without
    // issuing a server command. The subsequent document reload resets the UI.
    const clearStart=navigationTraffic.length;
    const historyPresent=await evaluate("document.querySelector('#melCodeLiveEvents').children.length>=40&&document.querySelector('#melCodeLiveEvents').lastElementChild?.textContent.includes('Local fixture event 39')");
    const clearClicked=await pointerClick('#melCodeLiveClear');
    const historyCleared=await evaluate("document.querySelector('#melCodeLiveEvents').children.length===0&&document.querySelector('#melCodeLiveStatus').textContent==='Historique affiché effacé.'");
    await pause(100);
    const clearReceipt=localControlReceipt({controls:snapshot.controls,id:'melCodeLiveClear',clicked:clearClicked,observed:historyPresent&&historyCleared,traffic:navigationTraffic.slice(clearStart)});
    const clearEvidence=JSON.stringify({historyPresent,clearClicked,historyCleared,commandRisk:clearReceipt.commandRisk});
    record(path,'activity:clear-displayed-history','real pointer on clear button','Displayed local history removed; no command',clearEvidence,clearReceipt.passed?'PASS':'FAIL','browser-results.json');
    linkLocalReceipt(clearReceipt.control,clearReceipt.passed,'Local visible history only; no durable history deletion certified',clearEvidence);
    await navigateAuditDocument({send,evaluate,pause});
    await pause(100);
    const restored=await evaluate("document.querySelector('#melCodeLivePanel').classList.contains('is-collapsed')&&document.querySelector('#melCodeLiveCollapse').getAttribute('aria-expanded')==='false'");
    record(path,'activity:reload-collapse','reload after explicit expansion','Approved compact default restored',restored,restored?'PASS':'FAIL','browser-results.json');
    if(restored)await evaluate("document.querySelector('#melCodeLiveCollapse').click()");

   }

   // Use only the earlier actual imported fixture to prove resume and new
   // conversation. A foreign synthetic row, newer than ours, must not leak.
   if(memoryAuditDB&&memoryAuditVerified){
    const fixtureId='chatgpt:local-browser-memory-fixture';
    await memoryAuditDB.prepare('INSERT INTO conversations(id,owner,title,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?,?)')
     .bind('local-browser-foreign','local-audit-other','LOCAL FOREIGN (must not be shown)','active',Date.now()+10000,Date.now()+10000,'{}').run();
    const archived=async()=>JSON.stringify({
     conversations:(await memoryAuditDB.prepare('SELECT id,owner,title,status FROM conversations ORDER BY id').all()).results,
     messages:(await memoryAuditDB.prepare('SELECT id,conversation_id,role,content FROM archive_messages ORDER BY id').all()).results,
     candidates:(await memoryAuditDB.prepare('SELECT message_id,content FROM memory_candidates ORDER BY message_id').all()).results
    });
    const archiveBefore=await archived();
    let chatOpened=await pointerClick('#nav button[data-view="chat"]');
    if(!chatOpened){const opened=await pointerClick('#mobileMoreNav');chatOpened=opened&&await pointerClick('#mobileMoreMenu [data-jump="chat"]');}
    await pause(100);
    const chatState=()=>evaluate("(()=>({id:conversationId,stored:sessionStorage.getItem('mel.tab.conversation'),log:document.querySelector('#chatlog').textContent,status:document.querySelector('#chatStatus').textContent,draft:document.querySelector('#chatInput').value,active:document.querySelector('.view.active')?.dataset.panel}))()");
    const isResumed=s=>s.active==='chat'&&s.id===fixtureId&&s.stored===fixtureId&&s.log.includes('LOCAL AUDIT USER')&&s.log.includes('LOCAL AUDIT ASSISTANT')&&!s.log.includes('LOCAL FOREIGN')&&s.status==='Dernier échange repris.';
    chatArchiveAuditActive=true;
    try{
     const resumeStart=navigationTraffic.length,resumeCompleted=requests.length;
     const resumeClicked=chatOpened&&await pointerClick('#resumeLatestChat');
     for(let i=0;i<120;i++){if(await evaluate("!document.querySelector('#resumeLatestChat').disabled")&&requests.slice(resumeCompleted).some(r=>r.path==='/api/mel/conversations/latest'))break;await pause(50);}
     const resumed=await chatState();await pause(100);
     const resumeReceipt=chatArchiveSessionReceipt({controls:snapshot.controls,id:'resumeLatestChat',clicked:resumeClicked,observed:isResumed(resumed),unchanged:archiveBefore===await archived(),traffic:navigationTraffic.slice(resumeStart),completed:requests.slice(resumeCompleted)});
     const resumeEvidence=JSON.stringify({resumeClicked,ownerScoped:isResumed(resumed),archiveUnchanged:archiveBefore===await archived(),risk:resumeReceipt.risk,reads:resumeReceipt.reads,statuses:resumeReceipt.statuses});
     record(path,'chat:resume-isolated-archive','real pointer and actual isolated archive GET','Correct owner messages restored; archive unchanged; no command',resumeEvidence,resumeReceipt.passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(resumeReceipt.control,resumeReceipt.passed,'Actual local archive restoration only; no production identity/model certified',resumeEvidence);
     const draftBefore=await evaluate("document.querySelector('#chatInput').value");
     await evaluate("document.querySelector('#chatInput').value='LOCAL AUDIT UNSENT DRAFT'");
     const freshStart=navigationTraffic.length,freshCompleted=requests.length;
     const freshClicked=await pointerClick('#newCleanChat');await pause(150);
     const fresh=await chatState();
     const freshObserved=isResumed(resumed)&&fresh.id!==fixtureId&&fresh.id===fresh.stored&&
      /^[0-9a-f-]{36}$/.test(fresh.id)&&!fresh.log.includes('LOCAL AUDIT USER')&&!fresh.log.includes('LOCAL AUDIT ASSISTANT')&&
      fresh.log.includes('Nouvelle conversation.')&&fresh.status==='Nouvelle conversation prête · anciens échanges et mémoires conservés.'&&fresh.draft==='LOCAL AUDIT UNSENT DRAFT';
     const freshReceipt=chatArchiveSessionReceipt({controls:snapshot.controls,id:'newCleanChat',clicked:freshClicked,observed:freshObserved,unchanged:archiveBefore===await archived(),traffic:navigationTraffic.slice(freshStart),completed:requests.slice(freshCompleted)});
     const freshEvidence=JSON.stringify({freshClicked,freshObserved,archiveUnchanged:archiveBefore===await archived(),risk:freshReceipt.risk,reads:freshReceipt.reads});
     record(path,'chat:new-isolated-session','real pointer on new conversation','New tab ID, old history retained in DB, unsent draft unchanged, no command',freshEvidence,freshReceipt.passed?'PASS':'FAIL','browser-results.json');
     linkLocalReceipt(freshReceipt.control,freshReceipt.passed,'New local chat session without mutation of earlier archive or message send',freshEvidence);
     const secondStart=navigationTraffic.length,secondCompleted=requests.length;
     const secondClicked=await pointerClick('#resumeLatestChat');
     for(let i=0;i<120;i++){if(await evaluate("!document.querySelector('#resumeLatestChat').disabled")&&requests.slice(secondCompleted).some(r=>r.path==='/api/mel/conversations/latest'))break;await pause(50);}
     const second=await chatState();await pause(100);
     const secondReceipt=chatArchiveSessionReceipt({controls:snapshot.controls,id:'resumeLatestChat',clicked:secondClicked,observed:isResumed(second)&&second.draft==='LOCAL AUDIT UNSENT DRAFT',unchanged:archiveBefore===await archived(),traffic:navigationTraffic.slice(secondStart),completed:requests.slice(secondCompleted)});
     const secondEvidence=JSON.stringify({secondClicked,restored:isResumed(second),draftPreserved:second.draft==='LOCAL AUDIT UNSENT DRAFT',archiveUnchanged:archiveBefore===await archived(),risk:secondReceipt.risk,reads:secondReceipt.reads,statuses:secondReceipt.statuses});
     record(path,'chat:resume-after-new-session','real pointer on resume again','Prior exact archive restored after new session with draft and DB intact',secondEvidence,secondReceipt.passed?'PASS':'FAIL','browser-results.json');
     chatArchiveAuditVerified=resumeReceipt.passed&&freshReceipt.passed&&secondReceipt.passed;
     await evaluate("document.querySelector('#chatInput').value="+JSON.stringify(draftBefore));
    }finally{chatArchiveAuditActive=false;memoryAuditDB.close();memoryAuditDB=null;}
   }
  }
  if(path==='/professor'){
   const interruptionReceipts=[];
   for(const partial of [false,true]){
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await navigateAuditDocument({send,evaluate,pause});await pause(350);
    await pointerClick('#nav button[data-view="chat"]');await pointerClick('#melRoleCode');
    interruptionReceipts.push(await checkChatInterruption(false,partial));
   }
   for(const id of ['chatInterrupt','chatSendAfter','melCodeAutoContinue'])linkLocalReceipt(snapshot.controls.find(c=>c.id===id),interruptionReceipts.every(r=>r.passed),'Actual local queue/interrupt/auto disarm only; no provider result or remote cancellation certified',JSON.stringify(interruptionReceipts));
   await navigateAuditDocument({send,evaluate,pause});await pause(350);
  }
  for(const width of [390,768]){await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});await pause(100);const layout=await evaluate('({width:innerWidth,document:document.documentElement.scrollWidth})');record(path,'viewport:'+width,'resize','No page-wide horizontal overflow',JSON.stringify(layout),layout.document<=width+1?'PASS':'FAIL','browser-results.json');}
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  const shot=await send('Page.captureScreenshot',{format:'png'});await writeFile(join(output,(path==='/'?'normal':path.slice(1).replaceAll('/','-'))+'.png'),Buffer.from(shot.data,'base64'));
 }
 for(const error of errors)record(error.page,'JavaScript runtime','load / interact','No uncaught exceptions',error.text,'FAIL','errors.json');
 for(const feature of ['MAX persistence after release','MAX3 isolated mission and exact MiMo receipt','Mentor code generation','WORK delivery and real revenue','Windows keyboard/mouse/screen','Android and MINI hardware','Memory durable archive/import','LoRA real training','OAuth authorized account','Production SHA and D1'])record('live',feature,'live end-to-end acceptance','Actual authorized integration/device outcome','Local audit has no production identity, durable database, live provider or hardware; separate authorized live acceptance required','BLOCKED','live-access');
 await writeFile(join(output,'inventory.json'),JSON.stringify(inventories,null,2));await writeFile(join(output,'errors.json'),JSON.stringify(errors,null,2));await writeFile(join(output,'requests.json'),JSON.stringify(requests,null,2));await writeFile(join(output,'navigation-traffic.json'),JSON.stringify(navigationTraffic,null,2));
 const result={schema:'mel.interface-browser-audit/v1',production:false,entrypoint:'src/visual-final-entry.js',source_sha:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),source_tracked_dirty:Boolean(execFileSync('git',['status','--porcelain','--untracked-files=no'],{encoding:'utf8'}).trim()),provider_fixtures:false,synthetic_chat_abort_transport:true,database_available:false,isolated_memory_sqlite_verified:memoryAuditVerified,isolated_chat_archive_verified:chatArchiveAuditVerified,isolated_memory_portable_verified:memoryPortableAuditVerified,external_network_blocked:true,worker_fetch_denied:true,blocked_worker_fetches:blockedWorkerFetches,matrix};
 await writeFile(join(output,'browser-results.json'),JSON.stringify(result,null,2));
 const cell=v=>String(v??'').replaceAll('|','\\|').replaceAll('\n',' ');
 await writeFile(join(output,'matrix.md'),'# Local Chromium interface audit\n\nLocal UI only; blocked integrations are never certified.\n\nPage | Élément | Action | Résultat attendu | Résultat obtenu | PASS/FAIL/BLOCKED | Preuve\n--- | --- | --- | --- | --- | --- | ---\n'+matrix.map(r=>[r.page,r.element,r.action,r.expected,r.obtained,r.status,r.proof].map(cell).join(' | ')).join('\n')+'\n');
 console.log(JSON.stringify({output,controls:inventories.reduce((n,p)=>n+p.controls.length,0),passed:matrix.filter(r=>r.status==='PASS').length,failed:matrix.filter(r=>r.status==='FAIL').length,blocked:matrix.filter(r=>r.status==='BLOCKED').length,errors:errors.length}));
 // No raw page or provider content in CI output; publish failing contract identifiers only.
 for(const row of matrix.filter(r=>r.status==='FAIL'))console.error(JSON.stringify({page:row.page,element:row.element,status:row.status}));
 if(matrix.some(r=>r.status==='FAIL'))process.exitCode=1;
}finally{
 roadmapAuditDB?.close();computerAuditDB?.close();terminalAuditDB?.close();memoryAuditDB?.close();watchAuditDB?.close();pauseAuditDB?.close();activityAuditDB?.close();missionAuditDB?.close();ws?.close();browser?.kill('SIGTERM');if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}

process.exit(process.exitCode||0);
