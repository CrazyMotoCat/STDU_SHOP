// Separate disposable XLSX DB-bound dry trial only. This wrapper uses the
// unchanged CSV initializer for 01–05, then installs 11 and dedicated LOGINs.
// A real XLSX observation must NEVER be written into a controlled probe DB.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { csv, warningCsv, unsupportedCsv } from './m46-synthetic.mjs';

const dry = process.env.M46_XLSX_DB_DRY;
const controlled = process.env.M46_XLSX_DB_CONTRACT_TEST;
const roles = [
  ['stdu_m46_xlsx_scan_test', 'stdu_m46_xlsx_dry_raw', 'M46_XLSX_RAW_PASSWORD'],
  [
    'stdu_m46_xlsx_verifier_test',
    'stdu_m46_xlsx_dry_verifier',
    'M46_XLSX_DB_VERIFIER_PASSWORD',
  ],
  [
    'stdu_m46_xlsx_monitor_test',
    'stdu_m46_xlsx_dry_monitor',
    'M46_XLSX_MONITOR_PASSWORD',
  ],
];
const profile = 'XLSX-TEXT-1-LITERAL-1';
const run = process.env.M46_XLSX_RUN_ID;
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fixtures = [
  {
    fixture_id: 'e2e07-store',
    sha: '960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d',
    size_bytes: 4073,
    members: 6,
    occurrences: 32,
    literal_bytes: 183,
    enabled: false,
    generation: 1,
  },
  {
    fixture_id: 'e2e07-deflate',
    sha: '6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258',
    size_bytes: 2209,
    members: 7,
    occurrences: 32,
    literal_bytes: 183,
    enabled: false,
    generation: 1,
  },
  {
    fixture_id: 'av-control',
    sha: 'e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f',
    size_bytes: 2280,
    members: 7,
    occurrences: 32,
    literal_bytes: 239,
    enabled: false,
    generation: 1,
  },
];
const baseline = [
  [csv, 'CSV-ASCII-1'],
  [warningCsv, 'CSV-ASCII-1'],
  [unsupportedCsv, 'NEGATIVE-SCAN-1'],
].map(([bytes, profile]) => ({
  sha: createHash('sha256').update(bytes).digest('hex'),
  size_bytes: bytes.byteLength,
  profile,
  enabled: true,
  generation: 1,
}));
const baselineOrder = (rows) => rows.sort((a, b) => a.sha.localeCompare(b.sha));
const legacyRows = async (client) =>
  (
    await client.query(
      "SELECT encode(sha,'hex') AS sha,size_bytes::int,profile,enabled,generation::int FROM m46.fixture_corpus",
    )
  ).rows;
// These are independently sealed expected metadata hashes, not runtime parser
// output. Confirm every seeded member/occurrence and pinned source digest before
// enabling either corpus. Raw lexical values are never reconstructed in SQL.
const hashes = {
  'e2e07-store': [
    '488aecfe1ac3cb8e639de51a90b8b9a5e3eeb8591b81f6b7f779411b5d221f2d',
    '595cd4c98436b69d175ad1849c80ca7fc080689fa63b0915fb3c0786c884d309',
    '72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5',
    '49395d71f336428ca9dff0f4f75792723fc0a2ae4178af49e3187b33b486a7df',
  ],
  'e2e07-deflate': [
    '0c50307c85c8cbf2c6cb4b568830790deda04bab79939ae78dc1b28db80c9af2',
    'dac04ef30127b686e09703bc6865cac161de7db39db54c1134beff19a37e7640',
    'd614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6',
    '0e75ec040bf6371e313dab765ce26d4aa5c3d6a6ce037d8773d90b9599bf7371',
  ],
  'av-control': [
    'e0f8fcd6992406e8bf04533175fd9c3426b01a966c6c15e13d73e88c88f7eae2',
    '4357a0f4eafacdded81d081fcc7c7168115e90db0b6816bee9fa44b3bbdcd543',
    '4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6',
    '82662acfeee9e664f4bfe7eceacfc1cea8b2205e9f6b882b0f5868bd65dc7e81',
  ],
};
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v !== null && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    );
  if (typeof v === 'number') assert.ok(Number.isSafeInteger(v));
  return JSON.stringify(v);
}
const digest = (value) =>
  createHash('sha256').update(canonical(value), 'ascii').digest('hex');
let client;
try {
  // Refuse unreviewed deployment/configuration before the first DB operation.
  assert.equal(process.env.APP_ENV, 'development');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.M46_ISOLATED_SCAN, 'v1');
  assert.equal(dry, 'synthetic-observation-only');
  assert.match(run ?? '', uuid);
  assert.ok(!Object.keys(process.env).some((k) => /^PG[A-Z0-9_]+$/.test(k)));
  assert.ok(controlled === undefined || controlled === 'controlled-db-only');
  for (const key of [
    'M46_XLSX_RAW_DATABASE_URL',
    'M46_XLSX_DB_VERIFIER_DATABASE_URL',
    'M46_XLSX_MONITOR_DATABASE_URL',
    'M46_XLSX_PROOF_OWNER_URL',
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
    AND to_regclass('m46.xlsx_dry_corpus') IS NULL
    AND to_regclass('m46.pdf_dry_corpus') IS NULL
    AND to_regclass('m46.pdf_positive_corpus') IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.inquiry)
    AND NOT EXISTS(SELECT 1 FROM public.inquiry_upload_intent)
    AND NOT EXISTS(SELECT 1 FROM public.inquiry_source_document_scan_job)
    AND NOT EXISTS(SELECT 1 FROM public.inquiry_source_document)
    AND NOT EXISTS(SELECT 1 FROM m46.extraction_run)
    AND NOT EXISTS(SELECT 1 FROM m46.profile_proof)
    AND NOT EXISTS(SELECT 1 FROM m46.processing_grant) AS ok`);
  assert.equal(fresh.rows[0]?.ok, true, 'only a fresh isolated database');
  assert.deepEqual(
    baselineOrder(await legacyRows(client)),
    baselineOrder([...baseline]),
  );
  await client.query("SET stdu.m46_isolated='reviewed-synthetic'");
  await client.query(
    await readFile(
      resolve(api, 'prisma/m46-isolated/11-xlsx-literal-db-dry.sql'),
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
      `GRANT ${group} TO ${login} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
    );
  }
  await client.query(`GRANT stdu_scan_worker TO stdu_m46_xlsx_scan_test
    WITH INHERIT FALSE, SET FALSE, ADMIN FALSE`);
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
    login: 'stdu_m46_xlsx_scan_test',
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
    pg_has_role('stdu_m46_xlsx_scan_test','stdu_scan_worker','MEMBER')
    AND NOT pg_has_role('stdu_m46_xlsx_scan_test','stdu_scan_worker','USAGE')
    AND NOT pg_has_role('stdu_m46_xlsx_scan_test','stdu_scan_worker','SET')
    AND NOT has_function_privilege('stdu_m46_xlsx_scan_test','public.inquiry_scan_claim(bytea,uuid)','EXECUTE')
    AND NOT has_function_privilege('stdu_m46_xlsx_scan_test','m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)','EXECUTE')
    AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])
      AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) AS ok`,
    [roles.map(([login]) => login)],
  );
  assert.equal(roleBoundary.rows[0]?.ok, true);

  const exactFixtures = (
    await client.query(`SELECT fixture_id,encode(sha,'hex') AS sha,size_bytes::int,members,occurrences,literal_bytes,enabled,generation::int
    FROM m46.xlsx_dry_corpus ORDER BY size_bytes DESC`)
  ).rows;
  assert.deepEqual(
    exactFixtures.sort((a, b) => a.fixture_id.localeCompare(b.fixture_id)),
    [...fixtures].sort((a, b) => a.fixture_id.localeCompare(b.fixture_id)),
  );
  const seed = await client.query(`SELECT
       (SELECT count(*) FROM m46.xlsx_dry_expected_member)::int AS members,
       (SELECT count(*) FROM m46.xlsx_dry_expected_occurrence)::int AS occurrences`);
  assert.deepEqual(seed.rows, [{ members: 20, occurrences: 96 }]);
  const additions = fixtures.map(({ sha, size_bytes }) => ({
    sha,
    size_bytes,
    profile: 'NEGATIVE-SCAN-1',
    enabled: false,
    generation: 1,
  }));
  assert.deepEqual(
    baselineOrder(await legacyRows(client)),
    baselineOrder([...baseline, ...additions]),
  );
  for (const f of fixtures) {
    const { rows } = await client.query(
      `SELECT encode(manifest_sha,'hex') AS manifest,
      encode(projection_sha,'hex') AS projection,encode(occurrence_inventory_sha,'hex') AS inventory,
      (SELECT jsonb_agg(metadata ORDER BY index) FROM m46.xlsx_dry_expected_member WHERE fixture_id=c.fixture_id) AS members,
      (SELECT jsonb_agg(metadata ORDER BY ordinal) FROM m46.xlsx_dry_expected_occurrence WHERE fixture_id=c.fixture_id) AS occurrences
      FROM m46.xlsx_dry_corpus c WHERE fixture_id=$1`,
      [f.fixture_id],
    );
    assert.equal(rows.length, 1);
    const x = rows[0];
    assert.equal(x.members.length, f.members);
    assert.equal(x.occurrences.length, f.occurrences);
    const [manifest, projection, inventory, memberInventory] =
      hashes[f.fixture_id];
    assert.deepEqual(
      [x.manifest, x.projection, x.inventory],
      [manifest, projection, inventory],
    );
    assert.equal(digest(x.members), memberInventory);
    assert.equal(digest(x.occurrences), inventory);
  }
  const identity = await client.query(
    `INSERT INTO m46.xlsx_dry_installation(installation_run,mode)
    VALUES($1::uuid,$2) RETURNING installation_run::text,mode,profile,schema`,
    [run, controlled === undefined ? 'GENUINE' : 'CONTROLLED'],
  );
  assert.deepEqual(identity.rows, [
    {
      installation_run: run,
      mode: controlled === undefined ? 'GENUINE' : 'CONTROLLED',
      profile,
      schema: 'm46-xlsx-literal-db-dry-installation-v1',
    },
  ]);
  // The disabled schema/identity is made visible before checking actual
  // separate TCP logins. No worker/API has started; failure leaves all six
  // new rows disabled. Only the disposable owner can reach the activation
  // transaction below, after every role independently proves its exact scope.
  await client.query('COMMIT');
  const grouped = [
    [
      'm46.xlsx_dry_claim(uuid,bytea,uuid)',
      'm46.xlsx_dry_record_raw(text)',
      'm46.xlsx_dry_close(uuid,integer,bytea,uuid)',
    ],
    [
      'm46.xlsx_dry_snapshot(uuid)',
      'm46.xlsx_dry_record_verifier(text,bigint)',
    ],
    [
      'm46.xlsx_dry_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)',
    ],
  ];
  const deniedFunctions = [
    'public.inquiry_scan_claim(bytea,uuid)',
    'public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)',
    'public.inquiry_scan_read_authorized(uuid,integer,bytea)',
    'm46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)',
    'm46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)',
  ];
  const privateTables = [
    'installation',
    'corpus',
    'expected_member',
    'expected_occurrence',
    'health',
    'claim_binding',
    'challenge',
    'raw_evidence',
    'verifier_evidence',
    'receipt',
  ].map((x) => 'm46.xlsx_dry_' + x);
  for (const [index, [login, group, passwordKey]] of roles.entries()) {
    const roleUrl = new URL(owner.href);
    roleUrl.username = login;
    roleUrl.password = process.env[passwordKey];
    const roleClient = new Client({
      connectionString: roleUrl.href,
      connectionTimeoutMillis: 2500,
      query_timeout: 4500,
      options: [
        '-c lock_timeout=1500',
        '-c statement_timeout=3500',
        '-c transaction_timeout=5000',
        '-c idle_in_transaction_session_timeout=1000',
      ].join(' '),
      application_name: 'm46_xlsx_dry_activation_preflight',
    });
    try {
      await roleClient.connect();
      const session = await roleClient.query(
        `SELECT current_database() AS database,session_user::text AS login,current_user::text AS principal,
          pg_has_role(session_user,$1,'USAGE') AS usage,pg_has_role(session_user,$1,'SET') AS can_set`,
        [group],
      );
      assert.deepEqual(session.rows, [
        {
          database: 'stdu_m46_isolated',
          login,
          principal: login,
          usage: true,
          can_set: false,
        },
      ]);
      assert.deepEqual(
        (await roleClient.query('SELECT * FROM m46.xlsx_dry_identity()')).rows,
        identity.rows,
      );
      const oldRole = await roleClient.query(
        `SELECT pg_has_role(session_user,'stdu_scan_worker','MEMBER') AS member,
          pg_has_role(session_user,'stdu_scan_worker','USAGE') AS usage,
          pg_has_role(session_user,'stdu_scan_worker','SET') AS can_set`,
      );
      assert.deepEqual(oldRole.rows, [
        { member: index === 0, usage: false, can_set: false },
      ]);
      for (const [family, functions] of grouped.entries())
        for (const fn of functions) {
          const result = await roleClient.query(
            "SELECT has_function_privilege(session_user,$1,'EXECUTE') AS ok",
            [fn],
          );
          assert.equal(result.rows[0].ok, index === family);
        }
      for (const fn of deniedFunctions) {
        const result = await roleClient.query(
          "SELECT has_function_privilege(session_user,$1,'EXECUTE') AS ok",
          [fn],
        );
        assert.equal(result.rows[0].ok, false);
      }
      for (const table of privateTables) {
        const result = await roleClient.query(
          "SELECT has_table_privilege(session_user,$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS ok",
          [table],
        );
        assert.equal(result.rows[0].ok, false);
      }
      for (const forbidden of [
        'SELECT 1 FROM m46.xlsx_dry_receipt',
        'UPDATE m46.xlsx_dry_receipt SET receipt=receipt WHERE false',
        'SET ROLE stdu_scan_worker',
        'SET ROLE stdu_m46_xlsx_dry_owner',
        'SELECT * FROM public.inquiry_scan_claim(NULL::bytea,NULL::uuid)',
      ])
        await assert.rejects(roleClient.query(forbidden), { code: '42501' });
    } finally {
      await roleClient.end().catch(() => {});
    }
  }
  await client.query('BEGIN');
  assert.deepEqual(
    (
      await client.query(
        'SELECT installation_run::text,mode,profile,schema FROM m46.xlsx_dry_installation WHERE singleton',
      )
    ).rows,
    identity.rows,
  );
  assert.deepEqual(
    baselineOrder(await legacyRows(client)),
    baselineOrder([...baseline, ...additions]),
  );
  assert.equal(
    (
      await client.query(
        'SELECT count(*)::int AS n FROM m46.xlsx_dry_corpus WHERE NOT enabled AND generation=1',
      )
    ).rows[0].n,
    3,
  );
  // New identities only; do not touch the previous CSV-only corpus.
  // Both modes have the exact same initialized tuples and independent mode marker.
  const legacy =
    await client.query(`UPDATE m46.fixture_corpus n SET enabled=true
    FROM m46.xlsx_dry_corpus x WHERE (n.sha,n.size_bytes)=(x.sha,x.size_bytes)
    AND n.profile='NEGATIVE-SCAN-1' AND NOT n.enabled AND NOT x.enabled`);
  assert.equal(legacy.rowCount, 3);
  assert.equal(
    (
      await client.query(
        'UPDATE m46.xlsx_dry_corpus SET enabled=true WHERE NOT enabled',
      )
    ).rowCount,
    3,
  );
  assert.deepEqual(
    baselineOrder(await legacyRows(client)),
    baselineOrder([
      ...baseline,
      ...additions.map((x) => ({ ...x, enabled: true, generation: 2 })),
    ]),
  );
  assert.equal(
    (
      await client.query(
        'SELECT count(*)::int AS n FROM m46.xlsx_dry_corpus WHERE enabled AND generation=2',
      )
    ).rows[0].n,
    3,
  );
  await client.query('COMMIT');
  console.log(
    'PASS isolated XLSX DB dry schema, mode marker and three sealed negative fixtures; no processing authority',
  );
} catch (error) {
  // No assertion values, SQL statements, secrets or DB details in CI output.
  console.error(
    'M46 XLSX DB dry setup refused:',
    error?.code ?? error?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
