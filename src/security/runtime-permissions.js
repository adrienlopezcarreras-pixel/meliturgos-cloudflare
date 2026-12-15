export const PERSONAL_AGENT_OWNER_PERMISSIONS = Object.freeze([
  'google.gmail.read',
  'google.gmail.draft',
  'google.gmail.send',
  'google.calendar.read',
  'google.calendar.write',
  'google.calendar.delete',
  'google.tasks.read',
  'google.tasks.write',
  'google.tasks.delete',
  'google.contacts.read',
  'google.drive.read',
  'google.drive.write',
  'google.drive.delete',
  'microsoft.mail.read',
  'microsoft.mail.send',
  'microsoft.mail.move',
  'microsoft.files.read',
  'microsoft.files.write',
  'microsoft.files.delete',
  'roadmap.write',
  // Read-only database diagnostics for the authenticated personal agent.
  // D1 mutations are never included: owner approval and explicit permission required.
  'd1.read',
]);

function normalize(value) {
  if (Array.isArray(value)) return value.map(item => String(item || '').trim()).filter(Boolean);
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(item => String(item || '').trim()).filter(Boolean);
    } catch {}
  }
  return raw.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
}

export function runtimeCapabilityPermissions(env = {}) {
  const configured = normalize(env.CAPABILITY_PERMISSIONS);
  const personalAgentEnabled = String(env.MEL_OWNER_PERSONAL_AGENT || '').trim().toLowerCase() === 'true';
  return [...new Set([
    ...configured,
    ...(personalAgentEnabled ? PERSONAL_AGENT_OWNER_PERMISSIONS : []),
  ])].sort();
}
