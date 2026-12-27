import assert from 'node:assert/strict';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { CatalogDocumentStorage } from '../src/catalog-document/storage.js';
import { reconcileOrphanLedger } from '../src/catalog-document/reconcile.js';

// Explicit synthetic-only maintenance process. No production entrypoint,
// no automatic lookup or sweep, no real files, no DB rows/grants changed.
async function main() {
  const id = process.env.CAT03_LAB_ID ?? '',
    key = process.env.CAT03_LEDGER_KEY ?? '';
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.argv.length, 2);
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(process.env.CAT03_SYNTHETIC_LAB_RECONCILE, id);
  const run = join('/workspace/shared/stdu-cat03-lab/runs', 'run-' + id),
    files = join(run, 'files');
  assert.equal(process.env.CAT03_LAB_RUN_DIR, run);
  assert.equal(process.env.FILE_STORAGE_ROOT, files);
  assert.equal(typeof process.getuid, 'function');
  for (const dir of [run, files]) {
    const stat = await lstat(dir);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    assert.equal(stat.uid, process.getuid!());
    assert.equal(stat.mode & 0o777, 0o700);
    assert.equal(await realpath(dir), dir);
  }
  const url = (value: string | undefined, role: string) => {
    const u = new URL(value ?? '');
    assert.ok(['postgres:', 'postgresql:'].includes(u.protocol));
    assert.equal(u.hostname, '127.0.0.1');
    assert.equal(u.username, role);
    assert.equal(u.pathname, '/stdu_cat03_test_' + id);
    assert.ok(
      u.password &&
        Number(u.port) > 1024 &&
        Number(u.port) !== 5432 &&
        !u.hash &&
        !u.search,
    );
    return u;
  };
  const ownerUrl = url(process.env.MIGRATION_DATABASE_URL, 'lab_owner'),
    runtimeUrl = url(process.env.STAFF_DATABASE_URL, 'stdu_runtime');
  assert.equal(ownerUrl.port, runtimeUrl.port);
  const config = { connectionTimeoutMillis: 3000, query_timeout: 15000 };
  const owner = new Client({ ...config, connectionString: ownerUrl.href }),
    db = new Client({ ...config, connectionString: runtimeUrl.href });
  await owner.connect();
  try {
    const marker = await owner.query(
      `SELECT id,current_database() db,current_user role,host(inet_server_addr()) host,inet_server_port() port FROM cat03_test_guard.lab_identity WHERE current_user=session_user`,
    );
    assert.deepEqual(marker.rows, [
      {
        id,
        db: 'stdu_cat03_test_' + id,
        role: 'lab_owner',
        host: '127.0.0.1',
        port: Number(ownerUrl.port),
      },
    ]);
    const ledger = await owner.query(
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
        checksum:
          '1997087f5423901978d7e7723228cda0987f46f32f26d568f36bfbd9d6c2938f',
      },
    ]);
    const gate = await owner.query(
      `SELECT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.file_object'::regclass AND tgname='cat03_typed_runtime_gate' AND tgenabled='O') AS valid`,
    );
    assert.deepEqual(gate.rows, [{ valid: true }]);
    await db.connect();
    const identity = await db.query(
      `SELECT current_database() db,current_user role,host(inet_server_addr()) host,inet_server_port() port FROM pg_roles WHERE rolname=current_user AND current_user=session_user AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid OR roleid=pg_roles.oid)`,
    );
    assert.deepEqual(identity.rows, [
      {
        db: 'stdu_cat03_test_' + id,
        role: 'stdu_runtime',
        host: '127.0.0.1',
        port: Number(runtimeUrl.port),
      },
    ]);
    const outcome = await reconcileOrphanLedger(
      db,
      new CatalogDocumentStorage(),
      key,
    );
    console.log('CAT03 synthetic ledger reconciliation ' + outcome);
    if (outcome === 'RETAINED' || outcome === 'BUSY') process.exitCode = 1;
  } finally {
    await Promise.allSettled([db.end(), owner.end()]);
  }
}
main().catch(() => {
  console.error('CAT03 synthetic ledger reconciliation refused');
  process.exitCode = 1;
});
