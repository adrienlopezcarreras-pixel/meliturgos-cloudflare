import { readGitHubJson } from './github-json.js';
import { isConfiguredGitHubOAuthClientId } from './github-client-id.js';
/**
 * Exchange a GitHub OAuth authorization code for an access token.
 * Caller must validate callback state and browser binding BEFORE invoking.
 */
export async function exchangeGitHubCode(code, codeVerifier, env, fetcher = fetch) {
  const clientId = env?.GITHUB_OAUTH_CLIENT_ID;
  const secret = env?.GITHUB_OAUTH_CLIENT_SECRET;
  const callback = env?.GITHUB_OAUTH_REDIRECT_URI;
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(code) ||
      typeof codeVerifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier) ||
      !isConfiguredGitHubOAuthClientId(clientId) ||
      typeof secret !== 'string' || secret.length < 16 ||
      callback !== 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback') return null;
  try {
    const response = await fetcher('https://github.com/login/oauth/access_token', {
      method: 'POST',
      redirect: 'error',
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
    if (!response.ok) return null;
    const payload = await readGitHubJson(response);
    if (!payload) return null;
    if (payload?.token_type?.toLowerCase() !== 'bearer' ||
        typeof payload.access_token !== 'string' ||
        !/^[A-Za-z0-9_-]{20,512}$/.test(payload.access_token)) return null;
    return payload.access_token;
  } catch {
    return null;
  }
}
