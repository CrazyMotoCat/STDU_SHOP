import { Prisma as PrismaRuntime } from '../generated/prisma/client.js';
import type { Prisma } from '../generated/prisma/client.js';
import { StaffError } from '../identity/errors.js';
import { configuredFreshnessDays } from './offer-freshness.js';

type Tx = Prisma.TransactionClient;
export type OfferFreshness = 'CURRENT' | 'STALE' | 'UNKNOWN';
export type OfferReadContext = Readonly<{
  asOf: string;
  freshnessDays: number | null;
}>;
export type NativeOfferRevision = Readonly<{
  id: string;
  sourceObservedAt: string | null;
  expiresAt: string | null;
  recordedAt: string;
  freshness: OfferFreshness | null;
}>;

// Native SQL supplies explicit UTC text at PostgreSQL's timestamp precision.
// Keep the old 3-digit wire representation for exact milliseconds; otherwise
// retain the real microseconds, including an exact UTC roundtrip through PATCH.
// No JavaScript Date conversion can shift or truncate these instants.
export function nativeOfferUtcText(value: unknown): string {
  const match =
    typeof value === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/.exec(
          value,
        )
      : null;
  if (!match) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  const [, y, m, d, h, min, sec, fraction] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [
    31,
    leap ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > monthDays[month - 1]! ||
    Number(h) > 23 ||
    Number(min) > 59 ||
    Number(sec) > 59
  )
    throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return `${y}-${m}-${d}T${h}:${min}:${sec}.${fraction!.endsWith('000') ? fraction!.slice(0, 3) : fraction}Z`;
}

// One clock read per authorized request. Explicit UTC text is bound back as
// timestamptz, never a Date value or a process/session-local timestamp.
export async function readOfferContext(tx: Tx): Promise<OfferReadContext> {
  const freshnessDays = configuredFreshnessDays();
  const rows = await tx.$queryRaw<{ asOf: string }[]>`
    SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "asOf"
  `;
  if (rows.length !== 1) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return { asOf: nativeOfferUtcText(rows[0]!.asOf), freshnessDays };
}

// Alias r is shared by the existing offer membership query and the immutable
// revision projection. Age is elapsed time, preserving the existing fixed
// days * 86,400-second window rather than a session-local calendar date.
export function offerFreshnessSql(context: OfferReadContext): Prisma.Sql {
  return PrismaRuntime.sql`CASE
    WHEN r.expires_at IS NOT NULL AND r.expires_at <= ${context.asOf}::timestamptz THEN 'STALE'
    WHEN r.expires_at IS NOT NULL THEN 'CURRENT'
    WHEN ${context.freshnessDays}::integer IS NULL THEN 'UNKNOWN'
    WHEN COALESCE(r.source_observed_at,r.recorded_at) + make_interval(hours => ${context.freshnessDays}::integer * 24) <= ${context.asOf}::timestamptz THEN 'STALE'
    ELSE 'CURRENT' END`;
}

export function utcText(column: Prisma.Sql): Prisma.Sql {
  return PrismaRuntime.sql`CASE
    WHEN ${column} IS NULL THEN NULL
    WHEN NOT isfinite(${column}) THEN 'INVALID'
    WHEN extract(year FROM ${column} AT TIME ZONE 'UTC') NOT BETWEEN 1 AND 9999 THEN 'INVALID'
    ELSE to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
}

// The caller passes only already-authorized immutable revision IDs selected by
// the existing read path. One set query for the page; no extra per-row loads.
export async function projectOfferRevisions(
  tx: Tx,
  revisionIds: readonly string[],
  context: OfferReadContext | null,
): Promise<ReadonlyMap<string, NativeOfferRevision>> {
  if (!revisionIds.length) return new Map();
  const wanted = new Set(revisionIds);
  if (wanted.size !== revisionIds.length)
    throw new StaffError('DEPENDENCY_UNAVAILABLE');
  const rows = await tx.$queryRaw<
    {
      id: string;
      sourceObservedAt: string | null;
      expiresAt: string | null;
      recordedAt: string;
      freshness: string | null;
    }[]
  >(PrismaRuntime.sql`
    SELECT r.id::text AS id,
      ${utcText(PrismaRuntime.sql`r.source_observed_at`)} AS "sourceObservedAt",
      ${utcText(PrismaRuntime.sql`r.expires_at`)} AS "expiresAt",
      ${utcText(PrismaRuntime.sql`r.recorded_at`)} AS "recordedAt",
      ${context ? offerFreshnessSql(context) : PrismaRuntime.sql`NULL::text`} AS freshness
    FROM supplier_offer_revision r
    WHERE r.id IN (${PrismaRuntime.join(revisionIds.map((id) => PrismaRuntime.sql`${id}::uuid`))})
  `);
  const result = new Map<string, NativeOfferRevision>();
  for (const row of rows) {
    if (!wanted.has(row.id) || result.has(row.id))
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    const freshness = row.freshness;
    if (
      context
        ? freshness !== 'CURRENT' &&
          freshness !== 'STALE' &&
          freshness !== 'UNKNOWN'
        : freshness !== null
    )
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    result.set(row.id, {
      id: row.id,
      sourceObservedAt:
        row.sourceObservedAt === null
          ? null
          : nativeOfferUtcText(row.sourceObservedAt),
      expiresAt:
        row.expiresAt === null ? null : nativeOfferUtcText(row.expiresAt),
      recordedAt: nativeOfferUtcText(row.recordedAt),
      freshness: freshness as OfferFreshness | null,
    });
  }
  if (result.size !== wanted.size)
    throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return result;
}

export function requireOfferProjection(
  projections: ReadonlyMap<string, NativeOfferRevision>,
  revisionId: string,
): NativeOfferRevision {
  const projection = projections.get(revisionId);
  if (!projection) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return projection;
}
