// Fresh independent 01–05 +08+09+10 only, never normal Prisma or 06/07.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

let client;
try {
  const env = process.env;
  assert.equal(env.APP_ENV, 'development');
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(env.M46_PDF_POSITIVE, 'sealed-synthetic-v1');
  assert.equal(env.M46_PDF_EXTRACTION, 'sealed-synthetic-v1');
  assert.equal(env.M46_PDF_TECHNICAL, 'sealed-synthetic-v1');
  assert.ok(
    [undefined, 'controlled-db-only'].includes(
      env.M46_PDF_POSITIVE_CONTRACT_TEST,
    ),
  );
  for (const key of [
    'M46_PDF_DB_DRY',
    'M46_PDF_DB_CONTRACT_TEST',
    'M46_HANDOFF_ISOLATED',
    'M46_FINAL_ISOLATED',
    'M46_PDF_TECHNICAL_PROOF_OWNER_URL',
  ])
    assert.equal(env[key], undefined);
  assert.ok(!Object.keys(env).some((key) => /^PG[A-Z0-9_]+$/.test(key)));
  const owner = new URL(env.MIGRATION_DATABASE_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(owner.protocol));
  assert.ok(['m46-postgres', '127.0.0.1'].includes(owner.hostname));
  assert.equal(owner.pathname, '/stdu_m46_isolated');
  assert.equal(owner.username, 'postgres');
  assert.ok(!owner.search && !owner.hash && owner.password);
  await import('./m46-pdf-extraction-init.mjs');
  assert.ok(process.exitCode === undefined || process.exitCode === 0);
  const api = resolve(process.cwd(), 'apps/api');
  const require = createRequire(resolve(api, 'package.json'));
  const { Client } = require('pg');
  client = new Client({
    connectionString: owner.href,
    connectionTimeoutMillis: 5000,
    statement_timeout: 20000,
  });
  await client.connect();
  await client.query("SET stdu.m46_isolated='reviewed-synthetic'");
  await client.query("SET stdu.m46_pdf_positive='sealed-synthetic-v1'");
  await client.query("SET stdu.m46_pdf_extraction='sealed-synthetic-v1'");
  await client.query("SET stdu.m46_pdf_technical='sealed-synthetic-v1'");
  await client.query(
    await readFile(
      resolve(api, 'prisma/m46-isolated/10-pdf-technical-workflow.sql'),
      'utf8',
    ),
  );
  const result = await client.query(`SELECT
   (SELECT count(*) FROM m46.pdf_technical_handoff)=0 AND (SELECT count(*) FROM m46.extraction_run)=0
   AND to_regclass('m46.technical_handoff') IS NULL AND to_regclass('m46.pdf_dry_corpus') IS NULL
   AND has_function_privilege('stdu_m46_pdf_processing_owner','m46.pdf_retained_source(uuid,uuid,uuid,int)','EXECUTE')
   AND has_function_privilege('stdu_m46_persistence_owner','m46.pdf_retained_extraction_ok(uuid,uuid)','EXECUTE')
   AND NOT has_function_privilege('stdu_runtime','m46.pdf_retained_extraction_ok(uuid,uuid)','EXECUTE')
   AND NOT has_function_privilege('stdu_m46_pdf_processor_test','m46.pdf_retained_source(uuid,uuid,uuid,int)','EXECUTE')
   AND NOT has_table_privilege('stdu_runtime','m46.pdf_technical_handoff','SELECT,INSERT,UPDATE,DELETE')
   AND has_function_privilege('stdu_runtime','m46.pdf_issue_handoff(uuid,uuid,int,uuid,uuid,uuid,int,jsonb)','EXECUTE') AS ok`);
  assert.equal(result.rows[0]?.ok, true);
  console.log(
    'PASS isolated 10 retained PDF technical workflow schema and exact restricted roles',
  );
} catch (error) {
  console.error(
    'M46 PDF technical setup refused:',
    error?.code ?? error?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client?.end();
}
