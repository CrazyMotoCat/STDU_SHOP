import { Prisma } from '../generated/prisma/client.js';
import { StaffError } from '../identity/errors.js';
import type { StaffPrincipal } from '../identity/request.js';
import {
  type Kind,
  type Payload,
  productSlugs,
  state,
  storedPayload,
  validSlug,
} from './domain.js';
import { fitsNamed, storedInvalid } from './shapes.js';
export type Tx = Prisma.TransactionClient;
// Writers first follow the same staff-user/session lock order as identity and catalog.
// Read-only snapshots perform the same checks without turning a GET into a write transaction.
export async function lockActor(tx: Tx, a: StaffPrincipal) {
  await tx.$queryRaw`SELECT id FROM staff_user WHERE id=${a.id}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM staff_session WHERE id=${a.sessionId}::uuid FOR UPDATE`;
}
export async function authorize(
  tx: Tx,
  a: StaffPrincipal,
  required: readonly string[],
) {
  const [row] = await tx.$queryRaw<
    { live: boolean; forced: boolean; permissions: string[] }[]
  >`
 WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS now)
 SELECT (s.revoked_at IS NULL AND u.state='ACTIVE' AND u.auth_version=s.auth_version AND u.auth_version=${a.authVersion}
   AND s.absolute_expires_at>instant.now AND s.last_seen_at+make_interval(secs=>s.idle_timeout_seconds)>instant.now) AS live,
   u.password_change_required AS forced, ARRAY(SELECT DISTINCT p.code::text FROM user_role ur
      JOIN role r ON r.id=ur.role_id AND r.state='ACTIVE' JOIN role_permission rp ON rp.role_id=r.id
      JOIN permission p ON p.id=rp.permission_id WHERE ur.staff_user_id=u.id ORDER BY 1) AS permissions
 FROM staff_session s JOIN staff_user u ON u.id=s.staff_user_id CROSS JOIN instant
 WHERE s.id=${a.sessionId}::uuid AND u.id=${a.id}::uuid`;
  if (!row?.live) throw new StaffError('AUTH_REQUIRED');
  if (row.forced) throw new StaffError('PASSWORD_CHANGE_REQUIRED');
  if (!required.every((code) => row.permissions.includes(code)))
    throw new StaffError('FORBIDDEN');
}
export type Page = {
  id: string;
  kind: Kind;
  slug: string;
  version: number;
  latestRevisionId: string;
  currentDraftRevisionId: string | null;
  publishedRevisionId: string | null;
  publishedSortOrder: number | null;
  createdAt: string;
  updatedAt: string;
  everPublished: boolean;
};
export const pageCols = Prisma.sql`p.id::text AS id,p.kind,p.slug,p.version,p.latest_revision_id::text AS "latestRevisionId",
 p.current_draft_revision_id::text AS "currentDraftRevisionId",p.published_revision_id::text AS "publishedRevisionId",
 p.published_sort_order AS "publishedSortOrder",
 to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
 to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
 EXISTS(SELECT 1 FROM content_publication_decision d WHERE d.page_id=p.id AND d.action='PUBLISH') AS "everPublished"`;
export function checkPage(p: Page) {
  if (
    !fitsNamed('ContentKind', p.kind) ||
    !validSlug(p.slug, p.kind) ||
    !fitsNamed('Version', p.version) ||
    !p.latestRevisionId ||
    (p.currentDraftRevisionId !== null &&
      p.currentDraftRevisionId !== p.latestRevisionId) ||
    (p.publishedRevisionId !== null &&
      (!p.everPublished ||
        p.currentDraftRevisionId === p.publishedRevisionId)) ||
    (p.publishedRevisionId === null) !== (p.publishedSortOrder === null)
  )
    storedInvalid();
  return p;
}
export async function page(tx: Tx, id: string, lock = false) {
  // READ COMMITTED row locking can return an updated tuple after a wait while
  // correlated subqueries still use the old statement snapshot. Acquire only the
  // root identity first, then read the pointers and decision history together.
  if (lock) {
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM content_page WHERE id=${id}::uuid FOR UPDATE`;
    if (!locked.length) throw new StaffError('NOT_FOUND');
  }
  const rows = await tx.$queryRaw<Page[]>(
    Prisma.sql`SELECT ${pageCols} FROM content_page p WHERE p.id=${id}::uuid`,
  );
  if (!rows[0]) throw new StaffError('NOT_FOUND');
  return checkPage(rows[0]);
}
export type Revision = {
  id: string;
  revisionNo: number;
  schemaVersion: number;
  payload: Payload;
  sortOrder: number;
  sourceReference: string | null;
  createdAt: string;
};
export async function revision(tx: Tx, p: Page, id: string): Promise<Revision> {
  const [r] = await tx.$queryRaw<
    Revision[]
  >`SELECT id::text,revision_no AS "revisionNo",schema_version AS "schemaVersion",payload,
 sort_order AS "sortOrder",source_reference AS "sourceReference",
 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
 FROM content_revision WHERE id=${id}::uuid AND page_id=${p.id}::uuid`;
  if (
    !r ||
    !fitsNamed('Version', r.revisionNo) ||
    (r.sourceReference !== null &&
      !fitsNamed('PrivateReference', r.sourceReference))
  )
    return storedInvalid();
  r.payload = storedPayload(r.payload, p.kind, r.sortOrder, r.schemaVersion);
  if (id === p.publishedRevisionId && r.sortOrder !== p.publishedSortOrder)
    return storedInvalid();
  return r;
}
export const receipt = (p: Page, no: number) => ({
  id: p.id,
  version: p.version,
  currentDraftRevisionId: p.currentDraftRevisionId,
  publishedRevisionId: p.publishedRevisionId,
  latestRevisionId: p.latestRevisionId,
  latestRevisionNo: no,
  state: state(
    p.currentDraftRevisionId,
    p.publishedRevisionId,
    p.everPublished,
  ),
});
export const pageDetailBase = (p: Page, no: number) => ({
  ...receipt(p, no),
  kind: p.kind,
  slug: p.slug,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});
export const staffRevision = (r: Revision) => ({
  id: r.id,
  revisionNo: r.revisionNo,
  schemaVersion: r.schemaVersion,
  sourceReference: r.sourceReference,
  createdAt: r.createdAt,
  payload: r.payload,
});
// Same visibility joins and restrictions as CatalogProductService.findPublicCard, no import of private catalog DTOs.
export async function visibleProducts(
  tx: Tx,
  p: Payload,
  lock = false,
): Promise<Set<string>> {
  const slugs = productSlugs(p);
  if (!slugs.length) return new Set();
  const members = Prisma.join(slugs);
  let locked = Prisma.empty;
  if (lock) {
    const roots = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id::text AS id FROM catalog_product WHERE slug IN (${members}) ORDER BY catalog_product.id FOR UPDATE`,
    );
    if (!roots.length) return new Set();
    // A root created after the lock snapshot is not in this decision, even if it is now visible.
    locked = Prisma.sql`AND p.id IN (${Prisma.join(roots.map((r) => Prisma.sql`${r.id}::uuid`))})`;
  }
  const rows = await tx.$queryRaw<
    { slug: string }[]
  >(Prisma.sql`SELECT p.slug FROM catalog_product p
 JOIN catalog_product_revision r ON r.id=p.published_revision_id AND r.product_id=p.id
 JOIN category c ON c.id=r.category_id AND c.state='ACTIVE'
 LEFT JOIN brand b ON b.id=r.brand_id AND b.state='ACTIVE'
 WHERE p.slug IN (${members}) ${locked} AND p.publication_state<>'ARCHIVED' AND p.published_revision_id IS NOT NULL
 AND r.state='PUBLISHED' AND (r.brand_id IS NULL OR b.id IS NOT NULL)`);
  return new Set(rows.map((x) => x.slug));
}
export type PublicRow = {
  kind: Kind;
  slug: string;
  publishedSortOrder: number;
  order: number;
  schemaVersion: number;
  payload: unknown;
  hasSource: boolean;
  decided: boolean;
};
export const publicSelect = Prisma.sql`SELECT p.kind,p.slug,p.published_sort_order AS "publishedSortOrder",r.sort_order AS "order",
 r.schema_version AS "schemaVersion",r.payload,r.source_reference IS NOT NULL AS "hasSource",
 EXISTS(SELECT 1 FROM content_publication_decision d WHERE d.page_id=p.id AND d.revision_id=p.published_revision_id AND d.action='PUBLISH') AS decided
 FROM content_page p LEFT JOIN content_revision r ON r.id=p.published_revision_id AND r.page_id=p.id
 WHERE p.published_revision_id IS NOT NULL`;
export function publicPayload(row: PublicRow) {
  if (
    !row.decided ||
    !row.hasSource ||
    !validSlug(row.slug, row.kind) ||
    row.order !== row.publishedSortOrder
  )
    storedInvalid();
  return storedPayload(row.payload, row.kind, row.order, row.schemaVersion);
}
