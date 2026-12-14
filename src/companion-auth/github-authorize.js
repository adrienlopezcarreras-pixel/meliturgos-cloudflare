import { isConfiguredGitHubOAuthClientId } from './github-client-id.js';
import { githubCallbackUrl } from './github-callback.js';

/**
 * Construct GitHub's upstream authorization URL. The caller must obtain
 * state from oauth.beginUpstream() after browser-bound client consent.
 * Never accept state or redirect URI directly from an incoming query string.
 */
export function githubAuthorizationUrl(state, codeChallenge, env) {
  const id = env?.GITHUB_OAUTH_CLIENT_ID;
  const callback = githubCallbackUrl(env);
  if (!isConfiguredGitHubOAuthClientId(id) ||
      !callback ||
      typeof state !== 'string' || !/^[A-Za-z0-9_-]{20,512}$/.test(state) ||
      typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) return null;
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', id);
  url.searchParams.set('redirect_uri', callback);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('allow_signup', 'false');
  // No repo, user, or email scope is needed for GET /user identity check.
  return url.toString();
}
