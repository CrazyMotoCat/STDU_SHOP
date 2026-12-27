import { describe, expect, it } from 'vitest';
import type { AuditService } from '../src/audit/audit.service.js';
import { CONTENT_AUDIT_ACTIONS } from '../src/audit/content-compat.js';
import { CATALOG_DOCUMENT_AUDIT_ACTIONS } from '../src/audit/catalog-document-compat.js';
import type { PrismaDatabase } from '../src/database/database.module.js';
import type { IdentityCrypto } from '../src/identity/crypto.js';
import type { StaffRequest } from '../src/identity/request.js';
import {
  CONTENT_PERMISSION_CODES,
  CONTROL_ADMIN_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  REGISTERED_PERMISSION_CODES,
} from '../src/permissions/policy.js';
import { StaffService } from '../src/staff/staff.service.js';
import { administrativeAuditQuery } from './admin-audit-compat-fixture.js';

const clock = '2026-12-27T00:00:00.123000Z';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (
  n: number,
  action: string,
  entityType: string | null = 'Role',
) => ({
  id: id(n),
  occurredAt: clock,
  actorKind: 'STAFF',
  actorUserId: id(90),
  operatorLabel: null,
  action,
  entityType,
  entityId: entityType === null ? null : id(91),
  outcome: 'SUCCESS',
  reasonCode: 'ROLE_ASSIGNED',
  requestId: id(92),
  changes: { count: 1 },
});

describe('R1-018 reader/enum-only compatibility floor', () => {
  it('extends the runtime permission enum but not protected admin sets', () => {
    expect(CONTENT_PERMISSION_CODES).toEqual([
      'content.pages.read',
      'content.pages.write',
      'content.pages.publish',
    ]);
    expect(
      REGISTERED_PERMISSION_CODES.filter((code) => code.startsWith('content.')),
    ).toEqual(CONTENT_PERMISSION_CODES);
    expect(FULL_ADMIN_PERMISSIONS).toHaveLength(12);
    expect(CONTROL_ADMIN_PERMISSIONS).toHaveLength(8);
    expect(
      [...FULL_ADMIN_PERMISSIONS, ...CONTROL_ADMIN_PERMISSIONS].some((code) =>
        code.startsWith('content.'),
      ),
    ).toBe(false);
  });

  it('retains the domain exclusion floor within the closed R1-002 projection before native cursor/limit+1', async () => {
    // All old domain/future rows remain as negative witnesses. A02 deliberately
    // narrows the old compatibility denylist to the frozen administrative
    // action/entity projection; A10 keeps these exact-millisecond cursors.
    const all = [
      ...CATALOG_DOCUMENT_AUDIT_ACTIONS.map((action, index) =>
        row(105 - index, action),
      ),
      row(99, CONTENT_AUDIT_ACTIONS[0]),
      row(98, CONTENT_AUDIT_ACTIONS[1]),
      row(97, 'staff.sessions.revoked'),
      row(96, CONTENT_AUDIT_ACTIONS[2]),
      row(95, 'catalog.reference.changed'),
      row(94, CONTENT_AUDIT_ACTIONS[3]),
      row(93, 'supplier.created'),
      row(92, CONTENT_AUDIT_ACTIONS[4]),
      row(91, 'staff.role.assigned'),
      row(90, 'content.future.action'),
      row(88, 'seller.changed', 'SellerLegalEntity'),
      row(87, 'staff.user.created', 'Supplier'),
      row(86, 'auth.logout', null),
      row(85, 'staff.password.changed', 'StaffUser'),
    ];
    const queryRaw = administrativeAuditQuery(all);
    const service = new StaffService(
      { $queryRaw: queryRaw } as unknown as PrismaDatabase,
      {} as AuditService,
      {} as IdentityCrypto,
    );
    const request = { requestId: id(93) } as StaffRequest;
    const one = await service.listAudit(request, 2);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(one.data.map(({ action }) => action)).toEqual([
      'staff.sessions.revoked',
      'staff.role.assigned',
    ]);
    const wireClock = '2026-12-27T00:00:00.123Z';
    expect(one.meta.nextCursor).toBeTruthy();
    expect(
      JSON.parse(
        Buffer.from(one.meta.nextCursor!, 'base64url').toString('utf8'),
      ),
    ).toEqual({
      occurredAt: wireClock,
      id: id(91),
    });
    const two = await service.listAudit(request, 2, one.meta.nextCursor!);
    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(two.data.map(({ action }) => action)).toEqual([
      'seller.changed',
      'auth.logout',
    ]);
    expect(two.meta.nextCursor).toBeTruthy();
    expect(
      JSON.parse(
        Buffer.from(two.meta.nextCursor!, 'base64url').toString('utf8'),
      ),
    ).toEqual({
      occurredAt: wireClock,
      id: id(86),
    });
    const three = await service.listAudit(request, 2, two.meta.nextCursor!);
    expect(queryRaw).toHaveBeenCalledTimes(5);
    expect(three.data.map(({ action }) => action)).toEqual([
      'staff.password.changed',
    ]);
    expect(three.meta.nextCursor).toBeNull();
    // All existing additive/future actions and the wrong entity type are
    // absent, despite interleaving above/between the five admin rows.
    const seen = [...one.data, ...two.data, ...three.data];
    expect(seen.map(({ id }) => id)).toEqual([97, 91, 88, 86, 85].map(id));
    expect(seen.every(({ occurredAt }) => occurredAt === wireClock)).toBe(true);
    expect(one.data[0]?.changes).toEqual({ count: 1 });
  });
});
