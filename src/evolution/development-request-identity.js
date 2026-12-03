// Stable identity shared by admission and read-only recovery. Do not change
// normalization or digest without a migration of existing canonical jobs.
const cleanKey = (value, max) => String(value || '').trim().replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, max);

export async function deriveDevelopmentJobId({ requestedBy, source, requestKey, conversationId, goal } = {}) {
  const requester = String(requestedBy || '').trim();
  const origin = cleanKey(source, 100) || requester;
  const objective = String(goal || '').trim();
  const ownerCompat = requester === 'owner-chat' && origin === 'owner-chat';
  const seed = ownerCompat
    ? `${cleanKey(conversationId, 200)}\n${cleanKey(requestKey, 200)}\n${objective.toLowerCase()}`
    : `${origin}\n${cleanKey(requestKey, 200)}\n${objective.toLowerCase()}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const prefix = ownerCompat ? 'owner-chat' : (cleanKey(origin, 48) || 'mel-autonomy');
  return `${prefix}-${hex.slice(0, 32)}`;
}
