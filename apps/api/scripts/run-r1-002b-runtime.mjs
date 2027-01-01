import { prepareLeasedFixtureRole } from './fixture-role.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import { verifyR1002bCases } from './r1-002b-case-proof.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import {
  withOwnedContainers,
  workerLease,
  isolatedEnvironment,
  prepareToolConfigs,
  verifiedReceipt,
  runBoundedChild,
  linuxSupervisorPython,
} from './r1-002b-owned-containers.mjs';
import {
  assertContentPermissionCodes,
  assertContentPermissionRegistrationInDb,
  contentPermissionCodes,
} from './content-permission-migration-check.mjs';
import {
  assertCat03ContractCodes,
  assertCat03InactiveRuntimeGateInDb,
  assertCat03PermissionRegistrationInDb,
  cat03PermissionCodes,
} from './cat03-permission-migration-check.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const apiRoot = fileURLToPath(new URL('../', import.meta.url));
const scriptRoot = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const prismaCli = require.resolve('prisma/build/index.js');
const vitestPackage = require.resolve('vitest/package.json');
const vitestCli = resolve(dirname(vitestPackage), 'vitest.mjs');
// Namespace for the original per-workload database and fixture identifiers.
const suffix = randomUUID().slice(0, 8);
const isWorker = process.argv[2] === '--owned-workload';
const pgPassword = isWorker
  ? process.env.R1_002B_SYNTHETIC_PG_PASSWORD
  : randomBytes(32).toString('base64url');
if (!pgPassword || !/^[A-Za-z0-9_-]{43}$/.test(pgPassword))
  throw new Error('Missing isolated PostgreSQL fixture credential.');
delete process.env.R1_002B_SYNTHETIC_PG_PASSWORD;
let prismaConfig;
const runtimePassword = randomBytes(32).toString('base64url');
const migrationUrlBase = `postgresql://postgres:${encodeURIComponent(pgPassword)}@127.0.0.1:`;
const runtimeUrlBase = `postgresql://stdu_runtime:${encodeURIComponent(runtimePassword)}@127.0.0.1:`;
const r1_002Tables = [
  'staff_user',
  'role',
  'permission',
  'user_role',
  'role_permission',
  'staff_session',
  'audit_event',
  'seller_legal_entity',
  'file_object',
  'file_version',
  'file_link',
];
const r1_004Tables = [
  'brand',
  'category',
  'attribute_definition',
  'catalog_product',
  'catalog_product_revision',
  'product_attribute_value',
  'product_media',
  'product_document_version',
  'product_relation',
];
const r1_006Tables = [
  'catalog_import_run',
  'catalog_import_row',
  'catalog_import_decision',
];
const r1_007Tables = [
  'supplier',
  'supplier_revision',
  'supplier_offer',
  'supplier_offer_revision',
  'product_match_proposal',
  'supplier_command_idempotency',
];
const r1_010Tables = [
  'inquiry',
  'inquiry_line',
  'inquiry_comment',
  'inquiry_upload_intent',
  'inquiry_source_document',
  'inquiry_command_idempotency',
];
const r1_002Permissions = [
  'staff.users.read',
  'staff.users.create',
  'staff.users.status.write',
  'staff.sessions.revoke',
  'staff.roles.read',
  'staff.roles.write',
  'staff.roles.permissions.write',
  'staff.roles.assign',
  'sellers.read',
  'sellers.write',
  'audit.read',
  'files.metadata.read',
];
const r1_004Permissions = [
  'catalog.references.read',
  'catalog.products.read',
  'catalog.products.write',
  'catalog.products.submit',
  'catalog.products.publish',
  'catalog.products.archive',
  'catalog.categories.write',
  'catalog.brands.write',
  'catalog.attributes.write',
  'catalog.products.relations.write',
  'catalog.products.media.write',
  'catalog.products.documents.write',
];
const r1_007Permissions = [
  'suppliers.read',
  'suppliers.write',
  'suppliers.offers.read',
  'suppliers.offers.write',
  'suppliers.matches.decide',
];
const r1_010Permissions = [
  'inquiries.read_assigned',
  'inquiries.read_all',
  'inquiries.contacts.read',
  'inquiries.assign_manager',
  'inquiries.assign_engineer',
  'inquiries.transition',
  'inquiries.comment',
  'inquiries.documents.read',
  'inquiries.documents.download',
];

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: options.env ?? process.env,
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve(stdout.trim());
      else {
        const error = new Error(`${command} failed (${code ?? signal}).`);
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      }
    });
  });
}

async function waitForPostgres(url) {
  const deadline = Date.now() + 60_000;
  let lastError;
  while (Date.now() < deadline) {
    const client = new Client({
      connectionString: url,
      connectionTimeoutMillis: 1000,
    });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(
    `Owned PostgreSQL test service did not become ready: ${lastError?.message ?? 'timeout'}`,
  );
}

async function canBindLoopbackPort(port) {
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => {
      server.close((error) => resolve(!error));
    });
  });
}

async function waitForRedis(url) {
  const client = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 1000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  client.on('error', () => undefined);
  const deadline = Date.now() + 30_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (client.status === 'end') await client.connect();
      if ((await client.ping()) === 'PONG') {
        client.disconnect();
        return;
      }
    } catch (error) {
      lastError = error;
      client.disconnect();
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  client.disconnect();
  throw new Error(
    `Owned Redis test service did not become ready: ${lastError?.message ?? 'timeout'}`,
  );
}

let pgLease;
async function provisionRuntimeRole(env) {
  await prepareLeasedFixtureRole(
    pgLease,
    env.MIGRATION_DATABASE_URL,
    env.STDU_RUNTIME_PASSWORD,
  );
}

async function expectRuntimeRoleProvisioningRefusal(env, scenario) {
  try {
    await provisionRuntimeRole(env);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes(
        'Runtime role provisioning refused existing membership, ownership, or privileges.',
      )
    )
      return;
    throw error;
  }
  throw new Error(`Runtime-role provisioning accepted ${scenario}.`);
}

async function verifyRuntimeRoleProvisioning(ownerUrl, env) {
  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  await owner.query("SELECT set_config('stdu.test_role_password', $1, false)", [
    runtimePassword,
  ]);
  await owner.query(`
    DO $test$
    BEGIN
      EXECUTE format('CREATE ROLE stdu_runtime LOGIN SUPERUSER CREATEDB CREATEROLE REPLICATION BYPASSRLS PASSWORD %L', current_setting('stdu.test_role_password'));
      CREATE ROLE stdu_runtime_test_parent NOLOGIN;
      CREATE ROLE stdu_runtime_test_child NOLOGIN;
      GRANT stdu_runtime_test_parent TO stdu_runtime;
    END;
    $test$;
  `);
  await owner.end();

  await expectRuntimeRoleProvisioningRefusal(
    env,
    'an outbound membership in another role',
  );

  const check = new Client({ connectionString: ownerUrl });
  await check.connect();
  const untouched = await check.query(`
    SELECT r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls,
           EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) AS has_outbound_membership,
           EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = r.oid) AS has_inbound_membership
    FROM pg_roles r WHERE r.rolname='stdu_runtime'
  `);
  if (
    !untouched.rows[0]?.rolsuper ||
    !untouched.rows[0]?.rolcreatedb ||
    !untouched.rows[0]?.rolcreaterole ||
    !untouched.rows[0]?.rolreplication ||
    !untouched.rows[0]?.rolbypassrls ||
    !untouched.rows[0]?.has_outbound_membership ||
    untouched.rows[0]?.has_inbound_membership
  )
    throw new Error(
      'Rejected provisioning altered the existing runtime role or its membership.',
    );
  await check.query('REVOKE stdu_runtime_test_parent FROM stdu_runtime');
  await check.query('GRANT stdu_runtime TO stdu_runtime_test_child');
  await check.end();

  await expectRuntimeRoleProvisioningRefusal(
    env,
    'another role as a member of stdu_runtime',
  );

  const inboundCheck = new Client({ connectionString: ownerUrl });
  await inboundCheck.connect();
  const preservedInboundMembership = await inboundCheck.query(`
    SELECT r.rolsuper,
           EXISTS (
             SELECT 1 FROM pg_auth_members m
             WHERE m.roleid=r.oid AND m.member<>r.oid
           ) AS has_inbound_membership,
           EXISTS (
             SELECT 1 FROM pg_auth_members m
             WHERE m.member=r.oid
           ) AS has_outbound_membership
    FROM pg_roles r WHERE r.rolname='stdu_runtime'
  `);
  if (
    !preservedInboundMembership.rows[0]?.rolsuper ||
    !preservedInboundMembership.rows[0]?.has_inbound_membership ||
    preservedInboundMembership.rows[0]?.has_outbound_membership
  )
    throw new Error(
      'Rejected provisioning altered an inbound runtime-role membership or its role attributes.',
    );
  await inboundCheck.query('REVOKE stdu_runtime FROM stdu_runtime_test_child');
  await inboundCheck.query('DROP ROLE stdu_runtime_test_parent');
  await inboundCheck.query('DROP ROLE stdu_runtime_test_child');
  await inboundCheck.query('GRANT CREATE ON SCHEMA public TO stdu_runtime');
  await inboundCheck.query(
    'CREATE TABLE public.stdu_runtime_provisioning_probe (id integer)',
  );
  await inboundCheck.query(
    'ALTER TABLE public.stdu_runtime_provisioning_probe OWNER TO stdu_runtime',
  );
  await inboundCheck.end();

  await expectRuntimeRoleProvisioningRefusal(
    env,
    'pre-existing direct privileges and object ownership',
  );

  const ownershipCheck = new Client({ connectionString: ownerUrl });
  await ownershipCheck.connect();
  const preservedOwnership = await ownershipCheck.query(`
    SELECT r.rolsuper,
           EXISTS (
             SELECT 1 FROM pg_class c
             WHERE c.relname='stdu_runtime_provisioning_probe' AND c.relowner=r.oid
           ) AS owns_probe,
           EXISTS (
             SELECT 1
             FROM pg_namespace n
             CROSS JOIN LATERAL aclexplode(n.nspacl) acl
             WHERE n.nspname='public' AND acl.grantee=r.oid AND acl.privilege_type='CREATE'
           ) AS has_create
    FROM pg_roles r WHERE r.rolname='stdu_runtime'
  `);
  if (
    !preservedOwnership.rows[0]?.rolsuper ||
    !preservedOwnership.rows[0]?.owns_probe ||
    !preservedOwnership.rows[0]?.has_create
  )
    throw new Error(
      'Rejected provisioning changed existing runtime-role ownership or direct privileges.',
    );
  await ownershipCheck.query(
    'DROP TABLE public.stdu_runtime_provisioning_probe',
  );
  await ownershipCheck.query(
    'REVOKE CREATE ON SCHEMA public FROM stdu_runtime',
  );
  await ownershipCheck.end();

  await provisionRuntimeRole(env);
  const verify = new Client({ connectionString: ownerUrl });
  await verify.connect();
  const restricted = await verify.query(`
    SELECT rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolreplication, rolbypassrls
    FROM pg_roles WHERE rolname='stdu_runtime'
  `);
  const memberships = await verify.query(
    `SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='stdu_runtime') OR roleid=(SELECT oid FROM pg_roles WHERE rolname='stdu_runtime')`,
  );
  if (
    !restricted.rows[0] ||
    Object.values(restricted.rows[0]).some(Boolean) ||
    memberships.rowCount !== 0
  )
    throw new Error(
      'Runtime-role provisioning did not remove the tested elevated attributes.',
    );
  await verify.query(
    "ALTER ROLE stdu_runtime SET default_transaction_isolation='repeatable read'",
  );
  await verify.end();
  console.log(
    'PASS runtime role rejects inbound/outbound memberships and existing ownership/privileges, constrains elevated attributes, and test DB defaults to REPEATABLE READ.',
  );
}

async function applyMigration(env) {
  await run(
    process.execPath,
    [prismaCli, 'migrate', 'deploy', '--config', prismaConfig],
    {
      cwd: apiRoot,
      env,
    },
  );
}

async function verifyMigrationRollback(ownerUrl, migrationSql) {
  const databaseName = `r1_002b_fault_${suffix.replaceAll('-', '_')}`;
  const admin = new Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();

  const faultUrl = ownerUrl.replace(/\/[^/]+$/, `/${databaseName}`);
  const fault = new Client({ connectionString: faultUrl });
  try {
    await fault.connect();
    const brokenSql = migrationSql.replace(
      'CREATE TABLE staff_user (',
      'CREATE TABLE rollback_marker(id integer);\nSELECT 1 / 0;\nCREATE TABLE staff_user (',
    );
    try {
      await fault.query(brokenSql);
      throw new Error('Injected migration failure unexpectedly succeeded.');
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Injected migration failure unexpectedly succeeded.'
      )
        throw error;
      await fault.query('ROLLBACK').catch(() => undefined);
    }
    const residue = await fault.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname='public' AND tablename NOT LIKE 'pg_%' AND tablename <> 'spatial_ref_sys'
    `);
    if (residue.rowCount !== 0)
      throw new Error(
        'Transactional migration failure left public tables behind.',
      );
    console.log('PASS migration failure rolls back previously executed DDL.');
  } finally {
    await fault.end().catch(() => undefined);
    const dropper = new Client({ connectionString: ownerUrl });
    await dropper.connect();
    await dropper.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await dropper.end();
  }
}

async function verifyFreshAndRepeatedMigration(ownerUrl) {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  await client.query(
    'CREATE SCHEMA fixture_sentinel; CREATE TABLE fixture_sentinel.sentinel (key text PRIMARY KEY, payload text NOT NULL)',
  );
  await client.query(
    "INSERT INTO fixture_sentinel.sentinel VALUES ('r1-002b', 'must-survive-migration')",
  );
  await client.end();

  const env = {
    ...process.env,
    MIGRATION_DATABASE_URL: ownerUrl,
    STDU_RUNTIME_PASSWORD: runtimePassword,
  };
  await verifyRuntimeRoleProvisioning(ownerUrl, env);
  const migrationSql = await readFile(
    new URL(
      '../prisma/migrations/20261022120000_staff_identity/migration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  await verifyMigrationRollback(ownerUrl, migrationSql);
  await applyMigration(env);

  const afterFirst = new Client({ connectionString: ownerUrl });
  await afterFirst.connect();
  const before = await afterFirst.query(
    'SELECT migration_name, checksum, finished_at FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY started_at',
  );
  const sentinel = await afterFirst.query(
    "SELECT payload FROM fixture_sentinel.sentinel WHERE key='r1-002b'",
  );
  const models = await afterFirst.query(
    `
    SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname='public'
      AND tablename = ANY($1::text[])
  `,
    [[r1_002Tables]],
  );
  const catalogModels = await afterFirst.query(
    `SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[])`,
    [r1_004Tables],
  );
  const importModels = await afterFirst.query(
    `SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[])`,
    [r1_006Tables],
  );
  const supplierModels = await afterFirst.query(
    `SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[])`,
    [r1_007Tables],
  );
  const inquiryModels = await afterFirst.query(
    `SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[])`,
    [r1_010Tables],
  );
  const initial = await afterFirst.query(
    `SELECT (SELECT count(*) FROM staff_user)::int AS users,
       (SELECT count(*) FROM staff_session)::int AS sessions,
       (SELECT count(*) FROM permission)::int AS permissions,
       (SELECT count(*) FROM permission WHERE code=ANY($1::text[]))::int AS r1_002_permissions,
       (SELECT count(*) FROM permission WHERE code=ANY($2::text[]))::int AS r1_004_permissions,
       (SELECT count(*) FROM permission WHERE code=ANY($3::text[]))::int AS r1_007_permissions,
       (SELECT count(*) FROM permission WHERE code=ANY($4::text[]))::int AS r1_010_permissions`,
    [
      r1_002Permissions,
      r1_004Permissions,
      r1_007Permissions,
      r1_010Permissions,
    ],
  );
  assertContentPermissionCodes(
    JSON.parse(
      await readFile(
        resolve(repoRoot, 'docs/contracts/R1-018-content-rbac-matrix.json'),
        'utf8',
      ),
    ),
  );
  await assertContentPermissionRegistrationInDb(
    afterFirst,
    'R1-002B fresh migration',
  );
  assertCat03ContractCodes(
    JSON.parse(
      await readFile(
        resolve(
          repoRoot,
          'docs/contracts/proposals/M2-CAT-DOCUMENTS-v2-rbac-audit.json',
        ),
        'utf8',
      ),
    ),
  );
  await assertCat03PermissionRegistrationInDb(
    afterFirst,
    'R1-002B fresh migration',
  );
  await assertCat03InactiveRuntimeGateInDb(
    afterFirst,
    'R1-002B fresh migration',
  );
  await afterFirst.end();
  if (
    before.rows.map((row) => row.migration_name).join('\0') !==
      [
        '20261022120000_staff_identity',
        '20261024120000_catalog_domain',
        '20261024140000_catalog_import',
        '20261025120000_supplier_domain',
        '20261026140000_inquiry_domain',
        '20261107120000_supplier_ingestion',
        '20261108090000_ingestion_manual_apply',
        '20261115100000_ingestion_create_offer',
        '20261123100000_ingestion_apply_edits',
        '20261123110000_ingestion_identity_reconciliation',
        '20261227140000_content_domain',
        '20261227160000_cat03_compat_floor',
        '20261227161000_cat03_document_domain',
        '20261227162000_cat03_runtime_gate',
        '20261227190000_staff_role_audit_permission_compat',
      ].join('\0') ||
    before.rows.some((row) => row.finished_at === null) ||
    sentinel.rows[0]?.payload !== 'must-survive-migration' ||
    models.rows[0]?.count !== 11 ||
    catalogModels.rows[0]?.count !== 9 ||
    importModels.rows[0]?.count !== 3 ||
    supplierModels.rows[0]?.count !== 6 ||
    inquiryModels.rows[0]?.count !== 6
  )
    throw new Error(
      'Fresh migration did not preserve sentinel or create the frozen R1-002/R1-004 and additive R1-006/R1-007 entities.',
    );
  const ingestionPermissionCount = (
    await Promise.all(
      ['R1-008B-rbac.json', 'R1-009B-create-rbac.json'].map(
        async (file) =>
          Object.keys(
            JSON.parse(
              await readFile(resolve(repoRoot, 'docs/contracts', file), 'utf8'),
            ).permissions,
          ).length,
      ),
    )
  ).reduce((total, count) => total + count, 0);
  const permissionCount =
    r1_002Permissions.length +
    r1_004Permissions.length +
    r1_007Permissions.length +
    r1_010Permissions.length +
    ingestionPermissionCount +
    contentPermissionCodes.length +
    cat03PermissionCodes.length;
  if (
    initial.rows[0]?.users !== 0 ||
    initial.rows[0]?.sessions !== 0 ||
    initial.rows[0]?.permissions !== permissionCount ||
    initial.rows[0]?.r1_002_permissions !== 12 ||
    initial.rows[0]?.r1_004_permissions !== 12 ||
    initial.rows[0]?.r1_007_permissions !== 5 ||
    initial.rows[0]?.r1_010_permissions !== 9
  )
    throw new Error(
      'Fresh migration did not leave account/session data empty and preserve the frozen R1-002/R1-004 and additive R1-007 permission registries.',
    );
  console.log(
    'PASS additive migrations: R1-002/004/006/007 entities and all 6 R1-010 inquiry entities, frozen permission registries plus additive supplier/inquiry/content/CAT-03 B permissions, no accounts/sessions, sentinel preserved.',
  );

  await verifyPopulatedRepeatMigration(ownerUrl, env);
}

async function snapshotBusinessTables(client) {
  const names = [
    'staff_user',
    'role',
    'permission',
    'user_role',
    'role_permission',
    'staff_session',
    'audit_event',
    'seller_legal_entity',
    'file_object',
    'file_version',
    'file_link',
    ...r1_010Tables,
  ];
  const rows = [];
  for (const table of names) {
    const result = await client.query(`
      SELECT count(*)::int AS count,
             md5(COALESCE(string_agg(to_jsonb(row_value)::text, E'\\n' ORDER BY to_jsonb(row_value)::text), '')) AS digest
      FROM ${table} AS row_value
    `);
    rows.push([table, result.rows[0].count, result.rows[0].digest]);
  }
  return rows;
}

async function seedAllTableFixtures(client) {
  const userId = randomUUID();
  const roleId = randomUUID();
  const sessionId = randomUUID();
  const sellerId = randomUUID();
  const fileId = randomUUID();
  const fileVersionId = randomUUID();
  const inquiryId = randomUUID();
  const inquiryLineId = randomUUID();
  const inquiryIntentId = randomUUID();
  const inquiryDocumentId = randomUUID();
  const inquiryCommentId = randomUUID();
  const inquiryCommentAuditId = randomUUID();
  const email = `repeat-${suffix}@stdu.test`;
  await client.query(
    `
    INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state)
    VALUES($1,$2,$2,'Repeat migration fixture','$argon2id$fixture','ACTIVE')
  `,
    [userId, email],
  );
  await client.query(
    "INSERT INTO role(id,code,name,state) VALUES($1,$2,'Repeat migration fixture','ACTIVE')",
    [roleId, `repeat-${suffix.replaceAll('-', '')}`],
  );
  const permission = await client.query(
    "SELECT id FROM permission WHERE code='staff.users.read'",
  );
  await client.query(
    'INSERT INTO user_role(staff_user_id,role_id,assigned_by_user_id) VALUES($1,$2,$1)',
    [userId, roleId],
  );
  await client.query(
    'INSERT INTO role_permission(role_id,permission_id) VALUES($1,$2)',
    [roleId, permission.rows[0].id],
  );
  await client.query(
    `
    INSERT INTO staff_session(id,staff_user_id,token_hash,auth_version,absolute_expires_at,last_seen_at)
    VALUES($1,$2,$3,1,clock_timestamp()+interval '1 hour',clock_timestamp())
  `,
    [sessionId, userId, randomBytes(32)],
  );
  await client.query(
    "INSERT INTO seller_legal_entity(id,display_name,kind,state) VALUES($1,'Repeat seller fixture','OOO','DRAFT')",
    [sellerId],
  );
  await client.query(
    `
    INSERT INTO audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
    VALUES($1,'STAFF',$2,'auth.login','StaffUser',$2,'SUCCESS','CREDENTIALS_VERIFIED',$3,$4::jsonb)
  `,
    [
      randomUUID(),
      userId,
      randomUUID(),
      JSON.stringify({ accountFingerprint: 'a'.repeat(64) }),
    ],
  );
  await client.query(
    "INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,state) VALUES($1,$2,'repeat-file.txt','INTERNAL','ACTIVE')",
    [fileId, userId],
  );
  await client.query(
    `
    INSERT INTO file_version(id,file_object_id,number,storage_key,sha256,size_bytes,mime_type,original_filename,safety_state,created_by_user_id)
    VALUES($1,$2,1,$3,$4,7,'text/plain','repeat-file.txt','UNCHECKED',$5)
  `,
    [
      fileVersionId,
      fileId,
      randomBytes(32).toString('hex'),
      randomBytes(32),
      userId,
    ],
  );
  await client.query(
    `
    INSERT INTO file_link(id,file_object_id,file_version_id,seller_legal_entity_id,visibility,created_by_user_id)
    VALUES($1,$2,$3,$4,'INTERNAL',$5)
  `,
    [randomUUID(), fileId, fileVersionId, sellerId, userId],
  );
  await client.query(
    `INSERT INTO inquiry(id,public_reference,channel,kind,status,contact_snapshot,kind_details,upload_profile_code)
     VALUES($1,$2,'PUBLIC_WEB','EQUIPMENT','NEW',$3::jsonb,$4::jsonb,'MVP_SAFE')`,
    [
      inquiryId,
      `inq-${randomBytes(12).toString('hex')}`,
      JSON.stringify({ contactName: 'Repeat fixture' }),
      JSON.stringify({ type: 'EQUIPMENT' }),
    ],
  );
  await client.query(
    `INSERT INTO inquiry_line(id,inquiry_id,sequence,raw_title,quantity_text,unit_text)
     VALUES($1,$2,1,'Repeat migration inquiry fixture','1','pcs')`,
    [inquiryLineId, inquiryId],
  );
  await client.query(
    `INSERT INTO inquiry_upload_intent(id,inquiry_id,state,safe_filename,declared_mime_type,declared_size_bytes,expires_at)
     VALUES($1,$2,'CONSUMED','repeat-fixture.pdf','application/pdf',7,clock_timestamp()+interval '1 hour')`,
    [inquiryIntentId, inquiryId],
  );
  await client.query(
    `INSERT INTO inquiry_source_document(id,inquiry_id,upload_intent_id,uploader_kind,upload_channel,storage_key,sha256,size_bytes,detected_mime_type,original_filename,safety_state,uploaded_at)
     VALUES($1,$2,$3,'ANONYMOUS','PUBLIC_WEB',$4,$5,7,'application/pdf','repeat-fixture.pdf','QUARANTINED',clock_timestamp())`,
    [
      inquiryDocumentId,
      inquiryId,
      inquiryIntentId,
      randomBytes(32).toString('hex'),
      randomBytes(32),
    ],
  );
  await client.query(
    `INSERT INTO audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
     VALUES($1,'STAFF',$2,'inquiry.comment.created','InquiryComment',$3,'SUCCESS','COMMENT_CREATED',$4,$5::jsonb)`,
    [
      inquiryCommentAuditId,
      userId,
      inquiryCommentId,
      randomUUID(),
      JSON.stringify({ changedFields: ['body'] }),
    ],
  );
  await client.query(
    `INSERT INTO inquiry_comment(id,inquiry_id,author_staff_user_id,body,audit_event_id)
     VALUES($1,$2,$3,'Repeat migration inquiry comment',$4)`,
    [inquiryCommentId, inquiryId, userId, inquiryCommentAuditId],
  );
  await client.query(
    `INSERT INTO inquiry_command_idempotency(id,actor_kind,operation_scope,idempotency_key_hash,request_hash,http_status,response_receipt,expires_at)
     VALUES($1,'PUBLIC','public:fixture',$2,$3,201,'{"data":{"accepted":true}}'::jsonb,clock_timestamp()+interval '1 day')`,
    [randomUUID(), randomBytes(32), randomBytes(32)],
  );
}

async function verifyPopulatedRepeatMigration(ownerUrl, baseEnv) {
  const databaseName = `r1_002b_fixture_${suffix.replaceAll('-', '_')}`;
  const admin = new Client({ connectionString: ownerUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();
  const fixtureUrl = ownerUrl.replace(/\/[^/]+$/, `/${databaseName}`);
  const fixtureEnv = { ...baseEnv, MIGRATION_DATABASE_URL: fixtureUrl };
  let fixture = new Client({ connectionString: fixtureUrl });
  try {
    await fixture.connect();
    await fixture.query(
      'CREATE SCHEMA fixture_sentinel; CREATE TABLE fixture_sentinel.sentinel (key text PRIMARY KEY, payload text NOT NULL)',
    );
    await fixture.query(
      "INSERT INTO fixture_sentinel.sentinel VALUES ('r1-002b', 'must-survive-populated-repeat')",
    );
    await fixture.end();
    await applyMigration(fixtureEnv);
    fixture = new Client({ connectionString: fixtureUrl });
    await fixture.connect();
    await seedAllTableFixtures(fixture);
    const beforeTables = await snapshotBusinessTables(fixture);
    const beforeHistory = await fixture.query(
      'SELECT migration_name, checksum, finished_at FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY started_at',
    );
    const beforeSentinel = await fixture.query(
      "SELECT payload FROM fixture_sentinel.sentinel WHERE key='r1-002b'",
    );
    await fixture.end();
    await applyMigration(fixtureEnv);
    const afterRepeat = new Client({ connectionString: fixtureUrl });
    await afterRepeat.connect();
    const afterTables = await snapshotBusinessTables(afterRepeat);
    const afterHistory = await afterRepeat.query(
      'SELECT migration_name, checksum, finished_at FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY started_at',
    );
    const afterSentinel = await afterRepeat.query(
      "SELECT payload FROM fixture_sentinel.sentinel WHERE key='r1-002b'",
    );
    await afterRepeat.end();
    if (
      JSON.stringify(afterTables) !== JSON.stringify(beforeTables) ||
      JSON.stringify(afterHistory.rows) !==
        JSON.stringify(beforeHistory.rows) ||
      afterSentinel.rows[0]?.payload !== beforeSentinel.rows[0]?.payload
    )
      throw new Error(
        'Repeat migration changed one or more populated-table fixtures or migration history.',
      );
    if (beforeTables.some(([, count]) => count < 1))
      throw new Error(
        'Populated migration repeat did not include at least one fixture row in every frozen entity.',
      );
    console.log(
      'PASS populated repeat deploy: R1-002 identity plus six R1-010 entity snapshots, migration history, and sentinel unchanged.',
    );
  } finally {
    await fixture.end().catch(() => undefined);
    const dropper = new Client({ connectionString: ownerUrl });
    await dropper.connect();
    await dropper.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await dropper.end();
  }
}

async function runWorkload(lease) {
  pgLease = lease;
  const {
    ports: [pgPort, redisPort],
    storage,
    dir,
  } = lease;
  const configs = prepareToolConfigs(
    dir,
    repoRoot,
    require.resolve('prisma/config'),
  );
  prismaConfig = configs.prisma;
  const migrationUrl = `${migrationUrlBase}${pgPort}/postgres`;
  const runtimeUrl = `${runtimeUrlBase}${pgPort}/postgres?application_name=stdu-r1-002b-api`;
  const redisUrl = `redis://127.0.0.1:${redisPort}/0`;
  // Set synthetic credentials, roots, flags and loopback endpoints before ANY
  // migration, staff CLI, Nest lifecycle or Vitest child can run.
  Object.assign(process.env, {
    APP_ENV: 'development',
    FILE_STORAGE_ROOT: storage,
    DATABASE_URL: runtimeUrl,
    STAFF_DATABASE_URL: runtimeUrl,
    MIGRATION_DATABASE_URL: migrationUrl,
    REDIS_URL: redisUrl,
    SUPPLIER_INGESTION_WORKER_ENABLED: 'false',
    SUPPLIER_INGESTION_CLEAR_ENABLED: 'false',
    SUPPLIER_INGESTION_CREATE_ENABLED: 'false',
    SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED: 'false',
    SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED: 'false',
    INQUIRY_PUBLIC_ENABLED: 'false',
    INQUIRY_UPLOAD_PROFILE: 'MVP_SAFE',
  });
  await waitForPostgres(migrationUrl);
  await verifyFreshAndRepeatedMigration(migrationUrl);
  await waitForRedis(redisUrl);

  const testEnv = {
    ...process.env,
    MIGRATION_DATABASE_URL: migrationUrl,
    STAFF_DATABASE_URL: runtimeUrl,
    STDU_RUNTIME_PASSWORD: runtimePassword,
    REDIS_URL: redisUrl,
    SESSION_HMAC_KEY: randomBytes(32).toString('hex'),
    RATE_LIMIT_KEY: randomBytes(32).toString('hex'),
    APP_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: '3001',
    STAFF_ORIGINS: 'http://127.0.0.1:3000',
    COOKIE_PROFILE: 'loopback',
    R1_002B_SKIP_LOOPBACK_ORIGIN_TEST: '0',
  };
  if (
    !(await canBindLoopbackPort(3000)) ||
    !(await canBindLoopbackPort(3001))
  ) {
    testEnv.R1_002B_SKIP_LOOPBACK_ORIGIN_TEST = '1';
    console.warn(
      'SKIP T-25 loopback browser test: required 127.0.0.1 ports 3000/3001 are occupied; existing processes are left untouched.',
    );
  }
  // The report lives only in the verified, one-time owned resource ledger.
  // Focused developer runs remain available, but cannot emit a full proof.
  const reportPath = resolve(dir, 'r1-002b-vitest.json');
  const focused = Boolean(process.env.R1_TEST_NAME);
  try {
    await run(
      process.execPath,
      [
        vitestCli,
        'run',
        '--config',
        configs.vitest,
        'apps/api/test/r1-002b.runtime.test.ts',
        ...(focused
          ? ['-t', process.env.R1_TEST_NAME]
          : [
              '--reporter=default',
              '--reporter=json',
              '--outputFile.json=' + reportPath,
            ]),
      ],
      { env: testEnv },
    );
    if (!focused) {
      const report = JSON.parse(await readFile(reportPath, 'utf8'));
      console.log(verifyR1002bCases(report));
    }
  } finally {
    await rm(reportPath, { force: true });
  }
  const afterTests = new Client({ connectionString: migrationUrl });
  await afterTests.connect();
  const sentinel = await afterTests.query(
    "SELECT payload FROM fixture_sentinel.sentinel WHERE key='r1-002b'",
  );
  await afterTests.end();
  if (sentinel.rows[0]?.payload !== 'must-survive-migration')
    throw new Error('Runtime tests changed the pre-existing sentinel fixture.');
  console.log('PASS post-runtime sentinel snapshot unchanged.');
}

try {
  if (isWorker) {
    await runWorkload(await workerLease(repoRoot, process.argv[3]));
  } else {
    const linux = process.platform === 'linux';
    if (!linux && process.platform !== 'win32')
      throw new Error('Verified process custody requires Linux or Windows.');
    const subreaper = resolve(scriptRoot, 'r1_002b_subreaper.py');
    const supervisor = linux ? linuxSupervisorPython(subreaper) : null;
    const python = supervisor?.interpreter;
    if (supervisor) console.log(supervisor.version);
    await withOwnedContainers({
      root: repoRoot,
      pgPassword,
      workload: ({ run, signal, quiescent }) => {
        const workerArgs = [
          fileURLToPath(import.meta.url),
          '--owned-workload',
          run,
        ];
        return runBoundedChild(
          {
            name: 'R1-002B isolated workload',
            command: linux ? python : process.execPath,
            args: linux
              ? [
                  '-I',
                  '-B',
                  subreaper,
                  repoRoot,
                  run,
                  process.execPath,
                  ...workerArgs,
                ]
              : workerArgs,
            cwd: repoRoot,
            env: isolatedEnvironment(process.env, {
              APP_ENV: 'development',
              R1_002B_SYNTHETIC_PG_PASSWORD: pgPassword,
              ...(process.env.R1_TEST_NAME
                ? { R1_TEST_NAME: process.env.R1_TEST_NAME }
                : {}),
            }),
          },
          signal,
          () =>
            quiescent(
              linux
                ? verifiedReceipt(repoRoot, run)
                : { method: 'WINDOWS_JOB_EMPTY', quiescent: true },
            ),
        );
      },
    });
  }
} catch (error) {
  console.error(
    error instanceof Error
      ? error.message
      : 'R1-002B runtime test orchestration failed.',
  );
  process.exitCode = 1;
}
