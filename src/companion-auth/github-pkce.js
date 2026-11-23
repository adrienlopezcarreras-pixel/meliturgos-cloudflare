/**
 * Generate a per-attempt PKCE verifier/challenge pair for GitHub OAuth.
 * The verifier is kept only in Cloudflare's encrypted, browser-bound upstream
 * state (beginUpstream data); only the S256 challenge is sent to GitHub.
 */
const base64url = bytes => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

export async function createGitHubPkcePair(cryptoApi = globalThis.crypto) {
  if (!cryptoApi?.getRandomValues || !cryptoApi?.subtle?.digest) {
    throw new Error('Web Crypto with SHA-256 is required for GitHub OAuth PKCE');
  }
  const random = new Uint8Array(32);
  cryptoApi.getRandomValues(random);
  const verifier = base64url(random);
  const digest = await cryptoApi.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}
