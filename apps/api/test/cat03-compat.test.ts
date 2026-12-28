import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../src/audit/audit.service.js';
import { CATALOG_DOCUMENT_AUDIT_ACTIONS } from '../src/audit/catalog-document-compat.js';
import { CONTENT_AUDIT_ACTIONS } from '../src/audit/content-compat.js';
import type { PrismaDatabase } from '../src/database/database.module.js';
import type { IdentityCrypto } from '../src/identity/crypto.js';
import type { StaffRequest } from '../src/identity/request.js';
import {
  CATALOG_DOCUMENT_PERMISSION_CODES,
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

describe('CAT-03 reader/enum-only compatibility floor', () => {
  it('extends the runtime permission enum but not protected admin sets', () => {
    expect(CATALOG_DOCUMENT_PERMISSION_CODES).toEqual([
      'catalog.products.documents.v2.read',
      'catalog.products.documents.v2.write',
      'catalog.products.documents.v2.approve',
      'catalog.products.documents.v2.revoke',
    ]);
    expect(
      REGISTERED_PERMISSION_CODES.filter((code) =>
        code.startsWith('catalog.products.documents.v2.'),
      ),
    ).toEqual(CATALOG_DOCUMENT_PERMISSION_CODES);
    expect(FULL_ADMIN_PERMISSIONS).toHaveLength(12);
    expect(CONTROL_ADMIN_PERMISSIONS).toHaveLength(8);
    expect(
      [...FULL_ADMIN_PERMISSIONS, ...CONTROL_ADMIN_PERMISSIONS].some((code) =>
        code.startsWith('catalog.products.documents.v2.'),
      ),
    ).toBe(false);
  });

  it('retains the domain exclusion floor within the closed R1-002 projection before native cursor/limit+1', async () => {
    // All old domain/future rows remain as negative witnesses. A02 deliberately
    // narrows the old compatibility denylist to the frozen administrative
    // action/entity projection; A10 keeps these exact-millisecond cursors.
    const all = [
      ...CONTENT_AUDIT_ACTIONS.map((action, index) => row(104 - index, action)),
      row(99, CATALOG_DOCUMENT_AUDIT_ACTIONS[0]),
      row(98, CATALOG_DOCUMENT_AUDIT_ACTIONS[1]),
      row(97, 'staff.sessions.revoked'),
      row(96, CATALOG_DOCUMENT_AUDIT_ACTIONS[2]),
      row(95, 'catalog.reference.changed'),
      row(94, CATALOG_DOCUMENT_AUDIT_ACTIONS[3]),
      row(93, 'supplier.created'),
      row(92, CATALOG_DOCUMENT_AUDIT_ACTIONS[4]),
      row(91, 'staff.role.assigned'),
      row(90, CATALOG_DOCUMENT_AUDIT_ACTIONS[5]),
      row(89, 'catalog.document.future.action'),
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

  it('generic metadata filters purpose before related rows, even for its owner', async () => {
    const findUnique = vi.fn(async () => null);
    const service = new StaffService(
      { fileObject: { findUnique } } as unknown as PrismaDatabase,
      {} as AuditService,
      {} as IdentityCrypto,
    );
    const request = {
      requestId: id(93),
      staff: { id: id(90) },
    } as unknown as StaffRequest;
    await expect(service.getFileMetadata(request, id(91))).rejects.toThrow();
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: id(91), purpose: 'LEGACY' },
      include: {
        versions: { orderBy: { number: 'asc' } },
        links: { select: { visibility: true } },
      },
    });
  });
});
