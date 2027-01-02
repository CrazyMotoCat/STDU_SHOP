/** Test/sandbox only. The caller owns an independently created native cluster. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const M5_DEV_DATABASE = 'stdu_m5_a01_test' as const;
export const M5_DEV_OWNER = 'postgres' as const;
export const M5_DEV_RUNTIME = 'stdu_runtime' as const;
export const M5_DEV_FIXTURE = 'm5dev_fixture' as const;
export type M5DevInstanceReceipt = Readonly<{
  runId: string;
  systemIdentifier: string;
  databaseOid: string;
  databaseName: typeof M5_DEV_DATABASE;
  ownerRole: typeof M5_DEV_OWNER;
  runtimeRole: typeof M5_DEV_RUNTIME;
  fixtureRole: typeof M5_DEV_FIXTURE;
  host: '127.0.0.1';
  port: number;
  postmasterStartedAt: string;
  markerNonce: string;
}>;
type PgQueryable = {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
};
type PrismaQueryable = {
  $queryRawUnsafe<T = unknown>(sql: string, ...args: unknown[]): Promise<T>;
};
type Role = typeof M5_DEV_OWNER | typeof M5_DEV_RUNTIME | typeof M5_DEV_FIXTURE;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const keys = [
  'runId',
  'systemIdentifier',
  'databaseOid',
  'databaseName',
  'ownerRole',
  'runtimeRole',
  'fixtureRole',
  'host',
  'port',
  'postmasterStartedAt',
  'markerNonce',
] as const;
function deny(): never {
  throw new Error('A01_OWNED_TARGET_UNVERIFIED');
}
function require(value: unknown): asserts value {
  if (!value) deny();
}
function exactString(
  value: unknown,
  pattern: RegExp,
  len?: number,
): value is string {
  return (
    typeof value === 'string' &&
    (len === undefined || value.length === len) &&
    pattern.test(value) &&
    !value.endsWith('\n')
  );
}
function validated(receipt: M5DevInstanceReceipt) {
  require(
    receipt &&
      typeof receipt === 'object' &&
      !Array.isArray(receipt) &&
      Reflect.ownKeys(receipt).length === keys.length &&
      keys.every((k) => Object.hasOwn(receipt, k)) &&
      exactString(receipt.runId, UUID, 36) &&
      exactString(receipt.systemIdentifier, /^[1-9][0-9]{9,24}$/) &&
      exactString(receipt.databaseOid, /^[1-9][0-9]{0,9}$/) &&
      receipt.databaseName === M5_DEV_DATABASE &&
      receipt.ownerRole === M5_DEV_OWNER &&
      receipt.runtimeRole === M5_DEV_RUNTIME &&
      receipt.fixtureRole === M5_DEV_FIXTURE &&
      receipt.host === '127.0.0.1' &&
      Number.isSafeInteger(receipt.port) &&
      receipt.port >= 1025 &&
      receipt.port <= 65535 &&
      receipt.port !== 5432 &&
      exactString(receipt.postmasterStartedAt, STAMP, 27) &&
      exactString(receipt.markerNonce, HEX64, 64),
  );
  return receipt;
}
function markerDigest(receipt: M5DevInstanceReceipt) {
  const r = validated(receipt);
  return createHash('sha256')
    .update(JSON.stringify(['stdu:m5-a01:owned:v1', ...keys.map((k) => r[k])]))
    .digest('hex');
}
function assertInstallerProfile(env: NodeJS.ProcessEnv = process.env) {
  require(
    env.APP_ENV === 'development' &&
      env.NODE_ENV === 'test' &&
      env.M5_DEVELOPMENT_ISOLATED === 'a01-v1' &&
      !Object.keys(env).some(
        (k) =>
          /^(?:M46_|M4_ISOLATED|SEC_API_|PG[A-Z0-9_]+$)/.test(k) &&
          env[k] !== undefined,
      ) &&
      env.INQUIRY_PUBLIC_ENABLED !== 'true',
  );
}
function safe<T>(work: () => Promise<T>): Promise<T> {
  return work().catch(() => deny());
}
/** Validate explicit test DSN before opening connections. Actual server/role/boot
 * checks below remain mandatory. No URL query options or PG routing overrides. */
export function assertM5DevDsn(
  dsn: string,
  receipt: M5DevInstanceReceipt,
  role: Role,
  env: NodeJS.ProcessEnv = process.env,
) {
  validated(receipt);
  require(
    !Object.entries(env).some(
      ([k, v]) =>
        v !== undefined &&
        /^PG(?:HOST|HOSTADDR|PORT|DATABASE|USER|PASSWORD|PASSFILE|SERVICE|SERVICEFILE|OPTIONS|SSL.*|TARGETSESSIONATTRS)$/i.test(
          k,
        ),
    ),
  );
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    deny();
  }
  require(
    url.protocol === 'postgresql:' &&
      url.hostname === '127.0.0.1' &&
      url.port === String(receipt.port) &&
      url.pathname === '/' + M5_DEV_DATABASE &&
      url.username === role &&
      url.password.length >= 32 &&
      !url.search &&
      !url.hash,
  );
}

const nativeIdentitySQL = `
 SELECT current_database()::text AS "databaseName",d.oid::text AS "databaseOid",
 pg_get_userbyid(d.datdba)::text AS "databaseOwner",current_user::text AS "currentRole",session_user::text AS "sessionRole",
 host(inet_server_addr()) AS host,inet_server_port() AS port,
 to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postmasterStartedAt",
 NOT pg_is_in_recovery() AS primary,current_setting('server_version_num')::integer /10000 AS major
 FROM pg_database d WHERE d.datname=current_database()`;
const ownerRolesSQL = `
 SELECT count(*)::integer AS "validRoles"
 FROM pg_roles p WHERE p.rolname IN ('stdu_runtime','m5dev_fixture')
 AND p.rolcanlogin AND NOT p.rolsuper AND NOT p.rolcreatedb AND NOT p.rolcreaterole AND NOT p.rolinherit AND NOT p.rolreplication AND NOT p.rolbypassrls
 AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=p.oid OR m.roleid=p.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_shdepend s WHERE s.refclassid='pg_authid'::regclass AND s.refobjid=p.oid AND s.deptype='o')
 AND has_database_privilege(p.oid,current_database(),'CONNECT')
 AND NOT has_database_privilege(p.oid,current_database(),'CREATE,TEMP')
 AND NOT has_schema_privilege(p.oid,'public','CREATE')
 AND NOT has_function_privilege(p.oid,'pg_catalog.pg_control_system()','EXECUTE')`;
function assertActual(
  rows: Record<string, unknown>[],
  receipt: M5DevInstanceReceipt,
  role: Role,
) {
  const x = rows[0];
  require(
    rows.length === 1 &&
      x &&
      x.databaseName === receipt.databaseName &&
      x.databaseOid === receipt.databaseOid &&
      x.databaseOwner === receipt.ownerRole &&
      x.currentRole === role &&
      x.sessionRole === role &&
      x.host === receipt.host &&
      x.port === receipt.port &&
      x.postmasterStartedAt === receipt.postmasterStartedAt &&
      x.primary === true &&
      x.major === 18,
  );
}

/** Same connected owner handle BEFORE any baseline/marker DDL. Requires a
 * fresh owned instance with no A01 namespace. This receipt is produced only
 * by an explicitly owned test cluster runner, never by introspecting arbitrary
 * database URLs and treating their answers as trust. */
export async function assertM5DevOwnerTarget(
  client: PgQueryable,
  receipt: M5DevInstanceReceipt,
): Promise<void> {
  assertInstallerProfile();
  validated(receipt);
  return safe(async () => {
    assertActual(
      (await client.query(nativeIdentitySQL)).rows,
      receipt,
      M5_DEV_OWNER,
    );
    const sys = (
      await client.query(
        'SELECT system_identifier::text AS id FROM pg_control_system()',
      )
    ).rows;
    require(sys.length === 1 && sys[0]?.id === receipt.systemIdentifier);
    const roles = (await client.query(ownerRolesSQL)).rows;
    require(roles.length === 1 && roles[0]?.validRoles === 2);
    const ns = (
      await client.query(
        "SELECT nspname FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','pg_toast','information_schema') ORDER BY nspname",
      )
    ).rows;
    require(ns.length === 1 && ns[0]?.nspname === 'public');
  });
}
const markerSQL = `
 SELECT singleton,run_id::text AS "runId",marker_digest AS "markerDigest",system_identifier AS "systemIdentifier",
 database_oid AS "databaseOid",database_name AS "databaseName",owner_role AS "ownerRole",runtime_role AS "runtimeRole",fixture_role AS "fixtureRole",
 server_host AS host,server_port AS port,postmaster_started_at AS "postmasterStartedAt"
 FROM m5dev.instance_marker`;
function assertMarker(
  rows: Record<string, unknown>[],
  receipt: M5DevInstanceReceipt,
) {
  const r = rows[0];
  require(
    rows.length === 1 &&
      r &&
      r.singleton === true &&
      r.markerDigest === markerDigest(receipt) &&
      keys.filter((k) => k !== 'markerNonce').every((k) => r[k] === receipt[k]),
  );
}

const restrictedSQL = `
 SELECT
 p.rolcanlogin AND NOT p.rolsuper AND NOT p.rolcreatedb AND NOT p.rolcreaterole AND NOT p.rolinherit AND NOT p.rolreplication AND NOT p.rolbypassrls
 AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=p.oid OR m.roleid=p.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_shdepend s WHERE s.refclassid='pg_authid'::regclass AND s.refobjid=p.oid AND s.deptype='o')
 AND NOT has_database_privilege(current_user,current_database(),'CREATE,TEMP')
 AND NOT has_schema_privilege(current_user,'public','CREATE')
 AND NOT has_schema_privilege(current_user,'m5dev','CREATE')
 AND NOT has_function_privilege(current_user,'pg_catalog.pg_control_system()','EXECUTE')
 AND has_table_privilege(current_user,'m5dev.instance_marker','SELECT')
 AND NOT has_table_privilege(current_user,'m5dev.instance_marker','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 AND NOT has_any_column_privilege(current_user,'m5dev.instance_marker','INSERT,UPDATE,REFERENCES')
 AND EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='m5dev' AND c.relname='instance_marker'
    AND c.relkind='r' AND pg_get_userbyid(c.relowner)='postgres') AS restricted
 FROM pg_roles p WHERE p.rolname=current_user`;
async function assertRestrictedTarget(
  query: (sql: string) => Promise<Record<string, unknown>[]>,
  receipt: M5DevInstanceReceipt,
  role: Role,
) {
  assertInstallerProfile();
  validated(receipt);
  await safe(async () => {
    assertActual(await query(nativeIdentitySQL), receipt, role);
    const restricted = await query(restrictedSQL);
    require(restricted.length === 1 && restricted[0]?.restricted === true);
    assertMarker(await query(markerSQL), receipt);
  });
}

/** Actual Prisma runtime connection (no extra control-system grants). */
export function assertM5DevRuntimeTarget(
  db: PrismaQueryable,
  receipt: M5DevInstanceReceipt,
): Promise<void> {
  return assertRestrictedTarget(
    (sql) => db.$queryRawUnsafe<Record<string, unknown>[]>(sql),
    receipt,
    M5_DEV_RUNTIME,
  );
}
export function assertM5DevFixtureTarget(
  client: PgQueryable,
  receipt: M5DevInstanceReceipt,
): Promise<void> {
  return assertRestrictedTarget(
    async (sql) => (await client.query(sql)).rows,
    receipt,
    M5_DEV_FIXTURE,
  );
}

/** Single-owner transaction; guard, permissions, CHECK wrapping, marker and
 * actual M5 tables either all commit or all roll back. Never run as production
 * migrations or accept test credentials from an HTTP request. */
export async function installM5DevSchema(
  client: PgQueryable,
  receipt: M5DevInstanceReceipt,
): Promise<void> {
  validated(receipt);
  const files = await Promise.all([
    readFile(
      new URL(
        '../../../prisma/m5-isolated/00-guard-registry.sql',
        import.meta.url,
      ),
      'utf8',
    ),
    readFile(
      new URL(
        '../../../prisma/m5-isolated/01-costing-draft.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  ]);
  let begun = false;
  try {
    await client.query('BEGIN');
    begun = true;
    await client.query(
      "SET LOCAL search_path=pg_catalog,public; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';",
    );
    await assertM5DevOwnerTarget(client, receipt);
    await client.query(
      'LOCK TABLE public.audit_event,public.permission IN ACCESS EXCLUSIVE MODE',
    );
    await assertM5DevOwnerTarget(client, receipt);
    const { markerNonce: _nonce, ...identity } = receipt;
    void _nonce;
    await client.query("SELECT set_config('m5dev.instance_install',$1,true)", [
      JSON.stringify({ ...identity, markerDigest: markerDigest(receipt) }),
    ]);
    for (const sql of files) await client.query(sql);
    assertMarker((await client.query(markerSQL)).rows, receipt);
    await client.query('COMMIT');
    begun = false;
  } catch {
    if (begun) await client.query('ROLLBACK').catch(() => undefined);
    deny();
  }
}
