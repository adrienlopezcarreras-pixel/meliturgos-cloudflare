import { privateAuthVariables } from './prepare-companion-auth-release.mjs';
// Service-level settings are separate from immutable version bindings.
// Never copy arbitrary dashboard fields, bindings, destinations or credentials.
const fail = code => { throw Object.assign(new Error(code), {code}); };
function readObservability(value, section='root') {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('AUTH_OBSERVABILITY_INVALID');
  const result={};
  for (const key of Object.keys(value).sort()) {
    const field=value[key];
    if (section==='root' && ['logs','traces'].includes(key)) {
      result[key]=readObservability(field,key);
    } else if (key==='head_sampling_rate' && Number.isFinite(field) && field>=0 && field<=1) {
      result[key]=field;
    } else if (typeof field==='boolean' && (key==='enabled' ||
      (section==='root' && key==='redact_query_string') ||
      (section==='logs' && key==='invocation_logs') ||
      (section!=='root' && key==='persist'))) {
      result[key]=field;
    } else {
      fail('AUTH_OBSERVABILITY_UNSUPPORTED');
    }
  }
  return result;
}

async function readEnvironmentSnapshot({accountId,apiToken,fetchImpl=fetch},expectedVars) {
  if (!/^[0-9a-f]{32}$/i.test(accountId || '') || !apiToken) fail('AUTH_READ_CREDENTIALS_MISSING');
  async function get(path) {
    const response=await fetchImpl('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/'+path,{
      headers:{authorization:'Bearer '+apiToken}, redirect:'error', cache:'no-store',signal:AbortSignal.timeout(20000)
    });
    if(response.status!==200) fail('AUTH_DASHBOARD_UNAVAILABLE');
    const data=await response.json();
    if(data?.success!==true || !data.result) fail('AUTH_DASHBOARD_UNAVAILABLE');
    return data.result;
  }
  const service=await get('services/mel-companion-auth');
  const script=service.default_environment?.script;
  if(!script) fail('AUTH_DASHBOARD_UNAVAILABLE');
  if(script.last_deployed_from==='api') fail('AUTH_SCRIPT_API_CONFLICT');
  // A versions upload can change last_deployed_from before it receives any
  // traffic. Never let provenance select which settings are compared.
  // Read the same environment endpoints as Wrangler's strict pre-upload diff.
  // The service summary can omit settings present on the deployed environment.
  const environment=service.default_environment.environment;
  if(typeof environment!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(environment))
    fail('AUTH_DASHBOARD_ENVIRONMENT_INVALID');
  const path='services/mel-companion-auth/environments/'+environment;
  if(expectedVars!==undefined){
    const remote=privateAuthVariables(await get(path+'/bindings'));
    if(Object.keys(remote).length!==Object.keys(expectedVars).length ||
       Object.keys(remote).some(key=>!Object.hasOwn(expectedVars,key) || remote[key]!==expectedVars[key]))
      fail('AUTH_DASHBOARD_VARIABLE_DRIFT');
  }
  const [detail,subdomain]=await Promise.all([get(path),get(path+'/subdomain')]);
  const runtime=detail.script;
  if(!runtime || typeof runtime!=='object' || Array.isArray(runtime))
    fail('AUTH_DASHBOARD_UNAVAILABLE');
  if(subdomain.enabled!==true || typeof subdomain.previews_enabled!=='boolean')
    fail('AUTH_SUBDOMAIN_MISMATCH');
  const settings={preview_urls:subdomain.previews_enabled};
  if(runtime.observability!=null) settings.observability=readObservability(runtime.observability);
  if(runtime.placement_mode==='smart') settings.placement={mode:'smart'};
  if(runtime.limits!=null){
    const {cpu_ms}=runtime.limits;
    if(Object.keys(runtime.limits).length!==1 || !Number.isSafeInteger(cpu_ms) || cpu_ms<1)
      fail('AUTH_DASHBOARD_LIMITS_UNSUPPORTED');
    settings.limits={cpu_ms};
  }
  return {environment,settings};
}

export async function authDashboardSettings(credentials,expectedVars){
  return (await readEnvironmentSnapshot(credentials,expectedVars)).settings;
}

// The same snapshot must still be current before traffic can change.
export function dashboardGuard(credentials) {
  let baseline;
  return async expectedVars => {
    const current=await readEnvironmentSnapshot(credentials,expectedVars);
    if (baseline && JSON.stringify(current)!==JSON.stringify(baseline))
      fail('AUTH_DASHBOARD_CHANGED');
    baseline=current;
    return current.settings;
  };
}
