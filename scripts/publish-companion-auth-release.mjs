import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { stableProductionVersionId } from './read-production-provenance.mjs';
import { inspectAuthRefresh, inspectAuthVersion } from './prepare-companion-auth-release.mjs';
import { inspectPowerShellDiscovery } from './check-companion-powershell-discovery.mjs';

const versionPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail=code=>Object.assign(new Error(code),{code});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Wrangler output may contain runtime configuration. Classify locally; never emit it.
export function classifyAuthWranglerFailure(error) {
  const output = String(error?.stderr ?? '') + '\n' + String(error?.stdout ?? '');
  if (error?.code === 'ETIMEDOUT') return 'TIMEOUT';
  if (error?.code === 'ENOENT') return 'EXECUTABLE_MISSING';
  if (/conflicting remote changes|last deployed (?:from|via) the (?:dashboard|API)|last deployment[^\n]{0,160}(?:dashboard|API)|strict mode|remote configuration.*conflict|\[code: 10057\]/i.test(output)) return 'REMOTE_CONFIGURATION_CONFLICT';
  if (/authentication error|not authorized|unauthorized|permission denied|insufficient permissions|\[code: (?:10000|9109)\]/i.test(output)) return 'CLOUDFLARE_AUTHORIZATION';
  if (/missing required secret|required secrets? (?:are|is) missing|secret.*not configured/i.test(output)) return 'REQUIRED_SECRET_MISSING';
  if (/unknown argument|unknown option|unrecognized option/i.test(output)) return 'CLI_ARGUMENT_INVALID';
  if (/validation error|invalid configuration|invalid binding/i.test(output)) return 'CONFIGURATION_REJECTED';
  if (/rate limit|too many requests/i.test(output)) return 'RATE_LIMITED';
  return 'COMMAND_FAILED';
}

// Use one argument builder for the exact non-mutating upload preflight and
// the approved upload. Do not silently substitute a deploy command.
export function authUploadArgs(configPath,sha,{outdir}={}){
  if(!['.companion-auth-release.json','.companion-auth-publish.json'].includes(configPath) ||
     !/^[a-f0-9]{40}$/.test(sha||''))throw fail('AUTH_UPLOAD_INPUT_INVALID');
  const args=['versions','upload','--config',configPath,'--keep-vars','--strict','--tag',sha];
  if(outdir!==undefined){
    if(typeof outdir!=='string'||!outdir)throw fail('AUTH_UPLOAD_INPUT_INVALID');
    args.push('--dry-run','--outdir',outdir);
  }
  return args;
}

function runAuthWrangler(args,phase,env=process.env){
  try{
    return execFileSync('node_modules/.bin/wrangler',args,{env,stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:2*1024*1024});
  }catch(error){
    throw fail('AUTH_WRANGLER_'+phase+'_'+classifyAuthWranglerFailure(error));
  }
}

export function uploadedAuthVersion(output) {
  const records=output.trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(x=>x.type==='version-upload');
  if(records.length!==1 || records[0].worker_name!=='mel-companion-auth' ||
      !versionPattern.test(records[0].version_id || '')) throw fail('AUTH_UPLOAD_RECEIPT_INVALID');
  return records[0].version_id;
}

export async function publishAuthRefresh({inspect,discovery,upload,inspectCandidate,activate,active,verify,restore,stagePowerShell=false}) {
  if(typeof stagePowerShell!=='boolean') throw fail('AUTH_STAGE_MODE_INVALID');
  if(typeof inspectCandidate!=='function') throw fail('AUTH_CANDIDATE_INSPECTION_REQUIRED');
  const original=await inspect();
  if(!versionPattern.test(original.previousVersion || '') || original.config?.vars?.COMPANION_MCP_POWERSHELL_ENABLED!=='false')
    throw fail('AUTH_REFRESH_BASELINE_INVALID');
  if(!(await discovery()).ok) throw fail('AUTH_DISCOVERY_BASELINE_FAILED');
  const candidateConfig=stagePowerShell
    ? {...original.config,vars:{...original.config.vars,COMPANION_MCP_POWERSHELL_ENABLED:'true'}}
    : original.config;
  const candidate=await upload(candidateConfig);
  if(!versionPattern.test(candidate || '') || candidate===original.previousVersion) throw fail('AUTH_CANDIDATE_INVALID');
  const uploadedConfig=await inspectCandidate(candidate,candidateConfig);
  if(!same(uploadedConfig,candidateConfig))throw fail('AUTH_CANDIDATE_SETTINGS_MISMATCH');
  // Never promote a candidate if the serving version or binding configuration changed.
  const before=await inspect();
  if(before.previousVersion!==original.previousVersion || !same(before.config,original.config))
    throw fail('AUTH_REFRESH_BASELINE_CHANGED');
  // Recheck both public boundaries after upload, before any traffic change.
  // The issuer may be stable while the resource is changed independently.
  if(stagePowerShell && !(await discovery()).ok) throw fail('AUTH_STAGE_DISCOVERY_CHANGED');
  try {
    await activate(candidate);
    await verify(candidate,candidateConfig);
    return {previousVersion:original.previousVersion,candidate,rolledBack:false};
  } catch {
    // Roll back only our own promoted version; never overwrite a third-party deployment.
    const current=await active();
    if(current===original.previousVersion) throw fail('AUTH_PROMOTION_NOT_APPLIED');
    if(current!==candidate) throw fail('AUTH_CONCURRENT_DEPLOYMENT_MANUAL_REVIEW');
    await restore(original.previousVersion);
    await verify(original.previousVersion,original.config);
    throw fail('AUTH_PROMOTION_FAILED_ROLLBACK_VERIFIED');
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  let scratch, ownsConfig=false;
  try {
    // This preflight has no publication path or write credentials.
    if(process.argv[2]==='--dry-run'){
      const sha=process.env.GITHUB_SHA;
      if(process.env.EXPECTED_SHA!==sha)throw fail('AUTH_UPLOAD_INPUT_INVALID');
      scratch=mkdtempSync(join(tmpdir(),'companion-auth-dry-run-'));
      runAuthWrangler(authUploadArgs('.companion-auth-release.json',sha,{outdir:scratch}),'DRY_RUN');
      console.log('AUTH_EXACT_VERSION_UPLOAD_DRY_RUN_OK');
    }else{
    // Independent workflow checks also validate actor, exact main SHA and approval.
    const stageMode=process.env.AUTH_SCOPE_STAGE || 'false';
    if(!['true','false'].includes(stageMode)) throw fail('AUTH_STAGE_MODE_INVALID');
    const stagePowerShell=stageMode==='true';
    const requiredApproval=stagePowerShell?'AUTH_POWERSHELL_SCOPE_APPROVED':'AUTH_REFRESH_APPROVED';
    if(process.env.AUTH_PUBLISH_APPROVAL!==requiredApproval ||
        !/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA || '') ||
        process.env.EXPECTED_SHA!==process.env.GITHUB_SHA) throw fail('AUTH_PUBLICATION_NOT_APPROVED');
    const template=JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc',import.meta.url),'utf8'));
    const creds={accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN};
    const inspect=()=>inspectAuthRefresh(template,creds);
    const discovery=()=>inspectPowerShellDiscovery('disabled',globalThis.fetch,{requireDesktop:stagePowerShell});
    const active=async()=>{
      const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+creds.accountId+'/workers/scripts/mel-companion-auth/deployments',{
        headers:{authorization:'Bearer '+creds.apiToken},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
      if(res.status!==200)throw fail('AUTH_ACTIVE_VERSION_UNAVAILABLE');
      return stableProductionVersionId(await res.json());
    };
    scratch=mkdtempSync(join(tmpdir(),'companion-auth-version-'));
    const configPath='.companion-auth-publish.json';
    const run=(args,env=process.env)=>runAuthWrangler(args,args[0]==='rollback'?'ROLLBACK':args[1]==='upload'?'UPLOAD':'PROMOTION',env);
    const result=await publishAuthRefresh({
      inspect,discovery,stagePowerShell,
      upload:config=>{
        writeFileSync(configPath,JSON.stringify(config),{flag:'wx',mode:0o600});
        ownsConfig=true;
        const receipt=join(scratch,'upload.jsonl');
        // Compile the actual staged candidate (which may differ from the
        // disabled baseline) with exactly the same arguments before upload.
        runAuthWrangler(authUploadArgs(configPath,process.env.GITHUB_SHA,{outdir:join(scratch,'build')}),
          'DRY_RUN',{...process.env,WRANGLER_OUTPUT_FILE_PATH:join(scratch,'dry-run.jsonl')});
        run(authUploadArgs(configPath,process.env.GITHUB_SHA),
          {...process.env,WRANGLER_OUTPUT_FILE_PATH:receipt});
        let receiptText;
        try { receiptText=readFileSync(receipt,'utf8'); } catch { throw fail('AUTH_UPLOAD_RECEIPT_MISSING'); }
        try { return uploadedAuthVersion(receiptText); } catch { throw fail('AUTH_UPLOAD_RECEIPT_INVALID'); }
      },
      inspectCandidate:(id,config)=>inspectAuthVersion(template,{...creds,versionId:id,expectedPowerShell:config.vars.COMPANION_MCP_POWERSHELL_ENABLED==='true'}),
      activate:id=>run(['versions','deploy',id+'@100%','--config',configPath,'--yes']),
      active,
      verify:async(id,config)=>{
        for(let attempt=0;attempt<5;attempt++){
          try{
            const expectedPowerShell=config.vars.COMPANION_MCP_POWERSHELL_ENABLED==='true';
            const live=await inspectAuthRefresh(template,{...creds,expectedPowerShell});
            const mode=expectedPowerShell?'auth-only':'disabled';
            if(live.previousVersion===id && same(live.config,config) && (await inspectPowerShellDiscovery(mode,globalThis.fetch,{requireDesktop:stagePowerShell})).ok) return;
          }catch{}
          if(attempt<4) await new Promise(resolve=>setTimeout(resolve,2000));
        }
        throw fail('AUTH_POSTDEPLOY_PROOF_FAILED');
      },
      restore:id=>run(['rollback',id,'--config',configPath,'--message','Restore previous auth Worker after failed verification'])
    });
    console.log(JSON.stringify({ok:true,previous_version:result.previousVersion,active_version:result.candidate,powershell_enabled:stagePowerShell,resource_powershell_enabled:false}));
    }
  }catch(error){
    console.error(error?.code && /^[A-Z0-9_]+$/.test(error.code)?error.code:'AUTH_PUBLICATION_FAILED');
    process.exitCode=1;
  }finally{
    if(scratch)rmSync(scratch,{recursive:true,force:true});
    if(ownsConfig)rmSync('.companion-auth-publish.json',{force:true});
  }
}
