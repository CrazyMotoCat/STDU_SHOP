import { Prisma } from '../generated/prisma/client.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal, StaffRequest } from '../identity/request.js';
import { strictJson } from './strict-json.js';
import { invalid, uuid, exact } from './validation.js';
export type Tx = Prisma.TransactionClient;
export const READ = 'catalog.products.read',
  DOC_READ = 'catalog.products.documents.v2.read',
  DOC_WRITE = 'catalog.products.documents.v2.write',
  DOC_APPROVE = 'catalog.products.documents.v2.approve',
  DOC_REVOKE = 'catalog.products.documents.v2.revoke';
export const STAFF = [READ, DOC_READ] as const;
export const staff = (r: StaffRequest) => {
  if (!r.staff) throw new StaffError('AUTH_REQUIRED');
  return r.staff;
};
export async function lockActor(tx: Tx, a: StaffPrincipal) {
  await tx.$queryRaw`SELECT id FROM staff_user WHERE id=${a.id}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM staff_session WHERE id=${a.sessionId}::uuid FOR UPDATE`;
}
export async function authorize(
  tx: Tx,
  a: StaffPrincipal,
  required: readonly string[],
) {
  const [r] = await tx.$queryRaw<
    { live: boolean; forced: boolean; permissions: string[] }[]
  >`WITH instant AS MATERIALIZED(SELECT clock_timestamp() now)
 SELECT (s.revoked_at IS NULL AND u.state='ACTIVE' AND u.auth_version=s.auth_version AND u.auth_version=${a.authVersion}
 AND s.absolute_expires_at>instant.now AND s.last_seen_at+make_interval(secs=>s.idle_timeout_seconds)>instant.now) AS live,
 u.password_change_required AS forced,ARRAY(SELECT DISTINCT p.code::text FROM user_role ur JOIN role ro ON ro.id=ur.role_id AND ro.state='ACTIVE'
 JOIN role_permission rp ON rp.role_id=ro.id JOIN permission p ON p.id=rp.permission_id WHERE ur.staff_user_id=u.id) permissions
 FROM staff_session s JOIN staff_user u ON u.id=s.staff_user_id CROSS JOIN instant WHERE s.id=${a.sessionId}::uuid AND u.id=${a.id}::uuid`;
  if (!r?.live) throw new StaffError('AUTH_REQUIRED');
  if (r.forced) throw new StaffError('PASSWORD_CHANGE_REQUIRED');
  if (!required.every((c) => r.permissions.includes(c)))
    throw new StaffError('FORBIDDEN');
}
export async function root(tx: Tx, id: string, lock = false) {
  if (lock)
    await tx.$queryRaw`SELECT id FROM catalog_product WHERE id=${id}::uuid FOR UPDATE`;
  const [p] = await tx.$queryRaw<
    {
      id: string;
      slug: string;
      publishedRevisionId: string | null;
      publicationState: string;
    }[]
  >`SELECT id::text,slug,published_revision_id::text AS "publishedRevisionId",publication_state AS "publicationState" FROM catalog_product WHERE id=${id}::uuid`;
  if (!p) throw new StaffError('NOT_FOUND');
  return p;
}
export type Cur = {
  v: 1;
  s: 'assets' | 'audit';
  p: string;
  t: string;
  i: string;
};
export function encode(c: Cur) {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}
export function decode(s: string | undefined, mode: Cur['s'], product: string) {
  if (s === undefined) return null;
  if (!s.length || s.length > 256 || !/^[A-Za-z0-9_-]+$/.test(s)) invalid();
  let v: unknown;
  try {
    v = strictJson(Buffer.from(s, 'base64url'));
  } catch {
    invalid();
  }
  const x = exact(v, ['v', 's', 'p', 't', 'i']);
  if (
    x.v !== 1 ||
    x.s !== mode ||
    x.p !== product ||
    typeof x.t !== 'string' ||
    !/^(?:0|-?[1-9][0-9]{0,17})$/.test(x.t) ||
    BigInt(x.t) < -210866803200000000n
  )
    invalid();
  const decoded: Cur = {
    v: 1,
    s: mode,
    p: product,
    t: x.t as string,
    i: uuid(x.i),
  };
  if (encode(decoded) !== s) invalid();
  return decoded;
}
export function timeCursor(c: Cur) {
  const t = BigInt(c.t);
  return Prisma.sql`((TIMESTAMP '1970-01-01'+${Number(t / 86400000000n)}::integer*interval '1 day'+${Number(t % 86400000000n)}::bigint*interval '1 microsecond') AT TIME ZONE 'UTC')`;
}
export function limited<T>(rows: T[], limit: number, pos: (v: T) => Cur) {
  const items = rows.slice(0, limit);
  return {
    items,
    nextCursor: rows.length > limit ? encode(pos(items.at(-1)!)) : null,
  };
}
export const utc = (col: Prisma.Sql) =>
  Prisma.sql`to_char(${col} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const micros = (col: Prisma.Sql) =>
  Prisma.sql`((extract(epoch FROM ${col})*1000000)::bigint)::text`;
export const eligibleJoins = Prisma.sql`JOIN file_object fo ON fo.id=a.file_object_id AND fo.purpose='CATALOG_DOCUMENT' AND fo.visibility='PRIVATE'
 JOIN file_version f ON f.id=a.file_version_id AND f.file_object_id=a.file_object_id
 LEFT JOIN catalog_document_eligibility e ON e.id=a.current_eligibility_id AND e.asset_id=a.id AND e.file_version_id=a.file_version_id
 LEFT JOIN catalog_document_scan_job j ON j.asset_id=a.id
 LEFT JOIN catalog_document_policy_readiness pcy ON pcy.profile_version='PDF-PASSIVE-1'`;
export const candidatePositive = Prisma.sql`j.status<>'STOPPED' AND (j.status<>'LEASED' OR j.lease_expires_at>instant.now) AND e.verdict='ELIGIBLE' AND e.profile_version='PDF-PASSIVE-1' AND e.valid_until>instant.now`;
export const matchingDescriptor = Prisma.sql`e.sha256=f.sha256 AND e.size_bytes=f.size_bytes AND j.source_sha256=f.sha256 AND j.source_size_bytes=f.size_bytes AND j.file_version_id=f.id AND f.safety_state='UNCHECKED' AND fo.state='ACTIVE'`;
export const positive = Prisma.sql`(${candidatePositive}) AND (${matchingDescriptor})`;
export const ready = Prisma.sql`pcy.active AND pcy.engine_version='1.4.7' AND pcy.ready_until>instant.now AND pcy.signature_db_date<=instant.now`;
export const status = Prisma.sql`CASE WHEN a.revoked_at IS NOT NULL THEN 'REVOKED' WHEN e.verdict='REJECTED' THEN 'REJECTED' WHEN e.verdict='ERROR' OR j.status='STOPPED' OR (j.status='LEASED' AND j.lease_expires_at<=instant.now) THEN 'UNAVAILABLE' WHEN (${positive}) AND (${ready}) THEN 'ELIGIBLE' WHEN e.id IS NOT NULL THEN 'UNAVAILABLE' ELSE 'QUARANTINED' END`;
export const now = Prisma.sql`CROSS JOIN LATERAL (SELECT clock_timestamp() AS now OFFSET 0) instant`;
