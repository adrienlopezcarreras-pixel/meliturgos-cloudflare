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

export async function authDashboardSettings({accountId,apiToken,fetchImpl=fetch}) {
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
  if(script.last_deployed_from!=='dash') return {};
  const subdomain=await get('scripts/mel-companion-auth/subdomain');
  if(subdomain.enabled!==true || typeof subdomain.previews_enabled!=='boolean')
    fail('AUTH_SUBDOMAIN_MISMATCH');
  const settings={preview_urls:subdomain.previews_enabled};
  if(script.observability!=null) settings.observability=readObservability(script.observability);
  return settings;
}

// The same snapshot must still be current before traffic can change.
export function dashboardGuard(credentials) {
  let baseline;
  return async () => {
    const current=await authDashboardSettings(credentials);
    if (baseline && JSON.stringify(current)!==JSON.stringify(baseline))
      fail('AUTH_DASHBOARD_CHANGED');
    baseline=current;
    return current;
  };
}
