import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { StaffError } from '../identity/errors.js';
import type { StaffRequest } from '../identity/request.js';
import type { Response } from 'express';
import { CatalogDocumentStorage } from './storage.js';
import {
  authorize,
  decode,
  eligibleJoins,
  limited,
  lockActor,
  micros,
  now,
  candidatePositive,
  matchingDescriptor,
  ready,
  root,
  staff,
  STAFF,
  status,
  timeCursor,
  utc,
  type Tx,
} from './db.js';
import { plain, query } from './validation.js';
import { outgoing } from './wire.js';
type Descriptor = {
  assetId: string;
  docId: string;
  id: string;
  storageKey: string;
  sha256: Uint8Array;
  size: bigint;
  eligible: boolean | null;
  matches: boolean | null;
  policyActive: boolean | null;
  ready: boolean | null;
};
type Asset = {
  assetId: string;
  status: string;
  sourceKind: string;
  sourceRef: string;
  publicationRightsRef: string;
  uploadedAt: string;
  revokedAt: string | null;
  t: string;
};
type Binding = {
  assetId: string;
  publicDocumentId: string;
  kind: string;
  displayName: string;
  sortOrder: number;
  status: string;
  publicationRightsStatus: string;
  rightsValidUntil: string | null;
};
const missing = (): never => {
  throw new StaffError('NOT_FOUND');
};
const unavailable = (): never => {
  throw new StaffError('DEPENDENCY_UNAVAILABLE');
};
const publicCard = Prisma.sql`FROM catalog_product cp JOIN catalog_product_revision pr ON pr.id=cp.published_revision_id AND pr.product_id=cp.id
 JOIN category cat ON cat.id=pr.category_id AND cat.state='ACTIVE' LEFT JOIN brand br ON br.id=pr.brand_id AND br.state='ACTIVE'`;
const cardFilter = Prisma.sql`cp.publication_state<>'ARCHIVED' AND pr.state='PUBLISHED' AND (pr.brand_id IS NULL OR br.id IS NOT NULL)`;
const rights = Prisma.sql`att.id IS NOT NULL AND att.rights_ref=a.publication_rights_ref AND (att.rights_term='PERPETUAL' OR att.rights_valid_until>instant.now)`;
const currentPublic = Prisma.sql`JOIN catalog_revision_document d ON d.product_id=cp.id AND d.product_revision_id=cp.published_revision_id
 JOIN catalog_document_asset a ON a.id=d.asset_id AND a.product_id=cp.id
 JOIN catalog_document_publication_attestation att ON att.public_document_id=d.public_document_id AND att.product_id=cp.id AND att.product_revision_id=d.product_revision_id AND att.asset_id=a.id`;
const descFields = Prisma.sql`a.id::text AS "assetId",f.storage_key AS "storageKey",f.sha256,f.size_bytes AS size,
 (${candidatePositive}) AS eligible,(${matchingDescriptor}) AS matches,pcy.active AS "policyActive",(${ready}) AS ready`;
function storedName(v: string) {
  try {
    return plain(v, 240);
  } catch {
    return unavailable();
  }
}
function checkDescriptor(row: Descriptor | undefined) {
  if (!row || !row.eligible || row.policyActive === false) return missing();
  if (!row.ready || !row.matches) return unavailable();
  return row;
}
function same(a: Descriptor, b: Descriptor) {
  return (
    a.assetId === b.assetId &&
    a.storageKey === b.storageKey &&
    a.size === b.size &&
    Buffer.from(a.sha256).equals(Buffer.from(b.sha256))
  );
}
@Injectable()
export class CatalogDocumentReads {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    @Inject(CatalogDocumentStorage)
    private readonly storage: CatalogDocumentStorage,
  ) {}
  private async tx<T>(fn: (tx: Tx) => Promise<T>, locks = false) {
    try {
      return await this.db.$transaction(
        async (tx) => {
          if (!locks) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return fn(tx);
        },
        {
          isolationLevel: locks ? 'ReadCommitted' : 'RepeatableRead',
          timeout: 30000,
        },
      );
    } catch (e) {
      if (e instanceof StaffError) throw e;
      return unavailable();
    }
  }
  async assets(req: StaffRequest, id: string) {
    const a = staff(req),
      { cursor, limit } = query(req.originalUrl, 'assets'),
      c = decode(cursor, 'assets', id);
    return this.tx(async (tx) => {
      await authorize(tx, a, STAFF);
      await root(tx, id);
      const rows = await tx.$queryRaw<
        Asset[]
      >(Prisma.sql`SELECT a.id::text AS "assetId",${status} AS status,a.source_kind AS "sourceKind",
    a.source_ref AS "sourceRef",a.publication_rights_ref AS "publicationRightsRef",${utc(Prisma.sql`a.created_at`)} AS "uploadedAt",
    ${utc(Prisma.sql`a.revoked_at`)} AS "revokedAt",${micros(Prisma.sql`a.created_at`)} AS t
    FROM catalog_document_asset a ${eligibleJoins} ${now} WHERE a.product_id=${id}::uuid
    ${c ? Prisma.sql`AND (a.created_at,a.id)<(${timeCursor(c)},${c.i}::uuid)` : Prisma.empty}
    ORDER BY a.created_at DESC,a.id DESC LIMIT ${limit + 1}`);
      const { items, nextCursor } = limited(rows, limit, (row) => ({
        v: 1,
        s: 'assets',
        p: id,
        t: row.t,
        i: row.assetId,
      }));
      const data = items.map(
        ({
          assetId,
          status,
          sourceKind,
          sourceRef,
          publicationRightsRef,
          uploadedAt,
          revokedAt,
        }) => ({
          assetId,
          status,
          sourceKind,
          sourceRef,
          publicationRightsRef,
          uploadedAt,
          revokedAt,
        }),
      );
      return outgoing('AssetListResponse', {
        data,
        meta: { requestId: req.requestId, nextCursor },
      });
    });
  }
  async revision(req: StaffRequest, id: string, rev: string) {
    query(req.originalUrl);
    const a = staff(req);
    return this.tx(async (tx) => {
      await authorize(tx, a, STAFF);
      await root(tx, id);
      const [exists] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM catalog_product_revision WHERE id=${rev}::uuid AND product_id=${id}::uuid`;
      if (!exists) missing();
      const data = await tx.$queryRaw<
        Binding[]
      >(Prisma.sql`SELECT d.asset_id::text AS "assetId",d.public_document_id::text AS "publicDocumentId",d.kind,d.display_name AS "displayName",d.sort_order AS "sortOrder",
    ${status} AS status,CASE WHEN a.revoked_at IS NOT NULL THEN 'REVOKED' WHEN att.id IS NULL THEN 'NOT_ATTESTED'
      WHEN att.rights_term='PERPETUAL' THEN 'VALID_PERPETUAL' WHEN att.rights_valid_until>instant.now THEN 'VALID_FINITE' ELSE 'EXPIRED' END AS "publicationRightsStatus",
    ${utc(Prisma.sql`att.rights_valid_until`)} AS "rightsValidUntil"
    FROM catalog_revision_document d JOIN catalog_document_asset a ON a.id=d.asset_id AND a.product_id=d.product_id ${eligibleJoins}
    LEFT JOIN catalog_document_publication_attestation att ON att.public_document_id=d.public_document_id AND att.product_id=d.product_id AND att.product_revision_id=d.product_revision_id AND att.asset_id=a.id
    ${now} WHERE d.product_id=${id}::uuid AND d.product_revision_id=${rev}::uuid ORDER BY d.sort_order,d.public_document_id LIMIT 101`);
      return outgoing('RevisionListResponse', {
        data: data.map((item) => ({
          ...item,
          displayName: storedName(item.displayName),
        })),
        meta: { requestId: req.requestId },
      });
    });
  }
  async history(req: StaffRequest, id: string) {
    const a = staff(req),
      { limit, cursor } = query(req.originalUrl, 'audit'),
      c = decode(cursor, 'audit', id);
    return this.tx(async (tx) => {
      await authorize(tx, a, [...STAFF, 'audit.read']);
      await root(tx, id);
      const rows = await tx.$queryRaw<
        (Record<string, unknown> & { t: string; eventId: string })[]
      >(Prisma.sql`SELECT ev.id::text AS "eventId",${utc(Prisma.sql`ev.occurred_at`)} AS "occurredAt",
    ${micros(Prisma.sql`ev.occurred_at`)} AS t,ev.actor_kind AS "actorKind",ev.actor_user_id::text AS "actorId",ev.request_id::text AS "requestId",
    ev.entity_type AS "entityType",ev.entity_id::text AS "entityId",ev.action,ev.outcome,ev.reason_code AS "reasonCode",ev.changes
    FROM audit_event ev WHERE ev.action IN ('catalog.document.uploaded','catalog.document.eligibility_finalized','catalog.document.draft_bound','catalog.document.publication_attested','catalog.document.revoked')
      AND ((ev.entity_type='CatalogProduct' AND ev.entity_id=${id}::uuid) OR (ev.entity_type='CatalogDocumentAsset' AND EXISTS(SELECT 1 FROM catalog_document_asset a WHERE a.id=ev.entity_id AND a.product_id=${id}::uuid)))
      ${c ? Prisma.sql`AND (ev.occurred_at,ev.id)<(${timeCursor(c)},${c.i}::uuid)` : Prisma.empty}
      ORDER BY ev.occurred_at DESC,ev.id DESC LIMIT ${limit + 1}`);
      const { items, nextCursor } = limited(rows, limit, (row) => ({
        v: 1,
        s: 'audit',
        p: id,
        t: row.t,
        i: row.eventId,
      }));
      const data = items.map(
        ({
          eventId,
          occurredAt,
          actorKind,
          actorId,
          requestId,
          entityType,
          entityId,
          action,
          outcome,
          reasonCode,
          changes,
        }) => ({
          eventId,
          occurredAt,
          actorKind,
          actorId,
          requestId,
          entityType,
          entityId,
          action,
          outcome,
          reasonCode,
          changes,
        }),
      );
      return outgoing('AuditListResponse', {
        data,
        meta: { requestId: req.requestId, nextCursor },
      });
    });
  }
  async publicList(req: StaffRequest, slug: string) {
    query(req.originalUrl);
    return this.tx(async (tx) => {
      const [card] = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT cp.id::text ${publicCard} WHERE cp.slug=${slug} AND ${cardFilter}`,
      );
      if (!card) missing();
      const rows = await tx.$queryRaw<
        {
          id: string;
          kind: string;
          displayName: string;
          policyActive: boolean | null;
          ready: boolean | null;
          matches: boolean | null;
          storageKey: string;
          size: bigint;
        }[]
      >(Prisma.sql`SELECT d.public_document_id::text AS id,d.kind,d.display_name AS "displayName",
     pcy.active AS "policyActive",(${ready}) AS ready,(${matchingDescriptor}) AS matches,f.storage_key AS "storageKey",f.size_bytes AS size ${publicCard} ${currentPublic} ${eligibleJoins} ${now}
     WHERE cp.id=${card!.id}::uuid AND ${cardFilter} AND a.revoked_at IS NULL AND (${rights}) AND (${candidatePositive})
     ORDER BY d.sort_order,d.public_document_id LIMIT 101`);
      if (rows.length > 100) unavailable();
      if (
        rows.some((v) => v.policyActive !== false && (!v.ready || !v.matches))
      )
        unavailable();
      await this.storage.assertAvailable(
        rows
          .filter((v) => v.policyActive !== false && v.ready && v.matches)
          .map((v) => ({ key: v.storageKey, size: Number(v.size) })),
      );
      const data = rows
        .filter((v) => v.policyActive !== false && v.ready)
        .map(({ id, kind, displayName }) => ({
          id,
          kind,
          displayName: storedName(displayName),
          downloadPath:
            '/v2/public/catalog/products/' +
            slug +
            '/documents/' +
            id +
            '/content',
        }));
      return outgoing('PublicListResponse', {
        data,
        meta: { requestId: req.requestId },
      });
    });
  }
  private async staffDescriptor(
    req: StaffRequest,
    id: string,
    asset: string,
    final = false,
  ) {
    const a = staff(req);
    return this.tx(async (tx) => {
      if (final) await lockActor(tx, a);
      await authorize(tx, a, STAFF);
      await root(tx, id, final);
      if (final)
        await tx.$queryRaw`SELECT id FROM catalog_document_asset WHERE id=${asset}::uuid AND product_id=${id}::uuid FOR SHARE`;
      if (final) {
        await tx.$queryRaw`SELECT public.cat03_lock_policy_readiness()::text`;
        await authorize(tx, a, STAFF);
      }
      const [row] = await tx.$queryRaw<
        Descriptor[]
      >(Prisma.sql`SELECT ${descFields},a.id::text AS "docId",a.product_id::text AS id
    FROM catalog_document_asset a ${eligibleJoins} ${now} WHERE a.id=${asset}::uuid AND a.product_id=${id}::uuid AND a.revoked_at IS NULL`);
      const result = checkDescriptor(row);
      if (final) await authorize(tx, a, STAFF);
      return result;
    }, final);
  }
  private async publicDescriptor(slug: string, doc: string, final = false) {
    return this.tx(async (tx) => {
      if (final) {
        const [r] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id::text FROM catalog_product WHERE slug=${slug} FOR SHARE`;
        if (!r) missing();
        const [refs] = await tx.$queryRaw<
          { brandId: string | null; categoryId: string }[]
        >`SELECT pr.brand_id::text AS "brandId",pr.category_id::text AS "categoryId" FROM catalog_product cp JOIN catalog_product_revision pr ON pr.id=cp.published_revision_id AND pr.product_id=cp.id WHERE cp.id=${r!.id}::uuid`;
        if (!refs) missing();
        if (refs!.brandId)
          await tx.$queryRaw`SELECT id FROM brand WHERE id=${refs!.brandId}::uuid FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM category WHERE id=${refs!.categoryId}::uuid FOR SHARE`;
        await tx.$queryRaw`SELECT a.id FROM catalog_document_asset a JOIN catalog_revision_document d ON d.asset_id=a.id AND d.product_id=a.product_id WHERE d.public_document_id=${doc}::uuid AND a.product_id=${r!.id}::uuid FOR SHARE OF a`;
        await tx.$queryRaw`SELECT public.cat03_lock_policy_readiness()::text`;
      }
      const [row] = await tx.$queryRaw<
        Descriptor[]
      >(Prisma.sql`SELECT ${descFields},d.public_document_id::text AS "docId",cp.id::text AS id
    ${publicCard} ${currentPublic} ${eligibleJoins} ${now} WHERE cp.slug=${slug} AND d.public_document_id=${doc}::uuid AND ${cardFilter} AND a.revoked_at IS NULL AND (${rights})`);
      return checkDescriptor(row);
    }, final);
  }
  async download(
    req: StaffRequest,
    res: Response,
    id: string,
    doc: string,
    isPublic: boolean,
    head = false,
  ) {
    query(req.originalUrl);
    const reservation = this.storage.reserveRead();
    try {
      const begin = isPublic
        ? await this.publicDescriptor(id, doc)
        : await this.staffDescriptor(req, id, doc);
      const bytes = await reservation.readVerified(
        begin.storageKey,
        begin.sha256,
        Number(begin.size),
      );
      const end = isPublic
        ? await this.publicDescriptor(id, doc, true)
        : await this.staffDescriptor(req, id, doc, true);
      if (!same(begin, end)) unavailable();
      // No Express send()/conditional cache negotiation. A single verified owned
      // buffer remains reserved until the response is finished or disconnected.
      if (res.destroyed) return;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="document-' + doc + '.pdf"',
      );
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.removeHeader('ETag');
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          res.off('error', fail);
          res.off('finish', done);
          res.off('close', done);
          resolve();
        };
        const fail = () => {
          res.off('finish', done);
          res.off('close', done);
          reject(new StaffError('DEPENDENCY_UNAVAILABLE'));
        };
        res.once('finish', done);
        res.once('close', done);
        res.once('error', fail);
        res.status(200).end(head ? undefined : bytes);
      });
    } finally {
      reservation.release();
    }
  }
}
