/**
 * Gate the GitHub owner-login feature on complete runtime configuration.
 * The feature is off unless explicitly enabled. No credentials are logged.
 */
import { isConfiguredGitHubOAuthClientId } from './github-client-id.js';

export function githubLoginReady(env) {
  return env?.GITHUB_OAUTH_ENABLED === 'true' &&
    /^[1-9][0-9]{0,19}$/.test(String(env?.GITHUB_OWNER_USER_ID ?? '')) &&
    isConfiguredGitHubOAuthClientId(env?.GITHUB_OAUTH_CLIENT_ID) &&
    typeof env?.GITHUB_OAUTH_CLIENT_SECRET === 'string' &&
    env.GITHUB_OAUTH_CLIENT_SECRET.length >= 16 &&
    env?.GITHUB_OAUTH_REDIRECT_URI ===
      'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback';
}
