import { describe, expect, it, vi } from 'vitest';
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

  it('excludes exactly new actions before old cursor/take+1, retaining prior legacy rows', async () => {
    // All rows same millisecond: the legacy cursor behavior itself is unchanged.
    // These are synthetic data only. This unit test checks query construction
    // and unchanged keyset response; PostgreSQL/mixed-reader proof is separate.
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
    // Exact five-code exclusion, not startsWith('content.') or old-row drift.
    expect(three.data.map(({ action }) => action)).toEqual([
      'content.future.action',
    ]);
    expect(three.meta.nextCursor).toBeNull();
    expect(one.data[0]?.changes).toEqual({ count: 1 });
  });
});
