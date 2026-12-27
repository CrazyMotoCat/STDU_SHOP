/** Exact R1-002 administrative read boundary. The append-only storage registry
 * is composed with other domains, but those registrations do not grant access
 * through the generic staff audit endpoint. Dedicated domain readers enforce
 * their own permissions and scope. Keep this positive list equal to the frozen
 * R1-002 AuditEvent action/entity enums (checked in the regression test).
 */
export const ADMIN_AUDIT_ACTIONS = [
  'auth.login',
  'auth.logout',
  'staff.sessions.revoked',
  'auth.session.rotated',
  'auth.session.expired',
  'staff.bootstrap',
  'staff.access.recovered',
  'staff.password.changed',
  'staff.password.rehashed',
  'staff.user.created',
  'staff.user.state.changed',
  'staff.role.created',
  'staff.role.changed',
  'staff.role.assigned',
  'staff.role.removed',
  'staff.role.permissions.changed',
  'seller.created',
  'seller.changed',
  'file.metadata.changed',
  'file.version.created',
  'file.link.changed',
] as const;

export const ADMIN_AUDIT_ENTITY_TYPES = [
  'StaffUser',
  'Role',
  'StaffSession',
  'SellerLegalEntity',
  'FileObject',
  'FileVersion',
  'FileLink',
] as const;
