// Administrative business access; account activation and JWT role matching remain required.
export function isAdminRole(role) {
  return role === 'ADMIN' || role === 'SUPERADMIN';
}
