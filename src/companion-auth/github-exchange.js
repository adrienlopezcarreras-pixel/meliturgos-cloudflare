import { githubSecret, githubBearer } from './github-credentials.js';
import { readGitHubJson } from './github-json.js';
import { isConfiguredGitHubOAuthClientId } from './github-client-id.js';
// Only fixed reason labels are logged. Never log upstream bodies, URLs, codes or credentials.
const KNOWN_ERRORS = new Set(['incorrect_client_credentials','redirect_uri_mismatch','bad_verification_code','unverified_user_email','unsupported_grant_type','incorrect_code_verifier','invalid_grant','access_denied']);
function failure(reason) {
  console.warn('companion_oauth_exchange', reason);
  return null;
}
/**
 * Exchange a GitHub OAuth authorization code for an access token.
 * Caller must validate callback state and browser binding BEFORE invoking.
 */
export async function exchangeGitHubCode(code, codeVerifier, env, fetcher = fetch) {
  const clientId = env?.GITHUB_OAUTH_CLIENT_ID;
  const secret = githubSecret(env);
  const callback = env?.GITHUB_OAUTH_REDIRECT_URI;
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(code) ||
      typeof codeVerifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier) ||
      !isConfiguredGitHubOAuthClientId(clientId) ||
      !secret ||
      callback !== 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback') return failure('invalid_local_configuration_or_input');
  try {
    const response = await fetcher('https://github.com/login/oauth/access_token', {
      method: 'POST',
      // workerd rejects 'error'. Manual mode never follows a redirect.
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'mel-companion-auth'
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: secret,
        code,
        redirect_uri: callback,
        code_verifier: codeVerifier
      }),
      signal: AbortSignal.timeout(5000)
    });
    if (response.status !== 200 || response.redirected) return failure('upstream_http_' + (Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : 'unknown'));
    const payload = await readGitHubJson(response);
    if (!payload) return failure('invalid_upstream_json');
    if (payload?.token_type?.toLowerCase() !== 'bearer' ||
        Object.hasOwn(payload, 'error') || !githubBearer(payload.access_token)) {
      return failure(KNOWN_ERRORS.has(payload.error) ? payload.error : 'invalid_token_response');
    }
    return payload.access_token;
  } catch {
    return failure('transport_or_parse_failure');
  }
}
