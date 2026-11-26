export async function rememberConsentOptions(env) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.GITHUB_OAUTH_CLIENT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const derived = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('mel-companion-remember-consent-v1'));
  return {
    secret: Array.from(new Uint8Array(derived), byte => byte.toString(16).padStart(2, '0')).join(''),
    subject: 'github%3A' + env.GITHUB_OWNER_USER_ID
  };
}

export async function hasMatchingGrant(api, request, userId, grantId) {
  const { items } = await api.listUserGrants(userId);
  return items.find(grant =>
    (!grantId || grant.id === grantId) &&
    grant.clientId === request.clientId &&
    grant.redirectUri === request.redirectUri &&
    grant.resource === request.resource &&
    (!grant.expiresAt || grant.expiresAt > Date.now() / 1000) &&
    request.scope.every(scope => grant.scope.includes(scope))
  );
}
