export const OWNER_GITHUB_LOGIN = 'adrienlopezcarreras-pixel';

export function assertOwnerLogin(login) {
  if (typeof login !== 'string' || login !== OWNER_GITHUB_LOGIN) {
    throw new Error('GITHUB_OWNER_IDENTITY_MISMATCH');
  }
  return true;
}
