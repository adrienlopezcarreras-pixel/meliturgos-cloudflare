// One Workers-compatible transport for the three release/repair proof reads.
// No configurable host, redirects, raw exception details or partial approval.
const ROOT = 'https://api.github.com/repos/adrienlopezcarreras-pixel/meliturgos-cloudflare/';
const PATH = /^(?:actions\/runs\/[1-9][0-9]*(?:\/(?:attempts\/[1-9][0-9]*\/)?jobs\?per_page=100)?|compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40})$/;
export async function readRepairGitHubJson(path, { token, fetchImpl = fetch } = {}) {
  if (typeof path !== 'string' || !PATH.test(path) || typeof token !== 'string' || !token)
    return { ok: false, code: 'INPUT_INVALID' };
  let response;
  try {
    response = await fetchImpl(ROOT + path, {
      redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`,
        'user-agent': 'MEL-verified-repair-release' },
    });
  } catch { return { ok: false, code: 'FETCH_FAILED' }; }
  // Workers rejects redirect:error before sending. Manual mode instead exposes
  // every 3xx here and never sends this bearer to the Location destination.
  if (!response?.ok) return { ok: false, code: `HTTP_${Number(response?.status) || 0}` };
  try { return { ok: true, data: await response.json() }; }
  catch { return { ok: false, code: 'JSON_INVALID' }; }
}

export function classifyMax2GitHubError({status,code,transient=false}={}) {
  if (!Number.isSafeInteger(status) || status < 100 || status > 599)
    return {kind:'UNKNOWN',recoverable:false};
  if ([408,429,500,502,503,504].includes(status) || transient)
    return {kind:'TRANSIENT',recoverable:true};
  if ([401,403,404,422].includes(status))
    return {kind:'PERMANENT',recoverable:false};
  if (status >= 400)
    return {kind:'PERMANENT',recoverable:false};
  return {kind:'SUCCESS',recoverable:false};
}

export function validateMax2GitHubResponseSchema(data,{kind}={}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {ok:false,code:'GITHUB_RESPONSE_INVALID'};
  if (kind==='run' && (!Number.isSafeInteger(data.id) || typeof data.head_sha!=='string'))
    return {ok:false,code:'GITHUB_RUN_SCHEMA_INVALID'};
  if (kind==='jobs' && (!Array.isArray(data.jobs) || !Number.isSafeInteger(data.total_count)))
    return {ok:false,code:'GITHUB_JOBS_SCHEMA_INVALID'};
  if (kind==='commit' && typeof data.sha!=='string')
    return {ok:false,code:'GITHUB_COMMIT_SCHEMA_INVALID'};
  return {ok:true};
}

export function reconcileMax2GitHubWrite({requestedSha,remoteSha,expectedHeadSha,operation='write'}={}) {
  if (!/^[a-f0-9]{40}$/.test(String(requestedSha||'')) ||
      !/^[a-f0-9]{40}$/.test(String(remoteSha||'')) ||
      !/^[a-f0-9]{40}$/.test(String(expectedHeadSha||'')))
    return {kind:'WAIT',code:'GITHUB_RECONCILIATION_IDENTITY_INVALID'};
  if (remoteSha===requestedSha && requestedSha===expectedHeadSha)
    return {kind:'MATCHED',replayed:false};
  if (remoteSha===expectedHeadSha)
    return {kind:'ALREADY_APPLIED',replayed:false};
  if (remoteSha!==requestedSha && remoteSha!==expectedHeadSha)
    return {kind:'WAIT',code:'GITHUB_AMBIGUOUS_WRITE'};
  return {kind:'WAIT',code:'GITHUB_WRITE_REF_MISMATCH',operation};
}
