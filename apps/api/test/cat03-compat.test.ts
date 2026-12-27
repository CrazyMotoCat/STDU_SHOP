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

const clock = new Date('2026-12-27T00:00:00.123Z');
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, action: string) => ({
  id: id(n),
  occurredAt: clock,
  actorKind: 'STAFF',
  actorUserId: id(90),
  operatorLabel: null,
  action,
  entityType: 'Role',
  entityId: id(91),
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

  it('excludes exactly new actions before old cursor/take+1, retaining prior legacy rows', async () => {
    // All rows same millisecond: the legacy cursor behavior itself is unchanged.
    // These are synthetic data only. This unit test checks query construction
    // and unchanged keyset response; PostgreSQL/mixed-reader proof is separate.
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
    ];
    const findMany = vi.fn(
      async (query: {
        where: {
          action: { notIn: string[] };
          OR?: [
            { occurredAt: { lt: Date } },
            { occurredAt: Date; id: { lt: string } },
          ];
        };
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }];
        take: number;
      }) =>
        all
          .filter((event) => {
            if (query.where.action.notIn.includes(event.action)) return false;
            const after = query.where.OR?.[1];
            return (
              !after ||
              event.occurredAt < after.occurredAt ||
              (event.occurredAt.getTime() === after.occurredAt.getTime() &&
                event.id < after.id.lt)
            );
          })
          .slice(0, query.take),
    );
    const service = new StaffService(
      { auditEvent: { findMany } } as unknown as PrismaDatabase,
      {} as AuditService,
      {} as IdentityCrypto,
    );
    const request = { requestId: id(93) } as StaffRequest;
    const one = await service.listAudit(request, 2);
    expect(findMany).toHaveBeenNthCalledWith(1, {
      where: {
        action: {
          notIn: [...CONTENT_AUDIT_ACTIONS, ...CATALOG_DOCUMENT_AUDIT_ACTIONS],
        },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
    expect(one.data.map(({ action }) => action)).toEqual([
      'staff.sessions.revoked',
      'catalog.reference.changed',
    ]);
    expect(one.meta.nextCursor).toBeTruthy();
    const two = await service.listAudit(request, 2, one.meta.nextCursor!);
    expect(findMany).toHaveBeenNthCalledWith(2, {
      where: {
        action: {
          notIn: [...CONTENT_AUDIT_ACTIONS, ...CATALOG_DOCUMENT_AUDIT_ACTIONS],
        },
        OR: [
          { occurredAt: { lt: clock } },
          { occurredAt: clock, id: { lt: id(95) } },
        ],
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
    expect(two.data.map(({ action }) => action)).toEqual([
      'supplier.created',
      'staff.role.assigned',
    ]);
    const three = await service.listAudit(request, 2, two.meta.nextCursor!);
    // Exact five-plus-six-code exclusion, not startsWith('catalog.products.documents.v2.') or old-row drift.
    expect(three.data.map(({ action }) => action)).toEqual([
      'catalog.document.future.action',
    ]);
    expect(three.meta.nextCursor).toBeNull();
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
