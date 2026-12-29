// Install 07 only in the freshly initialized isolated CSV/engineering trial.
// The separate 06 PDF dry initializer, default Prisma, production are unchanged.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
let client;
try {
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(process.env.M46_HANDOFF_ISOLATED, 'v1');
  assert.equal(process.env.M46_PDF_DB_DRY, undefined);
  assert.equal(process.env.M46_PDF_DB_CONTRACT_TEST, undefined);
  const owner = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(owner.protocol));
  assert.ok(['m46-postgres', '127.0.0.1'].includes(owner.hostname));
  assert.equal(owner.pathname, '/stdu_m46_isolated');
  assert.equal(owner.username, 'postgres');
  assert.match(owner.password, /^[A-Za-z0-9_-]{40,64}$/);
  assert.ok(!owner.search && !owner.hash);
  await import('./m46-init.mjs');
  assert.ok(process.exitCode === undefined || process.exitCode === 0);
  const api = resolve(process.cwd(), 'apps/api');
  const require = createRequire(resolve(api, 'package.json'));
  const { Client } = require('pg');
  client = new Client({
    connectionString: owner.href,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  await client.connect();
  const fresh =
    await client.query(`SELECT current_user='postgres' AND session_user='postgres'
    AND current_database()='stdu_m46_isolated' AND to_regclass('m46.technical_event') IS NOT NULL
    AND to_regclass('m46.technical_handoff') IS NULL AND to_regclass('m46.pdf_dry_corpus') IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.inquiry_source_document)
    AND NOT EXISTS(SELECT 1 FROM m46.extraction_run)
    AND NOT EXISTS(SELECT 1 FROM m46.technical_revision) AS ok`);
  assert.equal(fresh.rows[0]?.ok, true);
  await client.query("SET stdu.m46_isolated='reviewed-synthetic'");
  await client.query(
    await readFile(
      resolve(api, 'prisma/m46-isolated/07-technical-handoff.sql'),
      'utf8',
    ),
  );
  const empty =
    await client.query(`SELECT NOT EXISTS(SELECT 1 FROM m46.technical_handoff)
    AND NOT has_table_privilege('stdu_runtime','m46.technical_handoff','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND has_function_privilege('stdu_runtime','m46.issue_handoff(uuid,uuid,int,uuid,uuid,uuid,int,jsonb)','EXECUTE')
    AND has_function_privilege('stdu_runtime','m46.read_handoff(uuid,uuid,int,uuid,uuid)','EXECUTE') AS ok`);
  assert.equal(empty.rows[0]?.ok, true);
  console.log(
    'PASS isolated technical-only handoff schema, no receipt or direct runtime access',
  );
} catch (error) {
  console.error(
    'M46 technical handoff setup refused:',
    error?.code ?? error?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
