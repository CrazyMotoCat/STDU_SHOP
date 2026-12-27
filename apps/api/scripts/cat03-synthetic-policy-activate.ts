import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Client } from 'pg';

// Deliberate laboratory-only deployment entry point; no production activation
// supported here. The owner has authorized synthetic-only CAT-03 acceptance.
// This sets the active policy bit only after formal C. The actual verified
// private worker alone supplies readiness and complete exact admission.
async function main() {
  const id = process.env.CAT03_LAB_ID ?? '';
  assert.match(id, /^[a-f0-9]{16}$/);
  assert.equal(process.env.CAT03_SYNTHETIC_LAB_ACTIVATE, id);
  assert.equal(
    process.env.CAT03_SCANNER_COMPONENT_GO,
    'c00f476fee25c0e79bf04cb79ed7900700eb518b',
  );
  const url = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(url.protocol));
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.username, 'lab_owner');
  assert.equal(url.pathname, `/stdu_cat03_test_${id}`);
  assert.ok(
    url.password && url.port && url.port !== '5432' && !url.hash && !url.search,
  );
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const manifestBytes = await readFile(
    resolve(root, 'docs/plans/M2-CAT-DOCUMENTS-scanner-proof.json'),
  );
  assert.equal(
    createHash('sha256').update(manifestBytes).digest('hex'),
    '20cd15f488a175e8e92c9781a518a74aec36eb5d6404d5c13635738c8cbc2f20',
  );
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as {
    status: string;
    sourceCommit: string;
    sourceTree: string;
    independentActualChecks: number;
    dbEligibilityPassed: boolean;
    files: Record<string, string>;
  };
  assert.equal(manifest.status, 'COMPONENT_GO_ONLY');
  assert.equal(manifest.sourceCommit, process.env.CAT03_SCANNER_COMPONENT_GO);
  assert.equal(manifest.sourceTree, 'c96fca59604b99723f9c5dcd1a63ba33bfb123e8');
  assert.equal(manifest.independentActualChecks, 98);
  assert.equal(manifest.dbEligibilityPassed, false);
  assert.equal(Object.keys(manifest.files).length, 14);
  for (const [path, digest] of Object.entries(manifest.files)) {
    assert.match(
      path,
      /^services\/catalog-document-scanner\/[A-Za-z0-9._/-]+$/,
    );
    assert.ok(!path.split('/').includes('..'));
    assert.equal(
      createHash('sha256')
        .update(await readFile(resolve(root, path)))
        .digest('hex'),
      digest,
    );
  }
  const migrationPath =
    'apps/api/prisma/migrations/20261227162000_cat03_runtime_gate/migration.sql';
  const cDigest = createHash('sha256')
    .update(await readFile(resolve(root, migrationPath)))
    .digest('hex');
  assert.equal(
    cDigest,
    '1997087f5423901978d7e7723228cda0987f46f32f26d568f36bfbd9d6c2938f',
  );
  const db = new Client({ connectionString: url.href });
  await db.connect();
  try {
    await db.query('BEGIN');
    const identity = await db.query<{
      id: string;
      database: string;
      role: string;
      host: string;
      port: number;
    }>(
      `SELECT m.id,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port FROM cat03_test_guard.lab_identity m WHERE current_user=session_user`,
    );
    assert.deepEqual(identity.rows, [
      {
        id,
        database: `stdu_cat03_test_${id}`,
        role: 'lab_owner',
        host: '127.0.0.1',
        port: Number(url.port),
      },
    ]);
    const ledger = await db.query<{ migration_name: string; checksum: string }>(
      `SELECT migration_name,checksum FROM _prisma_migrations WHERE migration_name IN ('20261227160000_cat03_compat_floor','20261227161000_cat03_document_domain','20261227162000_cat03_runtime_gate') AND finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
    );
    assert.deepEqual(ledger.rows, [
      {
        migration_name: '20261227160000_cat03_compat_floor',
        checksum:
          '90c93faf5dd1cd7767b83a16d78ceac474e51d3a6c1baace6c868a6b0574bed7',
      },
      {
        migration_name: '20261227161000_cat03_document_domain',
        checksum:
          'c7badcd2a0586a8ce2e312a481bb796a4412e682906f469c881c576b6dc04373',
      },
      {
        migration_name: '20261227162000_cat03_runtime_gate',
        checksum: cDigest,
      },
    ]);
    const state = await db.query<{ active: boolean; ready_until: unknown }>(
      `SELECT active,ready_until FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' FOR UPDATE`,
    );
    assert.deepEqual(state.rows, [{ active: false, ready_until: null }]);
    const guard = await db.query<{ ok: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.file_object'::regclass AND tgname='cat03_typed_runtime_gate' AND tgenabled='O') AND NOT EXISTS(SELECT 1 FROM file_object WHERE purpose<>'LEGACY') AND NOT EXISTS(SELECT 1 FROM catalog_document_asset) AND NOT EXISTS(SELECT 1 FROM catalog_document_eligibility) AND NOT EXISTS(SELECT 1 FROM catalog_document_scan_job) AND NOT EXISTS(SELECT 1 FROM catalog_document_upload_command) AND NOT EXISTS(SELECT 1 FROM catalog_revision_document) AND NOT EXISTS(SELECT 1 FROM catalog_document_publication_attestation) AND NOT EXISTS(SELECT 1 FROM audit_event WHERE action=ANY(cat03_actions())) AND NOT EXISTS(SELECT 1 FROM role_permission rp JOIN permission p ON rp.permission_id=p.id WHERE p.code LIKE 'catalog.products.documents.v2.%') AS ok`,
    );
    assert.equal(guard.rows[0]?.ok, true);
    const result = await db.query(
      `UPDATE catalog_document_policy_readiness SET active=true,observed_at=clock_timestamp() WHERE profile_version='PDF-PASSIVE-1' AND NOT active AND ready_until IS NULL AND signature_set_fingerprint IS NULL AND signature_db_date IS NULL`,
    );
    assert.equal(result.rowCount, 1);
    await db.query('COMMIT');
    console.log(
      'CAT03 synthetic active profile only; readiness and eligibility remain closed',
    );
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}
main().catch(() => {
  console.error('CAT03 synthetic activation refused');
  process.exitCode = 1;
});
