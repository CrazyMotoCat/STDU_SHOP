// Runs only in the isolated migration container, never in the app or scanner.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  csv,
  engineerEmail,
  engineerId,
  otherEmail,
  unsupportedCsv,
  warningCsv,
  readDeniedEmail,
  catalogAdminEmail,
  specReaderEmail,
  assignedReaderEmail,
  noApproveEmail,
} from './m46-synthetic.mjs';

const root = process.cwd();
const api = resolve(root, 'apps/api');
const require = createRequire(resolve(api, 'package.json'));
const { Client } = require('pg');
const { IdentityCrypto } = await import(
  pathToFileURL(resolve(api, 'dist/identity/crypto.js'))
);
const owner = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
assert.ok(['m46-postgres', '127.0.0.1'].includes(owner.hostname));
assert.equal(owner.pathname, '/stdu_m46_isolated');
assert.equal(owner.username, 'postgres');
assert.ok(owner.password && !owner.search && !owner.hash);
const client = new Client({
  connectionString: owner.href,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
});
try {
  await client.connect();
  const pre = await client.query(
    "SELECT current_user='postgres' AND current_database()='stdu_m46_isolated' AND to_regclass('public.staff_user') IS NULL AS ok",
  );
  assert.equal(
    pre.rows[0]?.ok,
    true,
    'only a new empty isolated database may be initialized',
  );
  // The caller supplies only a sealed network or a freshly created native PGDATA.
  const { prepareNetworkFixtureRole, prepareNativeFixtureRole } = await import(
    pathToFileURL(resolve(api, 'scripts/fixture-role.mjs'))
  );
  if (owner.hostname === 'm46-postgres')
    await prepareNetworkFixtureRole(
      owner.href,
      process.env.STDU_RUNTIME_PASSWORD,
    );
  else
    await prepareNativeFixtureRole(
      process.env.M46_NATIVE_OWNED_PGDATA,
      owner.href,
      process.env.STDU_RUNTIME_PASSWORD,
    );

  execFileSync(
    process.execPath,
    ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
    {
      cwd: api,
      stdio: 'inherit',
      timeout: 150000,
    },
  );
  await client.query("SET stdu.m46_isolated='reviewed-synthetic'");
  for (const file of [
    '01-local-scanner.sql',
    '02-admission.sql',
    '03-specification-persistence.sql',
    '04-specification-api-match.sql',
    '05-engineering-review.sql',
  ]) {
    await client.query(
      await readFile(resolve(api, 'prisma/m46-isolated', file), 'utf8'),
    );
  }
  // Keep the database's non-UTC role default in this test: absolute instants
  // must not be reinterpreted as the session's local wall-clock timestamp.
  await client.query(
    "ALTER ROLE stdu_runtime IN DATABASE stdu_m46_isolated SET timezone TO 'Europe/Warsaw'",
  );
  await client.query('BEGIN');
  for (const [login, group, key] of [
    ['stdu_m46_processor_test', 'stdu_m46_processor', 'M46_PROCESSOR_PASSWORD'],
    ['stdu_m46_verifier_test', 'stdu_m46_verifier', 'M46_VERIFIER_PASSWORD'],
    ['stdu_m46_scan_test', 'stdu_scan_worker', 'M46_SCANNER_PASSWORD'],
  ]) {
    const secret = process.env[key] ?? '';
    assert.match(secret, /^[A-Za-z0-9_-]{40,64}$/);
    // format(%I,%L) quotes generated secrets inside PG; do not log returned DDL.
    const {
      rows: [q],
    } = await client.query(
      "SELECT format('CREATE ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text,$2::text) AS ddl",
      [login, secret],
    );
    await client.query(q.ddl);
    await client.query('GRANT ' + group + ' TO ' + login);
  }
  const permissions = [
    'inquiries.read_all',
    'inquiries.read_assigned',
    'inquiries.assign_manager',
    'inquiries.assign_engineer',
    'inquiries.documents.read',
    'inquiries.documents.download',
    'inquiries.transition',
    'specifications.process',
    'specifications.read',
    'specifications.review',
    'specifications.approve',
  ];
  const role = randomUUID();
  await client.query(
    "INSERT INTO role(id,code,name,state) VALUES($1,'m46-synthetic','M46 synthetic engineer','ACTIVE')",
    [role],
  );
  const ins = await client.query(
    'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
    [role, permissions],
  );
  assert.equal(ins.rowCount, permissions.length);
  const readDeniedRole = randomUUID();
  await client.query(
    "INSERT INTO role(id,code,name,state) VALUES($1,'m46-no-spec-read','M46 synthetic document reader','ACTIVE')",
    [readDeniedRole],
  );
  const readDeniedPermissions = [
    'inquiries.read_all',
    'inquiries.documents.read',
  ];
  assert.equal(
    (
      await client.query(
        'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
        [readDeniedRole, readDeniedPermissions],
      )
    ).rowCount,
    readDeniedPermissions.length,
  );
  // Catalogue identities must be created/edited/reviewed via real HTTP by an
  // independent synthetic catalogue operator, never directly published by SQL.
  const extraRoles = [];
  for (const [code, email, codes] of [
    [
      'm46-review-only',
      noApproveEmail,
      [
        'inquiries.read_assigned',
        'inquiries.documents.read',
        'specifications.read',
        'specifications.process',
        'specifications.review',
      ],
    ],
    [
      'm46-catalog-admin',
      catalogAdminEmail,
      [
        'catalog.references.read',
        'catalog.categories.write',
        'catalog.brands.write',
        'catalog.products.read',
        'catalog.products.write',
        'catalog.products.submit',
        'catalog.products.publish',
      ],
    ],
    [
      'm46-spec-reader',
      specReaderEmail,
      ['inquiries.read_all', 'inquiries.documents.read', 'specifications.read'],
    ],
    [
      'm46-assigned-reader',
      assignedReaderEmail,
      [
        'inquiries.read_assigned',
        'inquiries.documents.read',
        'specifications.read',
      ],
    ],
  ]) {
    assert.ok(
      Array.isArray(codes) &&
        codes.length > 0 &&
        codes.every((code) => typeof code === 'string'),
    );
    const id = randomUUID();
    await client.query(
      "INSERT INTO role(id,code,name,state) VALUES($1,$2,'M46 synthetic scoped role','ACTIVE')",
      [id, code],
    );
    assert.equal(
      (
        await client.query(
          'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
          [id, codes],
        )
      ).rowCount,
      codes.length,
    );
    extraRoles.push([randomUUID(), email, id]);
  }
  for (const [id, email, assignedRole] of [
    [engineerId, engineerEmail, role],
    [randomUUID(), otherEmail, role],
    [randomUUID(), readDeniedEmail, readDeniedRole],
    ...extraRoles,
  ]) {
    const ph = await new IdentityCrypto().hashPassword(
      process.env.M46_ENGINEER_PASSWORD,
      email,
    );
    await client.query(
      "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state) VALUES($1,$2,$2,'M46 synthetic engineer',$3,'ACTIVE')",
      [id, email, ph],
    );
    await client.query(
      'INSERT INTO user_role(staff_user_id,role_id) VALUES($1,$2)',
      [id, assignedRole],
    );
  }
  for (const positive of [csv, warningCsv]) {
    await client.query(
      "INSERT INTO m46.fixture_corpus(sha,size_bytes,profile,enabled) VALUES($1,$2,'CSV-ASCII-1',true)",
      [createHash('sha256').update(positive).digest(), positive.byteLength],
    );
  }
  await client.query(
    "INSERT INTO m46.fixture_corpus(sha,size_bytes,profile,enabled) VALUES($1,$2,'NEGATIVE-SCAN-1',true)",
    [
      createHash('sha256').update(unsupportedCsv).digest(),
      unsupportedCsv.byteLength,
    ],
  );
  await client.query('COMMIT');
  console.log(
    'PASS isolated clean Prisma deployment, versioned admission/persistence extensions and synthetic role/corpus setup',
  );
} catch (error) {
  // DDL, credentials, connection strings and SQL parameters must not reach CI logs.
  console.error(
    'M46 isolated setup failed:',
    error?.code ?? error?.name ?? 'SETUP_ERROR',
  );
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
