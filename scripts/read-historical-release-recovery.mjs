import {pathToFileURL} from 'node:url';
import {observeProductionProvenance,stableProductionVersionId} from './read-production-provenance.mjs';
import {inspectHistoricalFenceRelease} from './companion-historical-fence-release-policy.mjs';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{40}$/;
const CODE=/^[A-Z0-9_]{1,120}$/;
const fail=(code,detail)=>Object.assign(new Error(code),{code,...(detail?{detail}:{})});
const SAFE_DETAIL=/^(?:(?:CURRENT|PREVIOUS)_)?(?:MODERN_)?(?:HTTP_[1-5][0-9]{2}|HTTP_UNKNOWN|INVALID_JSON|API_RESULT_UNVERIFIED|TRANSPORT_UNAVAILABLE|VERSION_ID_MISMATCH|DEPLOYMENT_NOT_SINGLE_STABLE_VERSION|DEPLOYMENT_PIN_LOST|BINDINGS_MISSING|BINDINGS_NOT_ARRAY|BINDING_ENTRY_INVALID|BINDINGS_UNVERIFIED|DEPLOYMENT_PIN_CHANGED|PREDEPLOY_VERSION_MISMATCH)$/;
const checkedDetail=value=>typeof value==='string'&&SAFE_DETAIL.test(value)?value:undefined;
const checkedCode=(value,fallback)=>typeof value==='string'&&CODE.test(value)?value:fallback;

// Observation only. The previous version comes from the failed release's
// recorded pre-deploy rollback pointer, not from a guessed latest version.
export async function readHistoricalReleaseRecovery({
 accountId,apiToken,previousVersion,expectedCurrentVersion,expectedDeployedSha,fetchImpl=fetch,
 observe=observeProductionProvenance,inspect=inspectHistoricalFenceRelease
}={}){
 if(!UUID.test(previousVersion||'')||!UUID.test(expectedCurrentVersion||'')||!SHA.test(expectedDeployedSha||''))
   throw fail('RECOVERY_EXPECTED_IDENTITY_INVALID');
 if(!/^[a-f0-9]{32}$/.test(accountId||'')||typeof apiToken!=='string'||!apiToken)
   throw fail('RECOVERY_READONLY_CREDENTIAL_REQUIRED');
 if(!/^[A-Za-z0-9._~+\/-]+=*$/.test(apiToken))throw fail('RECOVERY_READONLY_CREDENTIAL_FORMAT_INVALID');
 // A changed deployment observed by the inner guard remains a veto even
 // if a subsequent transport retry observes the expected version again.
 let pinLost=false;
 const deploymentUrl='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/meliturgos/deployments';
 const pinnedFetch=async(url,init)=>{
   const response=await fetchImpl(url,init);
   if(String(url)===deploymentUrl&&response.ok){
     let body;
     try{body=await response.clone().json();}catch{return response;}
     try{if(stableProductionVersionId(body)!==expectedCurrentVersion)pinLost=true;}
     catch{pinLost=true;}
   }
   return response;
 };
 const options={accountId,apiToken,fetchImpl:pinnedFetch};
 function requireIdentity(proof){
   if(proof?.proof_source!=='live-worker-and-cloudflare-deployment'||
      proof.cloudflare_version_id!==expectedCurrentVersion||proof.deployed_sha!==expectedDeployedSha||
      proof.launch_approval_granted!==false)throw fail('RECOVERY_LIVE_IDENTITY_MISMATCH');
 }
 const before=await observe(options);requireIdentity(before);
 const continuity=await inspect({...options,phase:'verify',previousVersion,allowModernVersionRead:true});
 if(pinLost)throw fail('RECOVERY_DEPLOYMENT_PIN_LOST');
 if(continuity?.ok!==true||typeof continuity.active!=='boolean')
   throw fail(checkedCode(continuity?.code,'RECOVERY_CONTINUITY_UNVERIFIED'),checkedDetail(continuity?.detail));
 const after=await observe(options);requireIdentity(after);
 if(pinLost)throw fail('RECOVERY_DEPLOYMENT_PIN_LOST');
 if(after.cloudflare_version_id!==before.cloudflare_version_id||after.deployed_sha!==before.deployed_sha)
   throw fail('RECOVERY_LIVE_IDENTITY_CHANGED');
 return {schema:'mel.historical-release-recovery/v1',deployed_sha:after.deployed_sha,
   cloudflare_version_id:after.cloudflare_version_id,previous_version_id:previousVersion,
   historical_continuity_verified:true,registry_active:continuity.active,
   version_inventory_source:continuity.version_inventory_source==='modern-exact-version'?'modern-exact-version':'legacy-exact-version',
   proof_source:'read-only-live-identity-and-historical-continuity',observed_at:after.observed_at,
   rollback_authorized:false,launch_approval_granted:false,release_certified:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
   const proof=await readHistoricalReleaseRecovery({
    accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.COMPANION_CLOUDFLARE_READONLY_TOKEN,
    previousVersion:process.env.PREVIOUS_CLOUDFLARE_VERSION_ID,expectedCurrentVersion:process.env.EXPECTED_CURRENT_VERSION_ID,
    expectedDeployedSha:process.env.EXPECTED_DEPLOYED_SHA});
   console.log(JSON.stringify(proof));
 }catch(e){console.error(checkedCode(e?.code,'RECOVERY_OBSERVATION_FAILED')+(checkedDetail(e?.detail)?' detail='+e.detail:''));process.exitCode=1;}
}
