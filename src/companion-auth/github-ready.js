import { githubSecret } from './github-credentials.js';
import { isConfiguredGitHubOAuthClientId } from './github-client-id.js';
import { githubCallbackUrl } from './github-callback.js';

/**
 * Gate the GitHub owner-login feature on complete runtime configuration.
 * The feature is off unless explicitly enabled. No credentials are logged.
 */
export function githubLoginReady(env) {
  return env?.GITHUB_OAUTH_ENABLED === 'true' &&
    /^[1-9][0-9]{0,19}$/.test(String(env?.GITHUB_OWNER_USER_ID ?? '')) &&
    isConfiguredGitHubOAuthClientId(env?.GITHUB_OAUTH_CLIENT_ID) &&
    !!githubSecret(env) &&
    !!githubCallbackUrl(env);
}
