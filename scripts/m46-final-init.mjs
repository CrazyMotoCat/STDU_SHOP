// Final disposable CSV/browser acceptance wrapper; production Prisma, PDF dry
// and earlier isolated migrations stay untouched. This one exact generated
// image-only PDF may reach the local negative scan, never positive proof.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { imagePdf } from './m46-public-fixture.mjs';
let client;
try {
  assert.equal(process.env.M46_FINAL_ISOLATED, 'v1');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.M46_HANDOFF_ISOLATED, 'v1');
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_PDF_DB_DRY, undefined);
  assert.equal(process.env.M46_PDF_DB_CONTRACT_TEST, undefined);
  const target = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
  assert.equal(target.username, 'postgres');
  assert.ok(['m46-postgres', '127.0.0.1'].includes(target.hostname));
  assert.equal(target.pathname, '/stdu_m46_isolated');
  assert.match(target.password, /^[A-Za-z0-9_-]{40,64}$/);
  assert.ok(!target.search && !target.hash);
  assert.ok(['postgresql:', 'postgres:'].includes(target.protocol));
  await import('./m46-handoff-init.mjs');
  assert.ok(process.exitCode === undefined || process.exitCode === 0);
  const bytes = imagePdf();
  const sha = createHash('sha256').update(bytes).digest();
  assert.equal(bytes.length, 650);
  assert.equal(
    sha.toString('hex'),
    '6abdf443f62f726c3805d7bd8bf934e4e0045f2eba8068412eac66c3ba1b295b',
  );
  const require = createRequire(resolve('apps/api/package.json'));
  const { Client } = require('pg');
  client = new Client({
    connectionString: target.href,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  await client.connect();
  const fresh =
    await client.query(`SELECT current_user='postgres' AND session_user='postgres'
    AND current_database()='stdu_m46_isolated' AND to_regclass('m46.technical_handoff') IS NOT NULL
    AND to_regclass('m46.pdf_dry_corpus') IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.inquiry_source_document)
    AND NOT EXISTS(SELECT 1 FROM m46.profile_proof)
    AND NOT EXISTS(SELECT 1 FROM m46.processing_grant)
    AND NOT EXISTS(SELECT 1 FROM m46.technical_handoff) AS ok`);
  assert.equal(fresh.rows[0]?.ok, true);
  await client.query('BEGIN');
  const insert = await client.query(
    "INSERT INTO m46.fixture_corpus(sha,size_bytes,profile,enabled) VALUES($1,$2,'NEGATIVE-SCAN-1',true)",
    [sha, bytes.length],
  );
  assert.equal(insert.rowCount, 1);
  const exact = await client.query(
    "SELECT count(*)::int AS n FROM m46.fixture_corpus WHERE sha=$1 AND size_bytes=$2 AND profile='NEGATIVE-SCAN-1' AND enabled",
    [sha, bytes.length],
  );
  assert.equal(exact.rows[0]?.n, 1);
  const positive = await client.query(
    "SELECT count(*)::int AS n FROM m46.fixture_corpus WHERE sha=$1 AND profile='CSV-ASCII-1'",
    [sha],
  );
  assert.equal(positive.rows[0]?.n, 0);
  await client.query('COMMIT');
  console.log(
    'PASS exact generated image-only PDF negative scan corpus, no processing authority',
  );
} catch (e) {
  await client?.query('ROLLBACK').catch(() => undefined);
  console.error(
    'M46 final synthetic initialization refused:',
    e?.code ?? e?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => undefined);
}
