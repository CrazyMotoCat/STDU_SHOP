import { expect, vi } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_ENTITY_TYPES,
} from '../src/audit/admin-audit-projection.js';

type AuditRow = {
  id: string;
  occurredAt: string;
  action: string;
  entityType: string | null;
};

// Unit-only SQL construction witness. The exact action/entity constants are
// separately pinned to the R1-002 frozen enums by a02-admin-audit-projection.
// Real PostgreSQL pagination/anchor correctness is tested by A02/A10.
export function administrativeAuditQuery<T extends AuditRow>(all: T[]) {
  const values = [...ADMIN_AUDIT_ACTIONS, ...ADMIN_AUDIT_ENTITY_TYPES];
  const marks = (size: number) => Array(size).fill('?').join(',');
  const projection = `a.action IN (${marks(ADMIN_AUDIT_ACTIONS.length)}) AND (a.entity_type IS NULL OR a.entity_type IN (${marks(ADMIN_AUDIT_ENTITY_TYPES.length)}))`;
  const order = 'ORDER BY a.occurred_at DESC, a.id DESC LIMIT ?';
  return vi.fn(async (query: Prisma.Sql) => {
    const sql = query.sql.replace(/\s+/g, ' ').trim();
    const where = sql.slice(sql.indexOf('WHERE ') + 6);
    expect(where.startsWith(`${projection} `)).toBe(true);
    expect(query.values.slice(0, values.length)).toEqual(values);
    const actionCodes = query.values.slice(0, ADMIN_AUDIT_ACTIONS.length);
    const entityCodes = query.values.slice(
      ADMIN_AUDIT_ACTIONS.length,
      values.length,
    );
    const allowed = all.filter(
      (event) =>
        actionCodes.includes(event.action) &&
        (event.entityType === null || entityCodes.includes(event.entityType)),
    );
    const rest = where.slice(projection.length + 1);
    const args = query.values.slice(values.length);
    if (rest.startsWith('AND a.id = ')) {
      expect(rest).toBe(
        "AND a.id = ?::uuid AND (a.occurred_at >= ?::timestamptz AND a.occurred_at < (?::timestamptz + interval '1 millisecond'))",
      );
      const [id, timestamp, sameTimestamp] = args;
      expect(args).toHaveLength(3);
      expect(timestamp).toBe(sameTimestamp);
      return allowed
        .filter(
          (event) =>
            event.id === id &&
            `${event.occurredAt.slice(0, 23)}Z` === timestamp,
        )
        .map(({ occurredAt }) => ({ occurredAt }));
    }
    if (rest === order) {
      expect(args).toEqual([3]);
      return allowed.slice(0, Number(args[0]));
    }
    expect(rest).toBe(
      `AND (a.occurred_at, a.id) < (?::timestamptz, ?::uuid) ${order}`,
    );
    const [timestamp, id, limit] = args;
    expect(args).toHaveLength(3);
    expect(typeof timestamp).toBe('string');
    expect(typeof id).toBe('string');
    expect(limit).toBe(3);
    return allowed
      .filter(
        (event) =>
          event.occurredAt < String(timestamp) ||
          (event.occurredAt === timestamp && event.id < String(id)),
      )
      .slice(0, Number(limit));
  });
}
