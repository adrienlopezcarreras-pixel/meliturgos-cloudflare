export async function isCouncilRejectedPackage() {
  return false;
}
export function packageContentFingerprint(value) {
  return typeof value === 'string' ? value : '';
}
export async function rememberCouncilRejectedPackage() {
  return [];
}
