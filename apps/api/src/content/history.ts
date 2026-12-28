import { Prisma } from '../generated/prisma/client.js';
import { decodeCursor, slicePage } from './cursors.js';
import type { Tx } from './store.js';
type Summary = {
  id: string;
  revisionNo: number;
  schemaVersion: number;
  sourceReference: string | null;
  createdAt: string;
};
export async function revisionHistory(
  tx: Tx,
  id: string,
  size: number,
  token?: string,
) {
  const cur = decodeCursor(token, { s: 'rev', p: id });
  const rows = await tx.$queryRaw<
    Summary[]
  >(Prisma.sql`SELECT id::text,revision_no AS "revisionNo",schema_version AS "schemaVersion",
 source_reference AS "sourceReference",to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
 FROM content_revision WHERE page_id=${id}::uuid ${cur ? Prisma.sql`AND revision_no<${cur.n}` : Prisma.empty}
 ORDER BY revision_no DESC LIMIT ${size + 1}`);
  const { items, nextCursor } = slicePage(rows, size, (r) => ({
    v: 1,
    s: 'rev',
    p: id,
    n: r.revisionNo,
  }));
  return { kind: 'REVISIONS', items, pageSize: size, nextCursor };
}
type EventRow = {
  id: string;
  occurredAt: string;
  t: string;
  actorId: string;
  action: string;
  outcome: string;
  reasonCode: string;
  changes: unknown;
  attestation: unknown;
  requestId: string;
};
export async function auditHistory(
  tx: Tx,
  id: string,
  size: number,
  token?: string,
) {
  const cur = decodeCursor(token, { s: 'audit', p: id });
  let after = Prisma.empty;
  if (cur) {
    const t = BigInt(cur.t);
    const days = Number(t / 86400000000n),
      rem = Number(t % 86400000000n);
    // Exact integers below 2^53; arithmetic on timestamp WITHOUT time zone, then label UTC.
    // No float epoch seconds, session timezone, DST, or millisecond JS Date in the index predicate.
    after = Prisma.sql`AND (a.occurred_at,a.id)<(((TIMESTAMP '1970-01-01'+${days}::integer*interval '1 day'
       +${rem}::bigint*interval '1 microsecond') AT TIME ZONE 'UTC'),${cur.i}::uuid)`;
  }
  const rows = await tx.$queryRaw<EventRow[]>(Prisma.sql`SELECT a.id::text,
 to_char(a.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",
 ((extract(epoch FROM a.occurred_at)*1000000)::bigint)::text AS t,
 a.actor_user_id::text AS "actorId",a.action,a.outcome,a.reason_code AS "reasonCode",a.changes,a.request_id::text AS "requestId",
 CASE WHEN d.action='PUBLISH' THEN jsonb_build_object('action',d.action,'revisionId',d.revision_id,'version',d.version,
 'ownerApprovalReference',d.owner_approval_reference,'engineeringApprovalReference',d.engineering_approval_reference,
 'confirmedFactsAndRights',d.confirmed_facts_and_rights)
 WHEN d.action='WITHDRAW' THEN jsonb_build_object('action',d.action,'revisionId',d.revision_id,'version',d.version,'reason',d.withdraw_reason)
 ELSE NULL END AS attestation
 FROM audit_event a LEFT JOIN content_publication_decision d ON a.outcome='SUCCESS' AND a.actor_kind='STAFF'
 AND d.action=CASE a.action WHEN 'content.page.published' THEN 'PUBLISH' WHEN 'content.page.withdrawn' THEN 'WITHDRAW' END
 AND d.page_id=a.entity_id AND d.revision_id::text=a.changes->>'revisionId' AND d.version::text=a.changes->>'version'
 AND d.actor_staff_user_id=a.actor_user_id AND d.request_id=a.request_id
 WHERE a.entity_type='ContentPage' AND a.entity_id=${id}::uuid AND a.actor_kind='STAFF'
 AND a.action IN ('content.page.created','content.draft.saved','content.page.published','content.page.withdrawn') ${after}
 ORDER BY a.occurred_at DESC,a.id DESC LIMIT ${size + 1}`);
  const { items, nextCursor } = slicePage(rows, size, (r) => ({
    v: 1,
    s: 'audit',
    p: id,
    t: r.t,
    i: r.id,
  }));
  return {
    kind: 'AUDIT',
    items: items.map((r) => ({
      id: r.id,
      occurredAt: r.occurredAt,
      actorId: r.actorId,
      action: r.action,
      outcome: r.outcome,
      reasonCode: r.reasonCode,
      changes: r.changes,
      attestation: r.attestation,
      requestId: r.requestId,
    })),
    pageSize: size,
    nextCursor,
  };
}
