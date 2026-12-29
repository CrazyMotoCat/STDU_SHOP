// Separate 09 installation on a fresh isolated database; no normal migrations,
// no dry receipt, no handoff. The unchanged 08 initializer remains authority.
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
    'M46_PDF_PROCESSOR_DATABASE_URL',
    'M46_PDF_EXTRACT_PROOF_OWNER_URL',
  ])
    assert.equal(env[key], undefined);
  assert.ok(!Object.keys(env).some((key) => /^PG[A-Z0-9_]+$/.test(key)));
  const owner = new URL(env.MIGRATION_DATABASE_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(owner.protocol));
  assert.ok(['m46-postgres', '127.0.0.1'].includes(owner.hostname));
  assert.equal(owner.pathname, '/stdu_m46_isolated');
  assert.equal(owner.username, 'postgres');
  assert.ok(!owner.search && !owner.hash);
  const secrets = [
    owner.password,
    ...[
      'STDU_RUNTIME_PASSWORD',
      'M46_SCANNER_PASSWORD',
      'M46_VERIFIER_PASSWORD',
      'M46_PROCESSOR_PASSWORD',
      'M46_ENGINEER_PASSWORD',
      'M46_PDF_POS_RAW_PASSWORD',
      'M46_PDF_POS_VERIFIER_PASSWORD',
      'M46_PDF_POS_MONITOR_PASSWORD',
      'M46_PDF_PROCESSOR_PASSWORD',
    ].map((key) => env[key] ?? ''),
  ];
  assert.ok(secrets.every((v) => /^[A-Za-z0-9_-]{40,64}$/.test(v)));
  assert.equal(new Set(secrets).size, secrets.length);
  await import('./m46-pdf-positive-init.mjs');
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
  await client.query(
    await readFile(
      resolve(api, 'prisma/m46-isolated/09-pdf-extraction.sql'),
      'utf8',
    ),
  );
  await client.query('BEGIN');
  const {
    rows: [q],
  } = await client.query(
    "SELECT format('CREATE ROLE stdu_m46_pdf_processor_test LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text) AS ddl",
    [env.M46_PDF_PROCESSOR_PASSWORD],
  );
  await client.query(q.ddl);
  await client.query(
    'GRANT stdu_m46_pdf_processor TO stdu_m46_pdf_processor_test WITH INHERIT TRUE, SET FALSE',
  );
  const roles =
    await client.query(`SELECT current_database()='stdu_m46_isolated'
    AND pg_has_role('stdu_m46_pdf_processor_test','stdu_m46_pdf_processor','USAGE') AND NOT pg_has_role('stdu_m46_pdf_processor_test','stdu_m46_pdf_processor','SET')
    AND NOT pg_has_role('stdu_m46_pdf_processor_test','stdu_m46_processor','MEMBER') AND NOT pg_has_role('stdu_m46_pdf_processor_test','stdu_scan_worker','MEMBER')
    AND NOT pg_has_role('stdu_m46_pdf_processor_test','stdu_m46_pdf_positive_raw','MEMBER') AND NOT pg_has_role('stdu_m46_pdf_processor_test','stdu_m46_pdf_positive_verifier','MEMBER')
    AND has_function_privilege('stdu_m46_pdf_processor_test','m46.pdf_step_extraction(uuid,bytea,text,uuid)','EXECUTE')
    AND NOT has_function_privilege('stdu_runtime','m46.pdf_step_extraction(uuid,bytea,text,uuid)','EXECUTE')
    AND NOT has_function_privilege('stdu_m46_processor_test','m46.pdf_step_extraction(uuid,bytea,text,uuid)','EXECUTE')
    AND NOT has_table_privilege('stdu_m46_pdf_processor_test','m46.pdf_extraction_binding','SELECT,INSERT,UPDATE,DELETE') AS ok`);
  assert.equal(roles.rows[0]?.ok, true);
  const state = await client.query(
    `SELECT (SELECT count(*) FROM m46.pdf_extraction_binding)=0 AND (SELECT count(*) FROM m46.processing_grant)=0
   AND (SELECT count(*) FROM m46.extraction_run)=0 AND (SELECT count(*) FROM m46.pdf_positive_receipt)=0
   AND (SELECT count(*) FROM m46.pdf_positive_corpus WHERE enabled)=$1::int AS ok`,
    [env.M46_PDF_POSITIVE_CONTRACT_TEST ? 0 : 2],
  );
  assert.equal(state.rows[0]?.ok, true);
  await client.query('COMMIT');
  console.log(
    'PASS isolated 09 sealed PDF extraction schema, exact processor role and empty immutable history',
  );
} catch (error) {
  console.error(
    'M46 PDF extraction setup refused:',
    error?.code ?? error?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client?.end();
}
