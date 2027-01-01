import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { cloudPlan } from '../src/max3/cloud-plan.js';
import { validAuditReplacement } from '../src/max3/audit-edit-contracts.js';

const env = process.env;
const base = 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/';
const output = (key,value) => appendFileSync(env.GITHUB_OUTPUT,key+'='+value+'\n');
async function json(url, options={}) {
  const response = await fetch(url,{...options,signal:AbortSignal.timeout(20000),redirect:'error'});
  if (!response.ok) throw Error('MAX3_HTTP_'+response.status);
  return response.json();
}
async function rpc(data) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience','mel-max3-cloud-v1');
  const token = await json(url,{headers:{authorization:'Bearer '+env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
  return json(base+'dev-bridge/max3-cloud',{method:'POST',
    headers:{'x-mel-github-oidc':token.value,'content-type':'application/json'},body:JSON.stringify(data)});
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
  const result = await rpc({action});
  console.log(result.status);
  if (result.status === 'STOPPED') {
    const reason = ['CONTROL_NOT_READY','RUNNER_SHA_MISMATCH','OWNER_STOP','CLOUD_DISABLED',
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
  const result = await rpc({action,id:env.TASK,version:Number(env.VERSION),outcome});
  if (result.status !== 'RECORDED') throw Error('RECEIPT_NOT_RECORDED');
  console.log(env.TASK,outcome);
} else if (action === 'run') {
  const task = plan.find(t=>t.id===env.TASK);
  if (!task || execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()!==env.GITHUB_SHA)
    throw Error('INVALID_TASK_OR_REVISION');
  await check();
  const c = task.edit;
  let patch = '';
  if (c) {
    const source = readFileSync(c.path,'utf8');
    const lines = source.split('\n');
    const targets = lines.filter(l=>l.trim()===c.before);
    if (targets.length===1 && !source.includes(c.expected) && await validAuditReplacement(c,c.expected)) {
      const replacement = targets[0].replace(c.before,()=>c.expected);
      lines[lines.indexOf(targets[0])] = replacement;
      writeFileSync(c.path,lines.join('\n'));
      patch = execFileSync('git',['diff','--',c.path],{encoding:'utf8'});
      if (!patch) throw Error('EMPTY_PATCH');
    }
  }
  await check();
  execFileSync(process.execPath,['--test',...task.tests],{stdio:'inherit',timeout:600000,
    env:{...env,MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS:'1'}});
  await check();
  if (patch) writeFileSync('max3.patch',patch);
  const outcome = patch ? 'PROPOSAL_TESTED' : 'TESTED';
  writeFileSync('max3-report.json',JSON.stringify({sha:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
    id:task.id,revision:task.revision,tests:task.tests,outcome},null,2));
  output('outcome',outcome);
} else throw Error('UNKNOWN_ACTION');
