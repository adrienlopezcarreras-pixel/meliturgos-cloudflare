// Pure isolation guards for MAX3 (no node:* imports: bundled into the Worker).
const PROTECTED_BRANCHES = /^(refs\/heads\/)?(main|master|release\/.+|candidate\/.+|production\/.+)$/;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;

export function missionResultRef(missionId) {
  if (!MISSION_ID.test(String(missionId))) throw new Error('MAX3_ISOLATION_MISSION_ID_INVALID');
  return `refs/max3/${missionId}`;
}

export function assertWritableRef(ref, missionId) {
  const expected = missionResultRef(missionId);
  if (PROTECTED_BRANCHES.test(String(ref))) throw new Error('MAX3_ISOLATION_PROTECTED_BRANCH');
  if (ref !== expected) throw new Error('MAX3_ISOLATION_REF_OUT_OF_SCOPE');
  return ref;
}

export function missionWorktreePath(root, missionId) {
  missionResultRef(missionId);
  if (typeof root !== 'string' || !root || /\.\./.test(root)) throw new Error('MAX3_ISOLATION_ROOT_INVALID');
  return `${root.replace(/[\\/]+$/, '')}/${missionId}`;
}

export function assertPathInScope(path, allowedPaths) {
  const p = String(path);
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.split('/').some(s => s === '..' || s === '.' || s === ''))
    throw new Error('MAX3_ISOLATION_PATH_INVALID');
  if (!Array.isArray(allowedPaths) || !allowedPaths.includes(p)) throw new Error('MAX3_ISOLATION_PATH_OUT_OF_SCOPE');
  return p;
}
