const DEFAULT_ISSUER = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';

/**
 * Return the exact GitHub callback only when it belongs to the configured
 * HTTPS OAuth issuer. Preview deployments must use their own issuer origin.
 */
export function githubCallbackUrl(env) {
  const issuerValue = env?.MCP_OAUTH_ISSUER || DEFAULT_ISSUER;
  const callbackValue = env?.GITHUB_OAUTH_REDIRECT_URI;
  if (typeof callbackValue !== 'string' || callbackValue.length > 512) return null;
  try {
    const issuer = new URL(issuerValue);
    const callback = new URL(callbackValue);
    if (issuer.protocol !== 'https:' || issuer.username || issuer.password ||
        issuer.pathname !== '/' || issuer.search || issuer.hash) return null;
    if (callback.protocol !== 'https:' || callback.username || callback.password ||
        callback.origin !== issuer.origin || callback.pathname !== '/github/callback' ||
        callback.search || callback.hash) return null;
    return callback.toString();
  } catch {
    return null;
  }
}
