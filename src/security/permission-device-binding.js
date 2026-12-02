import { permissionBrokerDeviceAllowed } from '../core/security.js';

// Explicit, read-only device identity resolution. No implicit ownership migration.
// A binding must be provisioned by a separately authorized owner workflow.
export async function resolveBoundComputerPrincipal(env, request, { includeCredentialHash = false } = {}) {
  const id = request.headers.get('x-mel-computer-id') || '';
  const auth = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) || !match || !env?.DB) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(match[1])));
  const hash = [...digest].map(x => x.toString(16).padStart(2,'0')).join('');
  // Binding is pinned to the credential generation; re-pairing invalidates it.
  // Missing tables, missing binding and halted devices all fail closed.
  try {
    const row = await env.DB.prepare(
      "SELECT b.owner_id FROM permission_device_bindings b JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash WHERE d.id=? AND d.token_hash=? AND d.halted=0 AND b.revoked_at IS NULL"
    ).bind(id,hash).first();
    if (!row || typeof row.owner_id !== 'string' || !row.owner_id) return null;
    const primaryOwner = String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '');
    const actor = row.owner_id === primaryOwner ? String(env.MELITURGOS_USER || '') : String(env.MEL_PERMISSION_SECONDARY_USER || '');
    if (!permissionBrokerDeviceAllowed(env, {owner:row.owner_id,actor}, id)) return null;
    return {owner:row.owner_id,deviceId:id,...(includeCredentialHash ? {credentialHash:hash} : {})};
  } catch {
    return null;
  }
}
