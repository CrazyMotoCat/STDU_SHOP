import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DATABASE, PrismaDatabase } from '../database/database.module.js';
import { AuditService, createAuditEvent } from '../audit/audit.service.js';
import { StaffError } from '../identity/errors.js';
import type { StaffRequest } from '../identity/request.js';
import { CatalogDocumentStorage, type PendingDocument } from './storage.js';
import {
  authorize,
  lockActor,
  root,
  staff,
  STAFF,
  DOC_WRITE,
  DOC_REVOKE,
  type Tx,
  utc,
} from './db.js';
import { Prisma } from '../generated/prisma/client.js';
import { Cat03Error } from './errors.js';
import type { UploadParts } from './multipart.js';
import { CAT03_LEDGER_LOCK } from './reconcile.js';
const uploadAction = 'catalog.document.uploaded',
  revokeAction = 'catalog.document.revoked';
const permits = [...STAFF, DOC_WRITE],
  revokes = [...STAFF, DOC_REVOKE];
const digest = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest();
export function fingerprint(id: string, parts: UploadParts, hash: Buffer) {
  return digest(
    JSON.stringify([
      id,
      hash.toString('hex'),
      parts.file.length,
      parts.sourceKind,
      parts.sourceRef,
      parts.publicationRightsRef,
    ]),
  );
}
const safeError = (e: unknown) =>
  e instanceof StaffError || e instanceof Cat03Error
    ? e
    : new StaffError('DEPENDENCY_UNAVAILABLE');
async function audit(tx: Tx, input: Parameters<typeof createAuditEvent>[1]) {
  try {
    await createAuditEvent(tx, input);
    await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
  } catch {
    throw new StaffError('AUDIT_UNAVAILABLE');
  }
}
@Injectable()
export class CatalogDocumentWrites {
  constructor(
    @Inject(DATABASE) private readonly db: PrismaDatabase,
    @Inject(AuditService) private readonly audits: AuditService,
    @Inject(CatalogDocumentStorage)
    private readonly storage: CatalogDocumentStorage,
  ) {}
  async upload(r: StaffRequest, id: string, key: string, parts: UploadParts) {
    const actor = staff(r),
      hash = digest(parts.file),
      fp = fingerprint(id, parts, hash),
      assetId = randomUUID();
    let pending: PendingDocument | undefined;
    try {
      const result = await this.db.$transaction(
        async (tx) => {
          await lockActor(tx, actor);
          await authorize(tx, actor, permits);
          const [existing] = await tx.$queryRaw<
            { assetId: string; fingerprint: Uint8Array }[]
          >`SELECT asset_id::text AS "assetId",fingerprint FROM catalog_document_upload_command WHERE actor_id=${actor.id}::uuid AND operation='UPLOAD_DOCUMENT' AND key=${key}`;
          if (existing) {
            if (!Buffer.from(existing.fingerprint).equals(fp))
              throw new Cat03Error();
            await authorize(tx, actor, permits);
            return existing.assetId;
          }
          const product = await root(tx, id, true);
          await authorize(tx, actor, permits);
          if (product.publicationState === 'ARCHIVED')
            throw new StaffError('NOT_FOUND');
          // Recovery takes the exclusive form before examining any retained
          // ledger. Every typed writer takes this shared lock before staging.
          await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(${CAT03_LEDGER_LOCK[0]}::integer,${CAT03_LEDGER_LOCK[1]}::integer)::text`;
          await authorize(tx, actor, permits);
          const staged = await this.storage.stage(parts.file);
          pending = staged;
          if (!staged.sha256.equals(hash) || staged.size !== parts.file.length)
            throw new StaffError('DEPENDENCY_UNAVAILABLE');
          await this.storage.commit(staged);
          await authorize(tx, actor, permits);
          const objectId = randomUUID(),
            versionId = randomUUID(),
            fileName = 'document-' + objectId + '.pdf';
          await tx.$executeRaw`INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,purpose,state) VALUES(${objectId}::uuid,${actor.id}::uuid,${fileName},'PRIVATE','CATALOG_DOCUMENT','ACTIVE')`;
          await tx.$executeRaw`INSERT INTO file_version(id,file_object_id,number,storage_key,sha256,size_bytes,mime_type,original_filename,safety_state,created_by_user_id)
     VALUES(${versionId}::uuid,${objectId}::uuid,1,${staged.key},${new Uint8Array(hash)},${staged.size}::bigint,'application/pdf',${fileName},'UNCHECKED',${actor.id}::uuid)`;
          await tx.$executeRaw`INSERT INTO catalog_document_asset(id,product_id,file_object_id,file_version_id,source_kind,source_ref,publication_rights_ref,uploaded_by)
      VALUES(${assetId}::uuid,${id}::uuid,${objectId}::uuid,${versionId}::uuid,${parts.sourceKind},${parts.sourceRef},${parts.publicationRightsRef},${actor.id}::uuid)`;
          await tx.$executeRaw`INSERT INTO catalog_document_scan_job(id,asset_id,product_id,file_version_id,source_sha256,source_size_bytes,status,version,attempt_count,generation,available_at)
      VALUES(${randomUUID()}::uuid,${assetId}::uuid,${id}::uuid,${versionId}::uuid,${new Uint8Array(hash)},${staged.size}::bigint,'PENDING',1,0,1,clock_timestamp())`;
          await tx.$executeRaw`INSERT INTO catalog_document_upload_command(id,actor_id,key,operation,product_id,fingerprint,asset_id)
      VALUES(${randomUUID()}::uuid,${actor.id}::uuid,${key},'UPLOAD_DOCUMENT',${id}::uuid,${new Uint8Array(fp)},${assetId}::uuid)`;
          await audit(tx, {
            actorKind: 'STAFF',
            actorUserId: actor.id,
            action: uploadAction,
            entityType: 'CatalogDocumentAsset',
            entityId: assetId,
            outcome: 'SUCCESS',
            reasonCode: 'QUARANTINED',
            requestId: r.requestId,
            changes: {
              productId: id,
              assetId,
              sha256: hash.toString('hex'),
              sizeBytes: staged.size,
              sourceKind: parts.sourceKind,
            },
          });
          await authorize(tx, actor, permits);
          return assetId;
        },
        { isolationLevel: 'ReadCommitted', timeout: 45000 },
      );
      if (pending)
        await this.storage
          .finish(pending)
          .catch(() =>
            console.error(
              'requestId=' + r.requestId + ' code=DEPENDENCY_UNAVAILABLE',
            ),
          );
      return {
        data: { assetId: result, status: 'QUARANTINED' },
        meta: { requestId: r.requestId },
      };
    } catch (e) {
      // A transport failure at COMMIT is ambiguous. Recheck under the same actor
      // row lock before deleting our exclusively-owned bytes. If DB unavailable,
      // keep the private orphan ledger, never delete an uncertain committed file.
      if (pending) {
        const own = pending;
        let resolved:
          | { state: 'exact' | 'absent' | 'uncertain'; error?: StaffError }
          | undefined;
        try {
          resolved = await this.db.$transaction(
            async (tx) => {
              await lockActor(tx, actor);
              const [proof] = await tx.$queryRaw<
                { exact: boolean; occupied: boolean }[]
              >`SELECT
              EXISTS(SELECT 1 FROM catalog_document_upload_command c JOIN catalog_document_asset a ON a.id=c.asset_id AND a.product_id=c.product_id
                JOIN file_version f ON f.id=a.file_version_id AND f.file_object_id=a.file_object_id JOIN file_object o ON o.id=a.file_object_id
                WHERE c.actor_id=${actor.id}::uuid AND c.key=${key} AND c.operation='UPLOAD_DOCUMENT' AND c.product_id=${id}::uuid
                  AND c.asset_id=${assetId}::uuid AND c.fingerprint=${new Uint8Array(fp)} AND a.uploaded_by=${actor.id}::uuid
                  AND a.source_kind=${parts.sourceKind} AND a.source_ref=${parts.sourceRef} AND a.publication_rights_ref=${parts.publicationRightsRef}
                  AND o.purpose='CATALOG_DOCUMENT' AND f.storage_key=${own.key} AND f.sha256=${new Uint8Array(hash)} AND f.size_bytes=${own.size}::bigint) exact,
              (EXISTS(SELECT 1 FROM catalog_document_asset WHERE id=${assetId}::uuid) OR EXISTS(SELECT 1 FROM catalog_document_upload_command WHERE asset_id=${assetId}::uuid) OR EXISTS(SELECT 1 FROM file_version WHERE storage_key=${own.key})) occupied`;
              if (proof?.exact) {
                try {
                  await authorize(tx, actor, permits);
                  return { state: 'exact' as const };
                } catch (err) {
                  return {
                    state: 'exact' as const,
                    error:
                      err instanceof StaffError
                        ? err
                        : new StaffError('DEPENDENCY_UNAVAILABLE'),
                  };
                }
              }
              return {
                state:
                  proof?.occupied === false
                    ? ('absent' as const)
                    : ('uncertain' as const),
              };
            },
            { timeout: 20000 },
          );
        } catch {
          resolved = undefined;
        }
        if (resolved?.state === 'exact') {
          await this.storage
            .finish(own)
            .catch(() =>
              console.error(
                'requestId=' + r.requestId + ' code=DEPENDENCY_UNAVAILABLE',
              ),
            );
          if (resolved.error) throw resolved.error;
          return {
            data: { assetId, status: 'QUARANTINED' },
            meta: { requestId: r.requestId },
          };
        }
        if (resolved?.state === 'absent')
          await this.storage
            .rollback(own)
            .catch(() =>
              console.error(
                'requestId=' + r.requestId + ' code=DEPENDENCY_UNAVAILABLE',
              ),
            );
        else {
          await this.storage.abandon(own);
          console.error(
            'requestId=' + r.requestId + ' code=DEPENDENCY_UNAVAILABLE',
          );
        }
      }
      const error = safeError(e);
      await this.audits.writeDenied({
        actorKind: 'STAFF',
        actorUserId: actor.id,
        action: uploadAction,
        entityType: null,
        entityId: null,
        outcome: error.getStatus() >= 500 ? 'FAILURE' : 'DENIED',
        reasonCode: error.code,
        requestId: r.requestId,
      });
      throw error;
    }
  }
  async revoke(r: StaffRequest, id: string, asset: string, reason: string) {
    const actor = staff(r);
    let known = false;
    try {
      return await this.db.$transaction(
        async (tx) => {
          await lockActor(tx, actor);
          await authorize(tx, actor, revokes);
          await root(tx, id, true);
          await tx.$queryRaw`SELECT id FROM catalog_document_asset WHERE id=${asset}::uuid AND product_id=${id}::uuid FOR UPDATE`;
          await authorize(tx, actor, revokes);
          const [a] = await tx.$queryRaw<
            { revokedAt: string | null; reason: string | null }[]
          >(
            Prisma.sql`SELECT ${utc(Prisma.sql`revoked_at`)} AS "revokedAt",revoke_reason AS reason FROM catalog_document_asset WHERE id=${asset}::uuid AND product_id=${id}::uuid`,
          );
          if (!a) throw new StaffError('NOT_FOUND');
          known = true;
          let at = a.revokedAt;
          if (at !== null) {
            if (a.reason !== reason)
              throw new StaffError('INVALID_STATE_TRANSITION');
            return {
              data: { assetId: asset, status: 'REVOKED', revokedAt: at },
              meta: { requestId: r.requestId },
            };
          }
          const [v] = await tx.$queryRaw<
            { revokedAt: string }[]
          >(Prisma.sql`UPDATE catalog_document_asset SET revoked_at=clock_timestamp(),revoked_by=${actor.id}::uuid,revoke_reason=${reason}
     WHERE id=${asset}::uuid AND product_id=${id}::uuid AND revoked_at IS NULL RETURNING ${utc(Prisma.sql`revoked_at`)} AS "revokedAt"`);
          if (!v) throw new StaffError('INVALID_STATE_TRANSITION');
          at = v.revokedAt;
          await tx.$queryRaw`SELECT public.cat03_stop_revoked(${asset}::uuid)::text`;
          await audit(tx, {
            actorKind: 'STAFF',
            actorUserId: actor.id,
            action: revokeAction,
            entityType: 'CatalogDocumentAsset',
            entityId: asset,
            outcome: 'SUCCESS',
            reasonCode: 'REVOKED',
            requestId: r.requestId,
            changes: {
              productId: id,
              assetId: asset,
              reasonHash: digest(reason).toString('hex'),
              revokedAt: at,
            },
          });
          await authorize(tx, actor, revokes);
          return {
            data: { assetId: asset, status: 'REVOKED', revokedAt: at },
            meta: { requestId: r.requestId },
          };
        },
        { isolationLevel: 'ReadCommitted', timeout: 30000 },
      );
    } catch (e) {
      const error = safeError(e);
      await this.audits.writeDenied({
        actorKind: 'STAFF',
        actorUserId: actor.id,
        action: revokeAction,
        entityType: known ? 'CatalogDocumentAsset' : null,
        entityId: known ? asset : null,
        outcome: error.getStatus() >= 500 ? 'FAILURE' : 'DENIED',
        reasonCode: error.code,
        requestId: r.requestId,
      });
      throw error;
    }
  }
}
