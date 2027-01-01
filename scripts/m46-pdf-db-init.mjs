// Separate disposable PDF DB-bound dry trial only. This wrapper uses the
// unchanged CSV initializer for 01–05, then installs 06 and dedicated LOGINs.
// A real PDF observation must NEVER be written into a controlled probe DB.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const dry = process.env.M46_PDF_DB_DRY;
const controlled = process.env.M46_PDF_DB_CONTRACT_TEST;
const roles = [
  ['stdu_m46_pdf_scan_test', 'stdu_m46_pdf_dry_raw', 'M46_PDF_RAW_PASSWORD'],
  [
    'stdu_m46_pdf_verifier_test',
    'stdu_m46_pdf_dry_verifier',
    'M46_PDF_DB_VERIFIER_PASSWORD',
  ],
  [
    'stdu_m46_pdf_monitor_test',
    'stdu_m46_pdf_dry_monitor',
    'M46_PDF_MONITOR_PASSWORD',
  ],
];
const fixtures = [
  {
    fixture_id: 'pdf-text-1-two-pages-v1',
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
    size_bytes: 967,
    pages: 2,
    streams: 2,
    enabled: false,
  },
  {
    fixture_id: 'pdf-text-1-sixteen-pages-v1',
    sha: '4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50',
    size_bytes: 8351,
    pages: 16,
    streams: 32,
    enabled: false,
  },
];
let client;
try {
  // Refuse unreviewed deployment/configuration before the first DB operation.
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(dry, 'synthetic-observation-only');
  assert.ok(controlled === undefined || controlled === 'controlled-db-only');
  for (const key of [
    'M46_PDF_RAW_DATABASE_URL',
    'M46_PDF_DB_VERIFIER_DATABASE_URL',
    'M46_PDF_MONITOR_DATABASE_URL',
    'M46_PDF_PROOF_OWNER_URL',
  ])
    assert.equal(process.env[key], undefined);
  const owner = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(owner.protocol));
  assert.ok(['m46-postgres', '127.0.0.1'].includes(owner.hostname));
  assert.equal(owner.pathname, '/stdu_m46_isolated');
  assert.equal(owner.username, 'postgres');
  assert.ok(!owner.search && !owner.hash);
  const keys = [
    'STDU_RUNTIME_PASSWORD',
    'M46_SCANNER_PASSWORD',
    'M46_VERIFIER_PASSWORD',
    'M46_PROCESSOR_PASSWORD',
    'M46_ENGINEER_PASSWORD',
    ...roles.map(([, , key]) => key),
  ];
  const secrets = [
    owner.password,
    ...keys.map((key) => process.env[key] ?? ''),
  ];
  for (const secret of secrets) assert.match(secret, /^[A-Za-z0-9_-]{40,64}$/);
  assert.equal(new Set(secrets).size, secrets.length);

  // Original initializer refuses nonempty DBs. It owns 01–05; do not broaden
  // old CSV/engineering deployment or modify the normal Prisma migrations.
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
    AND to_regclass('m46.pdf_dry_corpus') IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.inquiry_source_document)
    AND NOT EXISTS(SELECT 1 FROM m46.extraction_run)
    AND NOT EXISTS(SELECT 1 FROM m46.profile_proof)
    AND NOT EXISTS(SELECT 1 FROM m46.processing_grant) AS ok`);
  assert.equal(fresh.rows[0]?.ok, true, 'only a fresh isolated database');
  await client.query("SET stdu.m46_isolated='reviewed-synthetic'");
  await client.query(
    await readFile(
      resolve(api, 'prisma/m46-isolated/06-pdf-dry-proof.sql'),
      'utf8',
    ),
  );
  await client.query('BEGIN');
  for (const [login, group, key] of roles) {
    const {
      rows: [q],
    } = await client.query(
      "SELECT format('CREATE ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text,$2::text) AS ddl",
      [login, process.env[key]],
    );
    await client.query(q.ddl);
    // Fixed identifiers, no runtime input. Only the exact dedicated capability.
    await client.query(
      `GRANT ${group} TO ${login} WITH INHERIT TRUE, SET FALSE`,
    );
  }
  await client.query(`GRANT stdu_scan_worker TO stdu_m46_pdf_scan_test
    WITH INHERIT FALSE, SET FALSE`);
  const memberships = await client.query(
    `SELECT principal.rolname AS login, group_role.rolname AS role,
    m.inherit_option AS inherit, m.set_option AS can_set, m.admin_option AS admin
    FROM pg_auth_members m JOIN pg_roles principal ON principal.oid=m.member
    JOIN pg_roles group_role ON group_role.oid=m.roleid
    WHERE principal.rolname=ANY($1::text[]) ORDER BY login,role`,
    [roles.map(([login]) => login)],
  );
  const expectedMemberships = roles.map(([login, role]) => ({
    login,
    role,
    inherit: true,
    can_set: false,
    admin: false,
  }));
  expectedMemberships.push({
    login: 'stdu_m46_pdf_scan_test',
    role: 'stdu_scan_worker',
    inherit: false,
    can_set: false,
    admin: false,
  });
  expectedMemberships.sort((a, b) =>
    (a.login + '/' + a.role).localeCompare(b.login + '/' + b.role),
  );
  assert.deepEqual(memberships.rows, expectedMemberships);
  const roleBoundary = await client.query(
    `SELECT
    pg_has_role('stdu_m46_pdf_scan_test','stdu_scan_worker','MEMBER')
    AND NOT pg_has_role('stdu_m46_pdf_scan_test','stdu_scan_worker','USAGE')
    AND NOT pg_has_role('stdu_m46_pdf_scan_test','stdu_scan_worker','SET')
    AND NOT has_function_privilege('stdu_m46_pdf_scan_test','public.inquiry_scan_claim(bytea,uuid)','EXECUTE')
    AND NOT has_function_privilege('stdu_m46_pdf_scan_test','m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)','EXECUTE')
    AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])
      AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) AS ok`,
    [roles.map(([login]) => login)],
  );
  assert.equal(roleBoundary.rows[0]?.ok, true);

  const existing =
    await client.query(`SELECT fixture_id,encode(sha,'hex') AS sha,size_bytes::int,pages,streams,enabled
    FROM m46.pdf_dry_corpus ORDER BY pages`);
  assert.deepEqual(existing.rows, fixtures);
  const members = await client.query(`SELECT fixture_id,count(*)::int AS members
    FROM m46.pdf_dry_expected_stream GROUP BY fixture_id ORDER BY members`);
  assert.deepEqual(
    members.rows,
    fixtures.map((f) => ({
      fixture_id: f.fixture_id,
      members: f.streams,
    })),
  );
  assert.equal(
    (
      await client.query(`SELECT count(*)::int AS count FROM m46.fixture_corpus n
    JOIN m46.pdf_dry_corpus d USING(sha,size_bytes)`)
    ).rows[0].count,
    0,
  );
  if (controlled === undefined) {
    // Exactly the two sealed generated recipes. The old NEGATIVE-SCAN-1 corpus
    // permits fenced raw testing only; no CSV or positive authority is added.
    const negative =
      await client.query(`INSERT INTO m46.fixture_corpus(sha,size_bytes,profile,enabled)
      SELECT sha,size_bytes,'NEGATIVE-SCAN-1',true FROM m46.pdf_dry_corpus WHERE NOT enabled`);
    assert.equal(negative.rowCount, 2);
    assert.equal(
      (
        await client.query(
          'UPDATE m46.pdf_dry_corpus SET enabled=true WHERE NOT enabled',
        )
      ).rowCount,
      2,
    );
  }
  await client.query('COMMIT');
  console.log(
    controlled === undefined
      ? 'PASS isolated PDF DB dry schema, disjoint login and two sealed negative fixtures; no processing authority'
      : 'PASS separate controlled PDF DB dry schema and disjoint logins; fixtures remain disabled',
  );
} catch (error) {
  // No assertion values, SQL statements, secrets or DB details in CI output.
  console.error(
    'M46 PDF DB dry setup refused:',
    error?.code ?? error?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
