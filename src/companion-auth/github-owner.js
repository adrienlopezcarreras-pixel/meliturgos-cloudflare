import { githubBearer } from './github-credentials.js';
import { readGitHubJson } from './github-json.js';
/**
 * Validate the authenticated GitHub account during the upstream OAuth callback.
 * The numeric GitHub user ID is immutable across username changes.
 * This module does NOT initiate OAuth or authorize an MCP grant.
 */
export async function verifyGitHubOwner(accessToken, env, fetcher = fetch) {
  const expected = String(env?.GITHUB_OWNER_USER_ID ?? '');
  if (!/^[1-9][0-9]{0,19}$/.test(expected) ||
      !githubBearer(accessToken)) return null;
  try {
    const response = await fetcher('https://api.github.com/user', {
      method: 'GET',
      // workerd rejects 'error'. Manual mode never follows a redirect.
      redirect: 'manual',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'mel-companion-auth'
      },
      signal: AbortSignal.timeout(5000)
    });
    if (response.status !== 200 || response.redirected) return null;
    const user = await readGitHubJson(response);
    if (!user) return null;
    if (!Number.isSafeInteger(user?.id) || String(user.id) !== expected) return null;
    return { userId: 'github%3A' + expected };
  } catch {
    return null;
  }
}
