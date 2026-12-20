// Workers accepts manual and follow only. Observe the first response and
// reject redirects before callers can accept a body, a receipt or a credential.
export async function fetchWithoutRedirect(fetchImpl, url, init) {
  const response = await fetchImpl(url, {...init, redirect: 'manual'});
  if (response?.redirected || response?.type === 'opaqueredirect' ||
      (response?.status >= 300 && response.status < 400)) {
    try { await response.body?.cancel(); } catch {}
    throw new TypeError('REDIRECT_REJECTED');
  }
  return response;
}
