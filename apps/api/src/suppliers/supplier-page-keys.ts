import { Prisma as P } from '../generated/prisma/client.js';
import type { Prisma } from '../generated/prisma/client.js';
import { StaffError } from '../identity/errors.js';
import { utcText } from './offer-read-projection.js';

export function invalidPageKey(): never {
  throw new StaffError('VALIDATION_ERROR', [
    { field: 'cursor', code: 'INVALID_CURSOR' },
  ]);
}

export function cursorInstant(value: unknown): string {
  if (typeof value !== 'string') return invalidPageKey();
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})(?:\d{3})?Z$/.exec(value);
  if (!match || value.startsWith('0000-')) return invalidPageKey();
  // Date is only a calendar validator; it is never a database sort key.
  const millis = match[1] + 'Z';
  const date = new Date(millis);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== millis)
    return invalidPageKey();
  return value;
}

// Look up the exact native instant under the caller's authorized projection.
// Older v1 tokens contain only the millisecond interval; never page from its
// rounded lower bound. Six-digit journal tokens must match the immutable row.
export async function anchoredInstant(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  source: Prisma.Sql,
  idColumn: Prisma.Sql,
  timeColumn: Prisma.Sql,
  id: string,
  value: string,
) {
  const match =
    value.length === 24
      ? P.sql`${timeColumn} >= ${value}::timestamptz AND ${timeColumn} < ${value}::timestamptz + interval '1 millisecond'`
      : P.sql`${timeColumn} = ${value}::timestamptz`;
  const rows = await tx.$queryRaw<{ stamp: string }[]>(P.sql`
    SELECT ${utcText(timeColumn)} AS stamp ${source}
    AND ${idColumn} = ${id}::uuid AND (${match})
  `);
  if (rows.length !== 1) return invalidPageKey();
  return rows[0]!.stamp;
}

// Mirrors the FROZEN R1-007 registry; positive allowlists do not grow when
// unrelated domains add new audit actions. The query also scopes resource IDs.
export const supplierAuditActions = {
  Supplier: [
    'supplier.created',
    'supplier.changed',
    'supplier.archived',
    'supplier.audit.read',
  ],
  SupplierOffer: [
    'supplier_offer.created',
    'supplier_offer.revised',
    'supplier_offer.archived',
    'supplier_match.unlinked',
    'supplier.audit.read',
  ],
  ProductMatchProposal: [
    'supplier_match.proposed',
    'supplier_match.approved',
    'supplier_match.rejected',
  ],
} as const;

export const supplierAuditProjection = P.join(
  Object.entries(supplierAuditActions).map(
    ([entity, actions]) =>
      P.sql`(entity_type = ${entity} AND action IN (${P.join([...actions])}))`,
  ),
  ' OR ',
);
