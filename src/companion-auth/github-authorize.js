const CALLBACK = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback';

/**
 * Construct GitHub's upstream authorization URL. The caller must obtain
 * state from oauth.beginUpstream() after browser-bound client consent.
 * Never accept state or redirect URI directly from an incoming query string.
 */
export function githubAuthorizationUrl(state, env) {
  const id = env?.GITHUB_OAUTH_CLIENT_ID;
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{8,128}$/.test(id) ||
      typeof state !== 'string' || !/^[A-Za-z0-9_-]{20,512}$/.test(state) ||
      env?.GITHUB_OAUTH_REDIRECT_URI !== CALLBACK) return null;
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', id);
  url.searchParams.set('redirect_uri', CALLBACK);
  url.searchParams.set('state', state);
  // No repo, user, or email scope is needed for GET /user identity check.
  return url.toString();
}
