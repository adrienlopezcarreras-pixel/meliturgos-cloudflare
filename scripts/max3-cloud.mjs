import {missionChange, changeDigest} from '../src/max3/cloud-catalog-change.mjs';
import {publishProposal} from '../src/max3/cloud-publish.mjs';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { assertRoadmapCodeChanges } from '../src/roadmap/roadmap-code-contracts.js';
import { cloudPlan, cloudCoverage } from '../src/max3/cloud-plan.js';

const env = process.env;
const base = 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/';
const output = (key,value) => appendFileSync(env.GITHUB_OUTPUT,key+'='+value+'\n');
async function json(url, options={}) {
  const response = await fetch(url,{...options,signal:AbortSignal.timeout(options.method==='POST' ? 100000 : 20000),redirect:'error'});
  if (!response.ok) throw Error('MAX3_HTTP_'+response.status);
  return response.json();
}
async function rpc(data, verifyRelease=false) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience','mel-max3-cloud-v1');
  const token = await json(url,{headers:{authorization:'Bearer '+env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
  return json(base+'dev-bridge/max3-cloud',{method:'POST',
    headers:{'x-mel-github-oidc':token.value,
      ...(verifyRelease && data.action==='claim' && env.GH_READ_TOKEN ? {'x-mel-github-read-token':env.GH_READ_TOKEN} : {}),'content-type':'application/json'},body:JSON.stringify(data)});
}
async function check() {
  const current = await json(base+'gen2/autonomy/control?max3_cloud=1',{cache:'no-store'});
  if (current.cloud_ready !== true || current.paused !== false || current.max_autonomy !== true ||
      current.launch_approved_sha !== env.GITHUB_SHA || current.owner_control_version !== Number(env.VERSION))
    throw Error('MAX3_CLOUD_STOP');
}
const plan = cloudPlan();
const action = process.argv[2];
if (action === 'claim') {
  let result = await rpc({action});
  // Only retry a proven no-claim response. Never replay an ambiguous POST.
  if (result.status==='STOPPED' && result.reason==='RELEASE_PROOF_REQUIRED' && env.GH_READ_TOKEN)
    result = await rpc({action},true);
  console.log(result.status);
  if (result.status === 'STOPPED') {
    const reason = ['CONTROL_NOT_READY','RUNNER_SHA_MISMATCH','OWNER_STOP','CLOUD_DISABLED',
      'RELEASE_PROOF_REQUIRED','RELEASE_HEALTH_PENDING','RELEASE_READINESS_PENDING','MAINTENANCE','CONTROL_CHANGED',
      'DEPLOYMENT_UNKNOWN','AWAITING_OWNER_LAUNCH','PAUSED','APPROVAL_SHA_MISMATCH'].includes(result.reason)
      ? result.reason : 'UNSPECIFIED';
    console.log('::warning title=MAX3 stopped::' + reason + ' - no mission claimed');
  }
  if (result.status === 'IDLE') {
    const allowed = ['NO_ELIGIBLE_TASK','EMPTY_PLAN','CONTROL_CHANGED','MAINTENANCE',
      'DEVICE_BUSY','CLOUD_BUSY','RUN_ALREADY_USED','ADMISSION_CHANGED'];
    console.log('MAX3 idle:',allowed.includes(result.reason) ? result.reason : 'UNSPECIFIED');
  }
  if (result.status === 'CLAIMED') {
    if (!plan.some(t=>t.id===result.id) || !Number.isSafeInteger(result.version)) throw Error('INVALID_CLAIM');
    output('task',result.id);
    output('version',result.version);
  } else if (!['IDLE','STOPPED'].includes(result.status)) throw Error('CLAIM_DENIED');
} else if (action === 'finish') {
  const outcome = env.RESULT === 'success' ? env.OUTCOME : 'FAILED';
  const result = await rpc({action,id:env.TASK,version:Number(env.VERSION),outcome,digest:outcome==='PROPOSAL_TESTED' && env.CHANGE_DIGEST || undefined});
  if (result.status !== 'RECORDED') throw Error('RECEIPT_NOT_RECORDED');
  console.log(env.TASK,outcome);
} else if(action==='publish'){
  const task=plan.find(t=>t.id===env.TASK);
  const verify=async()=>{
    await check();
    const receipt=await rpc({action:'verify-proposal',id:env.TASK,version:Number(env.VERSION),digest:env.CHANGE_DIGEST});
    if(receipt.status!=='VERIFIED')throw Error('RECEIPT_NOT_VERIFIED');
  };
  const api=(path,body)=>json('https://api.github.com/repos/'+env.GITHUB_REPOSITORY+path,{
    method:body?'POST':'GET',headers:{authorization:'Bearer '+env.GH_TOKEN,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined});
  const graphql=(query,variables)=>json('https://api.github.com/graphql',{
    method:'POST',headers:{authorization:'Bearer '+env.GH_TOKEN,'content-type':'application/json'},
    body:JSON.stringify({query,variables})});
  const proposal=await publishProposal({task,env,verify,api,graphql,read:path=>readFileSync(path,'utf8')});
  console.log(proposal);
  if(proposal.status==='PR_WAITING_REQUIRED_CHECKS_CONFIGURATION')
    console.log('::warning::MAX3 PR pending: required CI configuration not confirmed');
} else if (action === 'run') {
  const task = plan.find(t=>t.id===env.TASK);
  if (!task || execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()!==env.GITHUB_SHA)
    throw Error('INVALID_TASK_OR_REVISION');
  await check();
  let patch = '';
  const change=missionChange(task,path=>readFileSync(path,'utf8'));
  const files=change?.files;
  if(files)assertRoadmapCodeChanges({requested_by:'mel-autonomy',optional_context:{
    roadmap_id:task.id,roadmap_contract_revision:task.revision}},files);
  const testEnv={...env,MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS:'1'};
  for(const name of ['GITHUB_OUTPUT','GITHUB_ENV','GITHUB_PATH','GITHUB_STATE','GITHUB_STEP_SUMMARY']) delete testEnv[name];
  if(change?.missing){
    let reproduced=false;
    try{
      execFileSync(process.execPath,['--test','--test-reporter=tap',files[1].path],{
        encoding:'utf8',stdio:'pipe',timeout:120000,env:testEnv});
    }catch(error){
      reproduced=error.status===1&&String(error.stdout).includes("does not provide an export named '"+change.missing+"'");
    }
    if(!reproduced)throw Error('DEFECT_NOT_REPRODUCED');
    await check();
  }
  if(change?.requireRed){
    const test=files[1], original=readFileSync(test.path,'utf8');
    let reproduced=false;
    try {
      writeFileSync(test.path,test.content);
      execFileSync(process.execPath,['--test','--test-reporter=tap',test.path],{
        encoding:'utf8',stdio:'pipe',timeout:120000,env:testEnv});
    } catch(error) {
      const tap=String(error.stdout);
      reproduced=error.status===1 && /^# fail 1\r?$/m.test(tap) &&
        tap.split(/\r?\n/).some(line=>/^not ok \d+ - /.test(line)&&line.replace(/^not ok \d+ - /,'')===change.name) &&
        /code: 'ERR_ASSERTION'/m.test(tap);
    } finally { writeFileSync(test.path,original); }
    if(!reproduced)throw Error('DEFECT_NOT_REPRODUCED');
    await check();
  }
  const diff=()=>execFileSync('git',['diff','--',...files.map(f=>f.path)],{encoding:'utf8'});
  if(files){
    for(const f of files) writeFileSync(f.path,f.content);
    patch=diff();
    if(!patch)throw Error('EMPTY_PATCH');
  }
  await check();
  const tap=execFileSync(process.execPath,['--test','--test-reporter=tap',...task.tests],{
    stdio:files?['ignore','pipe','inherit']:'inherit',encoding:'utf8',timeout:600000,maxBuffer:8388608,env:testEnv});
  if(files){
    process.stdout.write(tap);
    if(!tap.split(/\r?\n/).some(line=>/^ok \d+ - /.test(line)&&line.replace(/^ok \d+ - /,'')===change.name) ||
       !/^# skipped 0\r?$/m.test(tap) || !/^# cancelled 0\r?$/m.test(tap))throw Error('REGRESSION_NOT_PROVEN');
  }
  await check();
  if(files){
    if(diff()!==patch || files.some(f=>readFileSync(f.path,'utf8')!==f.content)) throw Error('TESTED_CONTENT_CHANGED');
    output('digest',changeDigest(files));
  }
  if (patch) writeFileSync('max3.patch',patch);
  const outcome = patch ? 'PROPOSAL_TESTED' : 'TESTED';
  writeFileSync('max3-report.json',JSON.stringify({sha:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
    id:task.id,revision:task.revision,coverage:cloudCoverage(),tests:task.tests,digest:files?changeDigest(files):undefined,outcome},null,2));
  output('outcome',outcome);
} else throw Error('UNKNOWN_ACTION');
