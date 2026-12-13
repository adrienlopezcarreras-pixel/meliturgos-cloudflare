// A pasted secret can carry a trailing line ending. Never change internal bytes.
export function githubSecret(env) {
  const raw = env?.GITHUB_OAUTH_CLIENT_SECRET;
  const secret = typeof raw === 'string' ? raw.trim() : '';
  return /^[!-~]{16,512}$/.test(secret) ? secret : null;
}

// RFC 6750 b64token, bounded for upstream GitHub responses only.
export function githubBearer(value) {
  return typeof value === 'string' && value.length <= 512 &&
    /^[A-Za-z0-9._~+/-]{20,}={0,2}$/.test(value);
}
