import type { Client } from 'pg';
import type { CatalogDocumentStorage } from './storage.js';

// Disjoint two-int advisory namespace; shared acquisition precedes every
// typed upload's first filesystem write. No automatic recovery or scheduling.
export const CAT03_LEDGER_LOCK = [1128354867, 1] as const;
export type LedgerResult =
  'BUSY' | 'COMMITTED_CLEANED' | 'ORPHAN_CLEANED' | 'RETAINED' | 'NO_LEDGER';

/** Internal, single-key operator recovery. Caller verifies a disposable target
 * and a compatible writer floor. Only the exact DB reference is inspected;
 * neither public availability, rights nor scanner state can be changed. */
export async function reconcileOrphanLedger(
  db: Client,
  storage: CatalogDocumentStorage,
  key: string,
): Promise<LedgerResult> {
  if (key.length !== 64 || !/^[0-9a-f]{64}$/.test(key)) return 'RETAINED';
  try {
    await db.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
    await db.query("SET LOCAL statement_timeout = '10s'");
    const lock = await db.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_xact_lock($1::integer,$2::integer) AS acquired',
      [...CAT03_LEDGER_LOCK],
    );
    if (lock.rows.length !== 1 || lock.rows[0]?.acquired !== true) {
      await db.query('ROLLBACK');
      return 'BUSY';
    }
    const result = await storage.reconcileLedger(key, async (descriptor) => {
      // A single immutable FileVersion key can be associated with an exact
      // typed original, another purpose, or no row at all. An incomplete or
      // nonmatching chain is uncertainty, never authority to remove bytes.
      const rows = await db.query<{ exact: boolean }>(
        `SELECT (f.sha256=$2::bytea AND f.size_bytes=$3::bigint
          AND f.number=1 AND f.mime_type='application/pdf' AND f.safety_state='UNCHECKED'
          AND o.purpose='CATALOG_DOCUMENT' AND o.visibility='PRIVATE' AND o.state='ACTIVE'
          AND EXISTS(SELECT 1 FROM catalog_document_asset a
            JOIN catalog_document_upload_command c ON c.asset_id=a.id AND c.product_id=a.product_id AND c.actor_id=a.uploaded_by AND c.operation='UPLOAD_DOCUMENT'
            JOIN catalog_document_scan_job j ON j.asset_id=a.id AND j.product_id=a.product_id AND j.file_version_id=f.id AND j.source_sha256=f.sha256 AND j.source_size_bytes=f.size_bytes
            WHERE a.file_version_id=f.id AND a.file_object_id=o.id AND a.uploaded_by=o.owner_staff_user_id AND f.created_by_user_id=a.uploaded_by
            AND EXISTS(SELECT 1 FROM audit_event ae WHERE ae.action='catalog.document.uploaded' AND ae.outcome='SUCCESS' AND ae.entity_type='CatalogDocumentAsset' AND ae.entity_id=a.id AND ae.actor_user_id=a.uploaded_by AND ae.changes->>'assetId'=a.id::text AND ae.changes->>'productId'=a.product_id::text AND ae.changes->>'sha256'=encode(f.sha256,'hex') AND ae.changes->>'sizeBytes'=f.size_bytes::text))) AS exact
          FROM file_version f LEFT JOIN file_object o ON o.id=f.file_object_id WHERE f.storage_key=$1`,
        [descriptor.key, descriptor.sha256, descriptor.size],
      );
      if (rows.rows.length === 0) return 'ABSENT';
      return rows.rows.length === 1 && rows.rows[0]?.exact === true
        ? 'COMMITTED'
        : 'UNKNOWN';
    });
    await db.query('COMMIT');
    return result;
  } catch {
    await db.query('ROLLBACK').catch(() => {});
    return 'RETAINED';
  }
}
