import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from 'pg';
import {
  INQUIRY_PERMISSION_CODES,
  REGISTERED_PERMISSION_CODES,
  SUPPLIER_PERMISSION_CODES,
} from '../src/permissions/policy.js';

export const roleAuditCompatMigration =
  '20261227190000_staff_role_audit_permission_compat';
export const roleAuditPriorMigrations = [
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
] as const;
export const repairedRoleAuditCodes = [
  ...SUPPLIER_PERMISSION_CODES,
  ...INQUIRY_PERMISSION_CODES,
] as const;

const apiRoot = fileURLToPath(new URL('../', import.meta.url));
const migrationsRoot = join(apiRoot, 'prisma', 'migrations');
const prismaCli = createRequire(import.meta.url).resolve(
  'prisma/build/index.js',
);
const executeFile = promisify(execFile);
const anchor = "'files.metadata.read','catalog.references.read'";
const probeRoleId = 'a0140000-0000-4000-8000-000000000001';
const unknownCodes = [
  'suppliers.not.approved',
  'inquiries.not.approved',
  'suppliers.offers.READ',
  'audit.not.approved',
];

function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

// Probe the real retained validator and final wrapper with the exact existing
// role-permission audit shape, separately for both addition and removal.
export async function assertRoleAuditCodeParity(
  client: Client,
  repaired: boolean,
) {
  const registered = await client.query<{ code: string }>(
    'SELECT code FROM permission ORDER BY code COLLATE "C"',
  );
  assert.deepEqual(
    registered.rows.map(({ code }) => code),
    [...REGISTERED_PERMISSION_CODES].sort(),
  );
  const probes = await client.query<{
    code: string;
    retained_add: boolean;
    retained_remove: boolean;
    wrapper_add: boolean;
    wrapper_remove: boolean;
  }>(
    `SELECT code,
      public.audit_event_valid_r1_002('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',add_probe) AS retained_add,
      public.audit_event_valid_r1_002('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',remove_probe) AS retained_remove,
      public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',add_probe) AS wrapper_add,
      public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',remove_probe) AS wrapper_remove
     FROM (SELECT code,
       jsonb_build_object('roleId',$2::text,'addedPermissions',jsonb_build_array(code),'removedPermissions','[]'::jsonb,'affectedUserCount',0) AS add_probe,
       jsonb_build_object('roleId',$2::text,'addedPermissions','[]'::jsonb,'removedPermissions',jsonb_build_array(code),'affectedUserCount',0) AS remove_probe
       FROM unnest($1::text[]) AS u(code)) AS p ORDER BY code COLLATE "C"`,
    [
      [...registered.rows.map(({ code }) => code), ...unknownCodes],
      probeRoleId,
    ],
  );
  const repairSet = new Set<string>(repairedRoleAuditCodes);
  const unknownSet = new Set(unknownCodes);
  assert.equal(
    probes.rows.length,
    registered.rows.length + unknownCodes.length,
  );
  for (const row of probes.rows) {
    const expected =
      !unknownSet.has(row.code) && (repaired || !repairSet.has(row.code));
    assert.deepEqual(
      [
        row.retained_add,
        row.retained_remove,
        row.wrapper_add,
        row.wrapper_remove,
      ],
      [expected, expected, expected, expected],
      `Exact retained/final role-audit compatibility for ${row.code}`,
    );
  }
  // Unknown keys/reasons/invalid array types stay invalid, even for an
  // already-valid old permission. Empty denial metadata remains valid.
  const negatives = await client.query<{
    unexpected_key: boolean;
    wrong_reason: boolean;
    invalid_type: boolean;
    denied: boolean;
  }>(
    `SELECT
       public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',$1::jsonb || '{"unexpected":true}'::jsonb) AS unexpected_key,
       public.audit_event_valid('staff.role.permissions.changed','SUCCESS','FORBIDDEN',$1::jsonb) AS wrong_reason,
       public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',$1::jsonb || '{"addedPermissions":"audit.read"}'::jsonb) AS invalid_type,
       public.audit_event_valid('staff.role.permissions.changed','DENIED','FORBIDDEN','{}'::jsonb) AS denied`,
    [
      JSON.stringify({
        roleId: probeRoleId,
        addedPermissions: ['audit.read'],
        removedPermissions: [],
        affectedUserCount: 0,
      }),
    ],
  );
  assert.deepEqual(negatives.rows, [
    {
      unexpected_key: false,
      wrong_reason: false,
      invalid_type: false,
      denied: true,
    },
  ]);
}

type LedgerRow = {
  id: string;
  migration_name: string;
  checksum: string;
  started_at: string;
  finished_at: string | null;
  rolled_back_at: string | null;
  applied_steps_count: number;
};
async function ledger(client: Client, names: readonly string[]) {
  const { rows } = await client.query<LedgerRow>(
    `SELECT id::text,migration_name,checksum,started_at::text,finished_at::text,rolled_back_at::text,applied_steps_count
     FROM _prisma_migrations ORDER BY migration_name`,
  );
  assert.deepEqual(
    rows.map((row) => row.migration_name),
    [...names],
  );
  for (const row of rows) {
    assert.equal(
      row.checksum,
      hash(
        await readFile(
          join(migrationsRoot, row.migration_name, 'migration.sql'),
        ),
      ),
    );
    assert(
      row.finished_at &&
        row.rolled_back_at === null &&
        row.applied_steps_count > 0,
    );
  }
  return rows;
}

// Hash the complete canonical rows, not partial selected fields. No token/hash
// or other fixture contents are printed on failures; all data is synthetic.
async function tableSnapshot(client: Client) {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT quote_ident(tablename) AS name FROM pg_tables
     WHERE schemaname='public' AND tablename <> '_prisma_migrations'
     ORDER BY tablename COLLATE "C"`,
  );
  const snapshot: Record<string, { count: number; sha256: string }> = {};
  for (const { name } of tables) {
    // Identifiers come exclusively from pg_catalog quote_ident, not input.
    const { rows } = await client.query<{ canonical_row: string }>(
      `SELECT to_jsonb(t)::text AS canonical_row FROM public.${name} t ORDER BY to_jsonb(t)::text COLLATE "C"`,
    );
    snapshot[name] = {
      count: rows.length,
      sha256: hash(JSON.stringify(rows.map((row) => row.canonical_row))),
    };
  }
  return snapshot;
}

async function publicFunctionSnapshot(client: Client) {
  return (
    await client.query<{
      oid: string;
      name: string;
      args: string;
      definition: string;
      owner: string;
      acl: string | null;
      volatility: string;
      security_definer: boolean;
      config: string | null;
    }>(`SELECT p.oid::text,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS args,
       pg_get_functiondef(p.oid) AS definition,p.proowner::regrole::text AS owner,p.proacl::text AS acl,
       p.provolatile::text AS volatility,p.prosecdef AS security_definer,p.proconfig::text AS config
       FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.prokind IN ('f','p') ORDER BY p.proname, args`)
  ).rows;
}

async function tablePrivilegeSnapshot(client: Client) {
  return (
    await client.query(
      `SELECT c.relname,c.relkind::text,c.relowner::regrole::text AS owner,c.relacl::text AS acl,
       c.relrowsecurity,c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relkind IN ('r','p','S') ORDER BY c.relname`,
    )
  ).rows;
}

async function constraintSnapshot(client: Client) {
  return (
    await client.query(
      `SELECT c.conrelid::regclass::text AS relation,c.conname,pg_get_constraintdef(c.oid) AS definition,c.convalidated
       FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
       WHERE n.nspname='public' ORDER BY relation,c.conname`,
    )
  ).rows;
}

async function seedOldProtectedRows(client: Client, suffix: string) {
  const user = randomUUID(),
    role = randomUUID(),
    session = randomUUID();
  await client.query('BEGIN');
  try {
    await client.query(
      `INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state)
       VALUES($1,$2,$2,'Synthetic role-audit compatibility fixture','$argon2id$fixture','ACTIVE')`,
      [user, `role-audit-upgrade-${suffix}@stdu.test`],
    );
    await client.query(
      `INSERT INTO role(id,code,name,state) VALUES($1,$2,'Synthetic role-audit compatibility fixture','ACTIVE')`,
      [role, `role-audit-upgrade-${suffix}`],
    );
    await client.query(
      'INSERT INTO user_role(staff_user_id,role_id,assigned_by_user_id) VALUES($1,$2,$1)',
      [user, role],
    );
    const grant = await client.query(
      `INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code='audit.read'`,
      [role],
    );
    assert.equal(grant.rowCount, 1);
    await client.query(
      `INSERT INTO staff_session(id,staff_user_id,token_hash,auth_version,absolute_expires_at,last_seen_at)
       VALUES($1,$2,$3,1,clock_timestamp()+interval '1 hour',clock_timestamp())`,
      [session, user, randomBytes(32)],
    );
    await client.query(
      `INSERT INTO audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
       VALUES($1,'STAFF',$2,'auth.login','StaffUser',$2,'SUCCESS','CREDENTIALS_VERIFIED',$3,$4::jsonb)`,
      [
        randomUUID(),
        user,
        randomUUID(),
        JSON.stringify({ accountFingerprint: 'a'.repeat(64) }),
      ],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/** Native server identity is not the Docker-published loopback endpoint. */
export type RoleAuditParentIdentity = {
  database: string;
  databaseOid: string;
  databaseOwner: string;
  ownerOid: string;
  actor: string;
  actorOid: string;
  host: string | null;
  port: number | null;
  systemIdentifier: string;
};
export type RoleAuditParentProof = {
  identity: RoleAuditParentIdentity;
  sentinel: { payload: string }[];
};

function ownedRoleAuditParentUrl(ownerUrl: string) {
  const parentUrl = new URL(ownerUrl);
  assert.equal(parentUrl.protocol, 'postgresql:');
  assert.equal(parentUrl.hostname, '127.0.0.1');
  assert.equal(parentUrl.username, 'postgres');
  // node-postgres URI query options may override authority/DB settings. Even
  // an empty query or fragment is unnecessary in a known synthetic owner URL.
  assert(
    parentUrl.search === '' &&
      parentUrl.hash === '' &&
      !ownerUrl.includes('?') &&
      !ownerUrl.includes('#'),
    'Synthetic owner URL must not have query parameters or a fragment',
  );
  const port = Number(parentUrl.port);
  assert(
    Number.isInteger(port) && port > 1024 && port <= 65535 && port !== 5432,
    'A unique owned test PostgreSQL port is required',
  );
  const expectedParent = decodeURIComponent(parentUrl.pathname.slice(1));
  assert(
    expectedParent === 'postgres' ||
      /^stdu_(?:r1_018_test|role_audit_test)_[a-f0-9]{16}$/.test(
        expectedParent,
      ),
    'Only the known isolated test database is permitted',
  );
  return { parentUrl, expectedParent };
}

async function readRoleAuditServerIdentity(client: Client) {
  const { rows } = await client.query<RoleAuditParentIdentity>(`
    SELECT current_database() AS database, d.oid::text AS "databaseOid",
      d.datdba::regrole::text AS "databaseOwner", d.datdba::text AS "ownerOid",
      current_user AS actor, r.oid::text AS "actorOid",
      host(inet_server_addr()) AS host, inet_server_port() AS port,
      c.system_identifier::text AS "systemIdentifier"
    FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.rolname=current_user
    CROSS JOIN pg_catalog.pg_control_system() c WHERE d.datname=current_database()
  `);
  assert.equal(
    rows.length,
    1,
    'An exact native PostgreSQL identity is required',
  );
  return rows[0]!;
}

async function readRoleAuditParentProof(
  client: Client,
): Promise<RoleAuditParentProof> {
  const identity = await readRoleAuditServerIdentity(client);
  const { rows: sentinel } = await client.query<{ payload: string }>(
    "SELECT payload FROM fixture_sentinel.sentinel WHERE key='r1-002b'",
  );
  return { identity, sentinel };
}

function assertRoleAuditOwnerIdentity(
  identity: RoleAuditParentIdentity,
  expectedDatabase: string,
) {
  assert.equal(identity.database, expectedDatabase);
  assert.equal(identity.actor, 'postgres');
  assert.equal(identity.databaseOwner, 'postgres');
  assert.match(identity.databaseOid, /^[1-9]\d*$/);
  assert.match(identity.actorOid, /^[1-9]\d*$/);
  assert.equal(identity.ownerOid, identity.actorOid);
  assert(
    identity.host !== null && isIP(identity.host) !== 0,
    'Native server IP required',
  );
  assert(
    identity.port !== null &&
      Number.isInteger(identity.port) &&
      identity.port >= 1 &&
      identity.port <= 65535,
    'Native server port required',
  );
  assert.match(identity.systemIdentifier, /^[1-9]\d*$/);
}

/** No CREATE is reachable until the existing R1-002B owner connection and the
 * new admin connection prove the same owned cluster, role, database and
 * explicit fixture marker. Docker may report an internal address/5432 while
 * the client URL is a randomly mapped loopback port; that is never accepted
 * by address alone, only by exact equality to the verified owner reference. */
export async function createRoleAuditChildAfterProof(
  ownerUrl: string,
  reference: RoleAuditParentProof,
  candidate: RoleAuditParentProof,
  create: () => Promise<void>,
) {
  assert.equal(process.env.NODE_ENV, 'test');
  const { expectedParent } = ownedRoleAuditParentUrl(ownerUrl);
  const sentinel = [{ payload: 'must-survive-migration' }];
  assertRoleAuditOwnerIdentity(reference.identity, expectedParent);
  assert.deepEqual(
    reference.sentinel,
    sentinel,
    'Existing isolated R1-002B owner marker required',
  );
  assertRoleAuditOwnerIdentity(candidate.identity, expectedParent);
  assert.deepEqual(
    candidate.sentinel,
    sentinel,
    'Existing isolated R1-002B admin marker required',
  );
  assert.deepEqual(
    candidate.identity,
    reference.identity,
    'Exact same verified parent PostgreSQL cluster/database/role required',
  );
  await create();
}

/** Actual staged 14 -> 15 -> repeated Prisma migration in a fresh database
 * owned by the existing isolated R1-002B PG harness. Prior migration bytes
 * are copied unchanged; the new migration is appended only after the actual
 * populated baseline snapshot and negative validator proof. */
export async function verifyRoleAuditCompatUpgrade(
  ownerUrl: string,
  parentOwner: Client,
) {
  assert.equal(process.env.NODE_ENV, 'test');
  // Validate URL before opening any candidate connection. parentOwner is the
  // already connected, independently verified ownerPg of the R1-002B suite.
  const { parentUrl } = ownedRoleAuditParentUrl(ownerUrl);
  const reference = await readRoleAuditParentProof(parentOwner);
  const suffix = randomBytes(8).toString('hex');
  const database = `stdu_role_audit_upgrade_${suffix}`;
  const staged = new URL(parentUrl);
  staged.pathname = `/${database}`;
  staged.search = '';
  const admin = new Client({ connectionString: parentUrl.toString() });
  const conn = new Client({ connectionString: staged.toString() });
  const project = await mkdtemp(join(apiRoot, '.role-audit-compat-'));
  const targetMigrations = join(project, 'prisma', 'migrations');
  const configPath = join(project, 'prisma.config.ts');
  let created = false,
    connected = false,
    adminConnected = false;
  const deploy = async (label: string) => {
    try {
      await executeFile(
        process.execPath,
        [prismaCli, 'migrate', 'deploy', '--config', configPath],
        {
          cwd: apiRoot,
          env: { ...process.env, MIGRATION_DATABASE_URL: staged.toString() },
          timeout: 90_000,
          maxBuffer: 16 * 1024 * 1024,
        },
      );
    } catch (error) {
      const failure = error as {
        message?: string;
        stdout?: string;
        stderr?: string;
        stack?: string;
      };
      const secret = decodeURIComponent(staged.password);
      const redact = (value: string) => {
        let safe = secret ? value.replaceAll(secret, '[lab-password]') : value;
        if (staged.password)
          safe = safe.replaceAll(staged.password, '[lab-password]');
        return safe;
      };
      // Preserve the actual error for diagnostics, with disposable credentials
      // redacted from its printable fields as well as our message.
      for (const key of ['message', 'stdout', 'stderr', 'stack'] as const) {
        if (typeof failure[key] === 'string')
          failure[key] = redact(failure[key]);
      }
      const detail = [failure.message, failure.stdout, failure.stderr]
        .filter(Boolean)
        .join('\n');
      throw new Error(
        `${label}: staged Prisma deploy failed: ${detail.slice(-1600)}`,
        { cause: error },
      );
    }
  };
  try {
    await admin.connect();
    adminConnected = true;
    const candidate = await readRoleAuditParentProof(admin);
    await createRoleAuditChildAfterProof(
      ownerUrl,
      reference,
      candidate,
      async () => {
        await admin.query(`CREATE DATABASE "${database}"`);
        created = true;
      },
    );
    await conn.connect();
    connected = true;
    // Reconfirm the freshly created child's cluster and owner before any
    // marker/schema/data write. Cleanup remains on the verified admin socket.
    const child = await readRoleAuditServerIdentity(conn);
    assertRoleAuditOwnerIdentity(child, database);
    assert.notEqual(child.databaseOid, reference.identity.databaseOid);
    assert.deepEqual(
      {
        ...child,
        database: reference.identity.database,
        databaseOid: reference.identity.databaseOid,
      },
      reference.identity,
      'Fresh child must remain on the exact verified owner cluster',
    );
    await conn.query(`CREATE SCHEMA role_audit_compat_test_guard; REVOKE ALL ON SCHEMA role_audit_compat_test_guard FROM PUBLIC;
      CREATE TABLE role_audit_compat_test_guard.lab_identity(id text PRIMARY KEY);`);
    await conn.query(
      'INSERT INTO role_audit_compat_test_guard.lab_identity VALUES($1)',
      [suffix],
    );
    await conn.query("SET TIME ZONE 'UTC'");
    await mkdir(targetMigrations, { recursive: true });
    await copyFile(
      join(apiRoot, 'prisma', 'schema.prisma'),
      join(project, 'prisma', 'schema.prisma'),
    );
    if ((await readdir(migrationsRoot)).includes('migration_lock.toml'))
      await copyFile(
        join(migrationsRoot, 'migration_lock.toml'),
        join(targetMigrations, 'migration_lock.toml'),
      );
    await writeFile(
      configPath,
      `import {defineConfig,env} from 'prisma/config';\nexport default defineConfig({schema:'prisma/schema.prisma',migrations:{path:'prisma/migrations'},datasource:{url:env('MIGRATION_DATABASE_URL')}});\n`,
    );
    for (const name of roleAuditPriorMigrations)
      await cp(join(migrationsRoot, name), join(targetMigrations, name), {
        recursive: true,
      });
    await deploy('Prior exact fourteen migrations');
    const beforeLedger = await ledger(conn, roleAuditPriorMigrations);
    await seedOldProtectedRows(conn, suffix);
    await assertRoleAuditCodeParity(conn, false);
    const beforeTables = await tableSnapshot(conn);
    for (const table of [
      'staff_user',
      'permission',
      'role',
      'role_permission',
      'user_role',
      'staff_session',
      'audit_event',
    ])
      assert(
        beforeTables[table]!.count > 0,
        `${table} fixture must be nonempty`,
      );
    const beforeFunctions = await publicFunctionSnapshot(conn);
    const beforePrivileges = await tablePrivilegeSnapshot(conn);
    const beforeConstraints = await constraintSnapshot(conn);
    const target = beforeFunctions.filter(
      (row) => row.name === 'audit_event_valid_r1_002',
    );
    assert.equal(target.length, 1);
    const original = target[0]!.definition;
    assert.equal(
      original.split(anchor).length,
      2,
      'Unique historical literal anchor',
    );
    for (const code of repairedRoleAuditCodes)
      assert(!original.includes(`'${code}'`));
    const extended = original.replace(
      anchor,
      `${anchor},${repairedRoleAuditCodes.map((code) => `'${code}'`).join(',')}`,
    );

    await cp(
      join(migrationsRoot, roleAuditCompatMigration),
      join(targetMigrations, roleAuditCompatMigration),
      { recursive: true },
    );
    await deploy('Exact additive role-audit migration');
    const afterLedger = await ledger(conn, [
      ...roleAuditPriorMigrations,
      roleAuditCompatMigration,
    ]);
    assert.deepEqual(
      afterLedger.slice(0, -1),
      beforeLedger,
      'Every prior migration history row is unchanged',
    );
    await assertRoleAuditCodeParity(conn, true);
    assert.deepEqual(
      await tableSnapshot(conn),
      beforeTables,
      'Complete public table row snapshots unchanged',
    );
    assert.deepEqual(
      await tablePrivilegeSnapshot(conn),
      beforePrivileges,
      'Table privileges/owners unchanged',
    );
    assert.deepEqual(
      await constraintSnapshot(conn),
      beforeConstraints,
      'Existing constraints unchanged',
    );
    const expectedFunctions = beforeFunctions.map((row) =>
      row.name === 'audit_event_valid_r1_002'
        ? { ...row, definition: extended }
        : row,
    );
    assert.deepEqual(
      await publicFunctionSnapshot(conn),
      expectedFunctions,
      'Only exact fourteen literal values added to retained validator; all wrappers/OIDs/ACL/owners unchanged',
    );

    await deploy('Repeat exact additive ledger');
    assert.deepEqual(
      await ledger(conn, [
        ...roleAuditPriorMigrations,
        roleAuditCompatMigration,
      ]),
      afterLedger,
    );
    assert.deepEqual(await tableSnapshot(conn), beforeTables);
    assert.deepEqual(await publicFunctionSnapshot(conn), expectedFunctions);
    assert.deepEqual(
      (
        await conn.query(
          'SELECT id FROM role_audit_compat_test_guard.lab_identity',
        )
      ).rows,
      [{ id: suffix }],
    );
    console.log(
      'PASS role-audit compat staged 14→15: actual prior rejection, exact finite add/remove repair, unchanged complete tables/privileges/wrappers/ledger, repeat no-op',
    );
  } finally {
    try {
      if (connected) await conn.end();
    } finally {
      try {
        if (created)
          await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
      } finally {
        try {
          if (adminConnected) await admin.end();
        } finally {
          await rm(project, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
          });
        }
      }
    }
  }
}
