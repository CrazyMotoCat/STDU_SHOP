import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { StaffRequest } from '../identity/request.js';
import { decodeCursor, slicePage } from './cursors.js';
import {
  canonicalPath,
  expectPointer,
  productSlugs,
  project,
  publicSummary,
  reviewIssues,
  validSlug,
  type Kind,
} from './domain.js';
import { AUDIT, READ, parseQuery } from './route-spec.js';
import { invalid, outgoing, storedInvalid, uuid } from './shapes.js';
import {
  authorize,
  checkPage,
  page,
  pageCols,
  pageDetailBase,
  publicPayload,
  publicSelect,
  revision,
  staffRevision,
  visibleProducts,
  type Page,
  type PublicRow,
  type Tx,
} from './store.js';
import { auditHistory, revisionHistory } from './history.js';
export function staffOf(r: StaffRequest) {
  if (!r.staff) throw new StaffError('AUTH_REQUIRED');
  return r.staff;
}
export function pageId(raw: string) {
  if (!uuid(raw)) invalid();
  return raw.toLowerCase();
}
@Injectable()
export class ContentReads {
  constructor(@Inject(DATABASE) private readonly db: PrismaDatabase) {}
  private async snapshot<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return fn(tx);
        },
        { isolationLevel: 'RepeatableRead', timeout: 30000 },
      );
    } catch (e) {
      if (e instanceof StaffError) throw e;
      throw new StaffError('DEPENDENCY_UNAVAILABLE');
    }
  }
  async publicList(r: StaffRequest) {
    const q = parseQuery('listPublicContent', r.originalUrl),
      k = q.kind as Kind,
      size = q.pageSize as number;
    const cur = decodeCursor(q.cursor as string | undefined, { s: 'pub', k });
    return this.snapshot(async (tx) => {
      const rows = await tx.$queryRaw<
        PublicRow[]
      >(Prisma.sql`${publicSelect} AND p.kind=${k}
     ${cur ? Prisma.sql`AND (p.published_sort_order,p.slug COLLATE "C")>(${cur.o}::integer,${cur.g}::text COLLATE "C")` : Prisma.empty}
     ORDER BY p.published_sort_order ASC,p.slug COLLATE "C" ASC LIMIT ${size + 1}`);
      const { items, nextCursor } = slicePage(rows, size, (row) => ({
        v: 1,
        s: 'pub',
        k,
        o: row.publishedSortOrder,
        g: row.slug,
      }));
      const data = items.map((row) => {
        const p = publicPayload(row);
        // A once-published product can later disappear: validate intrinsic required fields, not its later eligibility.
        if (reviewIssues(p, 'present', new Set(productSlugs(p))).length)
          storedInvalid();
        return publicSummary(p, row.slug);
      });
      return outgoing('PublicContentListResponse', {
        data,
        meta: { requestId: r.requestId, pageSize: size, nextCursor },
      });
    });
  }
  async publicDetail(r: StaffRequest, slug: string) {
    parseQuery('getPublicContent', r.originalUrl);
    if (!validSlug(slug)) throw new StaffError('NOT_FOUND');
    return this.snapshot(async (tx) => {
      const [row] = await tx.$queryRaw<PublicRow[]>(
        Prisma.sql`${publicSelect} AND p.slug=${slug} LIMIT 1`,
      );
      if (!row) throw new StaffError('NOT_FOUND');
      const p = publicPayload(row);
      const data = {
        slug: row.slug,
        canonicalPath: canonicalPath(p.kind, row.slug),
        content: project(p, await visibleProducts(tx, p)),
      };
      return outgoing('PublicContentDetailResponse', {
        data,
        meta: { requestId: r.requestId },
      });
    });
  }
  async list(r: StaffRequest) {
    const a = staffOf(r),
      q = parseQuery('listContentPages', r.originalUrl),
      size = q.pageSize as number,
      k = (q.kind ?? null) as Kind | null;
    const cur = decodeCursor(q.cursor as string | undefined, { s: 'staff', k });
    return this.snapshot(async (tx) => {
      await authorize(tx, a, [READ]);
      const rows = await tx.$queryRaw<
        (Page & { latestNo: number; title: unknown })[]
      >(Prisma.sql`
   SELECT ${pageCols},v.revision_no AS "latestNo",v.payload->'title' AS title FROM content_page p
   LEFT JOIN content_revision v ON v.id=p.latest_revision_id AND v.page_id=p.id WHERE true
   ${k ? Prisma.sql`AND p.kind=${k}` : Prisma.empty} ${cur ? Prisma.sql`AND p.slug COLLATE "C">${cur.g}::text COLLATE "C"` : Prisma.empty}
   ORDER BY p.slug COLLATE "C" ASC LIMIT ${size + 1}`);
      const { items, nextCursor } = slicePage(rows, size, (row) => ({
        v: 1,
        s: 'staff',
        k,
        g: row.slug,
      }));
      return outgoing('StaffPageListResponse', {
        data: items.map((row) => ({
          ...pageDetailBase(checkPage(row), row.latestNo),
          title: row.title,
        })),
        meta: { requestId: r.requestId, pageSize: size, nextCursor },
      });
    });
  }
  async detail(r: StaffRequest, raw: string) {
    const a = staffOf(r),
      id = pageId(raw),
      q = parseQuery('getContentPage', r.originalUrl),
      size = q.pageSize as number,
      token = q.cursor as string | undefined;
    const audit = q.history === 'AUDIT';
    decodeCursor(token, audit ? { s: 'audit', p: id } : { s: 'rev', p: id });
    return this.snapshot(async (tx) => {
      await authorize(tx, a, audit ? [READ, AUDIT] : [READ]);
      const p = await page(tx, id),
        latest = await revision(tx, p, p.latestRevisionId);
      const pub =
        p.publishedRevisionId === null
          ? null
          : p.publishedRevisionId === p.latestRevisionId
            ? latest
            : await revision(tx, p, p.publishedRevisionId);
      const history = audit
        ? await auditHistory(tx, id, size, token)
        : await revisionHistory(tx, id, size, token);
      const data = {
        ...pageDetailBase(p, latest.revisionNo),
        latestRevision: staffRevision(latest),
        publishedRevision: pub ? staffRevision(pub) : null,
        history,
      };
      return outgoing('PageDetailResponse', {
        data,
        meta: { requestId: r.requestId },
      });
    });
  }
  async preview(r: StaffRequest, raw: string) {
    const a = staffOf(r),
      id = pageId(raw),
      q = parseQuery('previewContentDraft', r.originalUrl);
    return this.snapshot(async (tx) => {
      await authorize(tx, a, [READ]);
      const p = await page(tx, id);
      expectPointer(p.currentDraftRevisionId, q.revisionId as string);
      const draft = await revision(tx, p, p.currentDraftRevisionId!),
        pub = p.publishedRevisionId
          ? await revision(tx, p, p.publishedRevisionId)
          : null;
      const targets = await visibleProducts(tx, draft.payload),
        issues = reviewIssues(draft.payload, draft.sourceReference, targets);
      const data = {
        id: p.id,
        version: p.version,
        draftRevisionId: draft.id,
        draftRevisionNo: draft.revisionNo,
        publishedRevisionNo: pub?.revisionNo ?? null,
        slug: p.slug,
        canonicalPath: canonicalPath(p.kind, p.slug),
        readyForReview: issues.length === 0,
        issues,
        content: project(draft.payload, targets),
      };
      return outgoing('DraftPreviewResponse', {
        data,
        meta: { requestId: r.requestId },
      });
    });
  }
}
