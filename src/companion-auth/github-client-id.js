/** Reject empty, malformed, and deployment-template GitHub OAuth client IDs. */
export function isConfiguredGitHubOAuthClientId(value) {
  return typeof value === 'string' &&
    !value.startsWith('REPLACE_WITH_') &&
    /^[A-Za-z0-9._-]{8,128}$/.test(value);
}
