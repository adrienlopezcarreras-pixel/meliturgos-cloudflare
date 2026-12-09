#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const allowedName = /^mel-pd(?:b)?-[1-9]\d*-[1-9]\d*$/;
const error = code => Object.assign(new Error(code), { code });

// Only a successful upload followed by this exact subdomain error qualifies.
// An upload of another name, an unrelated 10007, or a CLI crash does not.
export function isPostUploadSubdomainRace(log, name) {
  if (!allowedName.test(name || '') || typeof log !== 'string') return false;
  const lines = log.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const upload = lines.findIndex(line => line.trim().startsWith('Uploaded ' + name + ' ('));
  if (upload < 0) return false;
  const tail = lines.slice(upload + 1).join('\n');
  const endpoint = '/workers/scripts/' + name + '/subdomain)';
  const errors = [...tail.matchAll(/\[code:\s*(\d+)\]/g)].map(m => m[1]);
  return tail.includes(endpoint) && errors.length === 1 && errors[0] === '10007';
}

// Set only the route on the disposable Worker already uploaded by this run.
// Never redeploy the script through Wrangler after its post-upload 10007.
// The calling workflow still requires three authenticated health responses
// and the full encrypted backup/restore and cleanup gates.
export async function completeEphemeralRoute({
  name, log, accountId, token, runId, runAttempt, request = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), report = () => {},
} = {}) {
  if (!allowedName.test(name || '') ||
      !['mel-pd-', 'mel-pdb-'].some(prefix => name === prefix + runId + '-' + runAttempt) ||
      !/^[a-f0-9]{32}$/i.test(accountId || '') || typeof token !== 'string' || !token.trim())
    throw error('EPHEMERAL_ROUTE_IDENTITY_INVALID');
  if (!isPostUploadSubdomainRace(log, name)) throw error('EPHEMERAL_ROUTE_UPLOAD_NOT_PROVEN');
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + name + '/subdomain';
  for (let attempt = 1; attempt <= 8; attempt++) {
    let response, body;
    try {
      response = await request(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, previews_enabled: false }),
      });
      try { body = await response.json(); } catch {}
    } catch {
      report({ attempt, status: 'TRANSPORT' });
    }
    if (response) {
      if (response.status === 200 && body?.success === true &&
          body?.result?.enabled === true && body?.result?.previews_enabled === false)
        return { ok: true, attempts: attempt };
      const missing = (response.status === 400 || response.status === 404) &&
        Array.isArray(body?.errors) && body.errors.length > 0 &&
        body.errors.every(e => e?.code === 10007);
      const retryable = missing || response.status === 429 || response.status >= 500;
      report({ attempt, status: response.status, visibility_gap: missing });
      if (!retryable) throw error('EPHEMERAL_ROUTE_UPDATE_REJECTED');
    }
    if (attempt < 8) await sleep(4000);
  }
  throw error('EPHEMERAL_ROUTE_PROPAGATION_TIMEOUT');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await completeEphemeralRoute({
      name: process.argv[2], log: await readFile(process.argv[3], 'utf8'),
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN,
      runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT,
      report: row => console.log(JSON.stringify({ event: 'EPHEMERAL_ROUTE_RETRY', ...row })),
    });
    console.log(JSON.stringify({ event: 'EPHEMERAL_ROUTE_ENABLED', ...result }));
  } catch (e) {
    console.error(['EPHEMERAL_ROUTE_IDENTITY_INVALID','EPHEMERAL_ROUTE_UPLOAD_NOT_PROVEN','EPHEMERAL_ROUTE_UPDATE_REJECTED','EPHEMERAL_ROUTE_PROPAGATION_TIMEOUT'].includes(e?.code) ? e.code : 'EPHEMERAL_ROUTE_RECOVERY_FAILED');
    process.exitCode = 1;
  }
}
