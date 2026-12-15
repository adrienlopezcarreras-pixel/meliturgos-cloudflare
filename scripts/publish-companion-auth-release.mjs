import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { stableProductionVersionId } from './read-production-provenance.mjs';
import { inspectAuthRefresh, inspectAuthVersion } from './prepare-companion-auth-release.mjs';
import { dashboardGuard } from './companion-auth-dashboard.mjs';
import { inspectPowerShellDiscovery } from './check-companion-powershell-discovery.mjs';
import { inspectCapabilityDiscovery } from './check-companion-capability-discovery.mjs';

const versionPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail=code=>Object.assign(new Error(code),{code});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Wrangler output may contain runtime configuration. Classify locally; never emit it.
export function classifyAuthWranglerFailure(error) {
  const output = String(error?.stderr ?? '') + '\n' + String(error?.stdout ?? '');
  if (error?.code === 'ETIMEDOUT') return 'TIMEOUT';
  if (error?.code === 'ENOENT') return 'EXECUTABLE_MISSING';
  if (/differs from the remote configuration of your Worker set via the Cloudflare Dashboard/i.test(output)) {
    // Only fixed section labels may leave this process, never variable names or values.
    const diff=output.replace(/\x1b\[[0-9;]*m/g,'');
    const sections=['vars','kv_namespaces','routes','observability','limits','placement',
      'compatibility_date','compatibility_flags','preview_urls','workers_dev','tail_consumers','triggers'];
    const matched=sections.filter(key=>new RegExp('^ *[+-]? +'+key+':','m').test(diff));
    return matched.length ? 'DASHBOARD_CONFLICT_'+matched.join('_').toUpperCase() : 'DASHBOARD_CONFLICT';
  }
  if (/aborting the upload operation because of conflicts|last updated via the script API|conflicting remote changes|last deployed (?:from|via) the (?:dashboard|API)|strict mode|remote configuration.*conflict/i.test(output)) return 'REMOTE_CONFIGURATION_CONFLICT';
  if (/authentication error|not authorized|unauthorized|permission denied|insufficient permissions|\[code: (?:10000|9109)\]/i.test(output)) return 'CLOUDFLARE_AUTHORIZATION';
  if (/missing required secret|required secrets? (?:are|is) missing|secret.*not configured/i.test(output)) return 'REQUIRED_SECRET_MISSING';
  if (/unknown argument|unknown option|unrecognized option/i.test(output)) return 'CLI_ARGUMENT_INVALID';
  if (/validation error|invalid configuration|invalid binding/i.test(output)) return 'CONFIGURATION_REJECTED';
  if (/rate limit|too many requests/i.test(output)) return 'RATE_LIMITED';
  return 'COMMAND_FAILED';
}

export function uploadedAuthVersion(output) {
  const records=output.trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(x=>x.type==='version-upload');
  if(records.length!==1 || records[0].worker_name!=='mel-companion-auth' ||
      !versionPattern.test(records[0].version_id || '')) throw fail('AUTH_UPLOAD_RECEIPT_INVALID');
  return records[0].version_id;
}

export function authUploadManifest(config,dashboard){
  const {powerShellFlagPresent,capabilityFlagPresent,...manifest}=config;
  const vars={...config.vars};
  if(powerShellFlagPresent===false && vars.COMPANION_MCP_POWERSHELL_ENABLED==='false')
    delete vars.COMPANION_MCP_POWERSHELL_ENABLED;
  if(capabilityFlagPresent===false && vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED==='false')
    delete vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED;
  return {...manifest,...dashboard,main:resolve(manifest.main),vars};
}

export async function publishAuthRefresh({inspect,discovery,upload,inspectCandidate,activate,active,verify,restore,stagePowerShell=false,stageCapabilityBus=false}) {
  if(typeof stagePowerShell!=='boolean'||typeof stageCapabilityBus!=='boolean'||(stagePowerShell&&stageCapabilityBus))
    throw fail('AUTH_STAGE_MODE_INVALID');
  if(typeof inspectCandidate!=='function') throw fail('AUTH_CANDIDATE_INSPECTION_REQUIRED');
  const original=await inspect();
  const vars=original.config?.vars||{};
  if(!versionPattern.test(original.previousVersion || '')) throw fail('AUTH_REFRESH_BASELINE_INVALID');
  if(stageCapabilityBus){
    if(vars.COMPANION_MCP_POWERSHELL_ENABLED!=='true'||vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED!=='false')
      throw fail('AUTH_CAPABILITY_STAGE_BASELINE_INVALID');
  }else if(vars.COMPANION_MCP_POWERSHELL_ENABLED!=='false'){
    throw fail('AUTH_REFRESH_BASELINE_INVALID');
  }
  if(!(await discovery()).ok) throw fail('AUTH_DISCOVERY_BASELINE_FAILED');
  let candidateConfig=original.config;
  if(stagePowerShell){
    candidateConfig={...original.config,...(Object.hasOwn(original.config,'powerShellFlagPresent')?{powerShellFlagPresent:true}:{}),
      vars:{...original.config.vars,COMPANION_MCP_POWERSHELL_ENABLED:'true'}};
  }else if(stageCapabilityBus){
    candidateConfig={...original.config,capabilityFlagPresent:true,
      vars:{...original.config.vars,COMPANION_MCP_POWERSHELL_ENABLED:'true',MEL_CAPABILITY_MCP_OAUTH_ENABLED:'true'}};
  }
  const candidate=await upload(candidateConfig);
  if(!versionPattern.test(candidate || '') || candidate===original.previousVersion) throw fail('AUTH_CANDIDATE_INVALID');
  const uploadedConfig=await inspectCandidate(candidate,candidateConfig);
  if(!same(uploadedConfig,candidateConfig))throw fail('AUTH_CANDIDATE_SETTINGS_MISMATCH');
  // Never promote a candidate if the serving version or binding configuration changed.
  const before=await inspect();
  if(before.previousVersion!==original.previousVersion || !same(before.config,original.config))
    throw fail('AUTH_REFRESH_BASELINE_CHANGED');
  // Recheck public metadata after upload before any traffic change. For the
  // CapabilityBus stage, the resource endpoint remains closed and PowerShell
  // plus desktop/control discovery must stay exactly as before.
  if((stagePowerShell||stageCapabilityBus) && !(await discovery()).ok)
    throw fail(stageCapabilityBus?'AUTH_CAPABILITY_STAGE_DISCOVERY_CHANGED':'AUTH_STAGE_DISCOVERY_CHANGED');
  try {
    await activate(candidate);
    await verify(candidate,candidateConfig);
    return {previousVersion:original.previousVersion,candidate,rolledBack:false,
      powershell_enabled:candidateConfig.vars.COMPANION_MCP_POWERSHELL_ENABLED==='true',
      capability_oauth_enabled:candidateConfig.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED==='true'};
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
  let scratch;
  try {
    // Independent workflow checks also validate actor, exact main SHA and approval.
    const stageMode=process.env.AUTH_SCOPE_STAGE || 'false';
    const capabilityStage=process.env.AUTH_CAPABILITY_SCOPE_STAGE || 'false';
    if(!['true','false'].includes(stageMode)||!['true','false'].includes(capabilityStage)||
       (stageMode==='true'&&capabilityStage==='true')) throw fail('AUTH_STAGE_MODE_INVALID');
    const stagePowerShell=stageMode==='true';
    const stageCapabilityBus=capabilityStage==='true';
    const requiredApproval=stageCapabilityBus?'AUTH_CAPABILITY_SCOPE_APPROVED':
      stagePowerShell?'AUTH_POWERSHELL_SCOPE_APPROVED':'AUTH_REFRESH_APPROVED';
    if(process.env.AUTH_PUBLISH_APPROVAL!==requiredApproval ||
        !/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA || '') ||
        process.env.EXPECTED_SHA!==process.env.GITHUB_SHA) throw fail('AUTH_PUBLICATION_NOT_APPROVED');
    const template=JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc',import.meta.url),'utf8'));
    const creds={privatePublication:true,accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN};
    const checkDashboard=dashboardGuard(creds);
    let dashboard;
    const inspect=async()=>{
      const snapshot=await inspectAuthRefresh(template,{...creds,
        expectedPowerShell:stageCapabilityBus||stagePowerShell,
        expectedCapabilityOAuth:stageCapabilityBus});
      if(snapshot.previousVersion!==process.env.AUTH_PREPARED_VERSION)
        throw fail('AUTH_REFRESH_BASELINE_CHANGED');
      // Compare only with the serving version before upload. A staged candidate
      // can subsequently change the latest Dashboard bindings before promotion.
      dashboard=await checkDashboard(dashboard ? undefined : authUploadManifest(snapshot.config,{}).vars);
      return snapshot;
    };
    const discovery=stageCapabilityBus
      ? ()=>inspectCapabilityDiscovery('disabled',globalThis.fetch,{requirePowerShell:true})
      : ()=>inspectPowerShellDiscovery('disabled',globalThis.fetch,{requireDesktop:stagePowerShell});
    const active=async()=>{
      const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+creds.accountId+'/workers/scripts/mel-companion-auth/deployments',{
        headers:{authorization:'Bearer '+creds.apiToken},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
      if(res.status!==200)throw fail('AUTH_ACTIVE_VERSION_UNAVAILABLE');
      return stableProductionVersionId(await res.json());
    };
    scratch=mkdtempSync(join(tmpdir(),'companion-auth-version-'));
    const configPath=join(scratch,'worker.json');
    const run=(args,env=process.env)=>{
      const phase=args[0]==='rollback'?'ROLLBACK':args[1]==='upload'?'UPLOAD':'PROMOTION';
      try {
        return execFileSync('node_modules/.bin/wrangler',args,{env:{...env,WRANGLER_LOG_PATH:scratch,WRANGLER_LOG_SANITIZE:'true',WRANGLER_SEND_METRICS:'false'},stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:2*1024*1024});
      } catch(error) {
        const code='AUTH_WRANGLER_'+phase+'_'+classifyAuthWranglerFailure(error);
        console.error(code);
        throw fail(code);
      }
    };
    const result=await publishAuthRefresh({
      inspect,discovery,stagePowerShell,stageCapabilityBus,
      upload:config=>{
        const manifest=authUploadManifest(config,dashboard);
        writeFileSync(configPath,JSON.stringify(manifest),{flag:'wx',mode:0o600});
        const receipt=join(scratch,'upload.jsonl');
        // Validate the actual candidate, including the stage flag. Keep the full
        // revision in the message without relying on version tag length limits.
        const args=['versions','upload','--config',configPath,'--keep-vars','--strict','--message','OAuth '+process.env.GITHUB_SHA];
        run([...args,'--dry-run']);
        run(args,
          {...process.env,WRANGLER_OUTPUT_FILE_PATH:receipt});
        let receiptText;
        try { receiptText=readFileSync(receipt,'utf8'); } catch { throw fail('AUTH_UPLOAD_RECEIPT_MISSING'); }
        try { return uploadedAuthVersion(receiptText); } catch { throw fail('AUTH_UPLOAD_RECEIPT_INVALID'); }
      },
      inspectCandidate:(id,config)=>inspectAuthVersion(template,{...creds,versionId:id,
        expectedPowerShell:config.vars.COMPANION_MCP_POWERSHELL_ENABLED==='true',
        expectedCapabilityOAuth:config.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED==='true'}),
      activate:id=>run(['versions','deploy',id+'@100%','--config',configPath,'--yes']),
      active,
      verify:async(id,config)=>{
        for(let attempt=0;attempt<5;attempt++){
          try{
            const expectedPowerShell=config.vars.COMPANION_MCP_POWERSHELL_ENABLED==='true';
            const expectedCapabilityOAuth=config.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED==='true';
            const live=await inspectAuthRefresh(template,{...creds,expectedPowerShell,expectedCapabilityOAuth});
            const discoveryCheck=stageCapabilityBus
              ? await inspectCapabilityDiscovery(expectedCapabilityOAuth?'auth-only':'disabled',globalThis.fetch,{requirePowerShell:true})
              : await inspectPowerShellDiscovery(expectedPowerShell?'auth-only':'disabled',globalThis.fetch,{requireDesktop:stagePowerShell});
            if(live.previousVersion===id && same(live.config,config) && discoveryCheck.ok) return;
          }catch{}
          if(attempt<4) await new Promise(resolve=>setTimeout(resolve,2000));
        }
        throw fail('AUTH_POSTDEPLOY_PROOF_FAILED');
      },
      restore:id=>run(['rollback',id,'--config',configPath,'--message','Restore previous auth Worker after failed verification'])
    });
    console.log(JSON.stringify({ok:true,previous_version:result.previousVersion,active_version:result.candidate,
      powershell_enabled:stageCapabilityBus||stagePowerShell,capability_oauth_enabled:stageCapabilityBus,
      capability_resource_enabled:false,capability_resource_http_enabled:false,consent_verified:false,execution_verified:false}));
  }catch(error){
    console.error(error?.code && /^[A-Z0-9_]+$/.test(error.code)?error.code:'AUTH_PUBLICATION_FAILED');
    process.exitCode=1;
  }finally{
    if(scratch)rmSync(scratch,{recursive:true,force:true});
  }
}
