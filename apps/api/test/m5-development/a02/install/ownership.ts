/** A02-P isolated owner/runtime target proof. Never a production installer. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  assertM5DevDsn,
  type M5DevInstanceReceipt,
} from '../../install/ownership.js';

export const A02_PROFILE = 'a02-v1' as const;
export const A01_A02_PREIMAGE =
  '6a8852dd0ecfedc8d7d1491795a62f8affbc97892dedd688f906165fbd9db413';
export const A01_A02_OBJECTS = 578;
const files = {
  guard: '00-guard-registry.sql',
  a01: '01-costing-draft.sql',
  preimage: '03-procurement-preimage.sql',
  a02: '03-procurement-calculation.sql',
} as const;
const pinnedSql = {
  guard: '13745eed772f883369a060b132bbc2aaa3174c6a12eebbd7629ed13776522ab7',
  a01: '85a3f36dd76209a24c5c4b0e786ec2253cfd55aa8cc4746f80bc8455c586b5fd',
  preimage: 'e705f1e234ff7d40673ff80cb8e18abbdb9540ab29068c83623b89cf2046c129',
  a02: '34cd9eb01b654831222d84cad7c2964d06c88d4bee1df738cac9c5c84b8f6671',
};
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
export type A02Receipt = Readonly<{
  a01: M5DevInstanceReceipt;
  a02Nonce: string;
}>;
type Role = 'postgres' | 'stdu_runtime' | 'm5dev_fixture';
type Queryable = {
  query(
    sql: string,
    args?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
};
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function deny(): never {
  throw Error('A02_OWNED_TARGET_UNVERIFIED');
}
function require(value: unknown): asserts value {
  if (!value) deny();
}
function exact(value: unknown, pattern: RegExp): boolean {
  return (
    typeof value === 'string' && !value.endsWith('\n') && pattern.test(value)
  );
}
function validate(r: A02Receipt) {
  require(
    r &&
      typeof r === 'object' &&
      Reflect.ownKeys(r).length === 2 &&
      Object.hasOwn(r, 'a01') &&
      Object.hasOwn(r, 'a02Nonce'),
  );
  const a = r.a01;
  require(
    a &&
      typeof a === 'object' &&
      Reflect.ownKeys(a).length === keys.length &&
      keys.every((k) => Object.hasOwn(a, k)) &&
      exact(a.runId, uuid) &&
      exact(a.systemIdentifier, /^[1-9][0-9]{9,24}$/) &&
      exact(a.databaseOid, /^[1-9][0-9]{0,9}$/) &&
      a.databaseName === 'stdu_m5_a01_test' &&
      a.ownerRole === 'postgres' &&
      a.runtimeRole === 'stdu_runtime' &&
      a.fixtureRole === 'm5dev_fixture' &&
      a.host === '127.0.0.1' &&
      Number.isSafeInteger(a.port) &&
      a.port >= 1025 &&
      a.port <= 65535 &&
      a.port !== 5432 &&
      exact(
        a.postmasterStartedAt,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/,
      ) &&
      exact(a.markerNonce, hex) &&
      exact(r.a02Nonce, hex) &&
      r.a02Nonce !== a.markerNonce,
  );
  return r;
}
function profile() {
  require(
    process.env.APP_ENV === 'development' &&
      process.env.NODE_ENV === 'test' &&
      process.env.M5_DEVELOPMENT_ISOLATED === A02_PROFILE &&
      process.env.INQUIRY_PUBLIC_ENABLED !== 'true' &&
      !Object.keys(process.env).some(
        (k) =>
          /^(?:M46_|M4_ISOLATED|SEC_API_|PG[A-Z0-9_]+$)/.test(k) &&
          process.env[k] !== undefined,
      ),
  );
}
const digest = (x: string | Buffer) =>
  createHash('sha256').update(x).digest('hex');
function markerInfo(r: A02Receipt) {
  const a = validate(r).a01;
  const parentDigest = digest(
    JSON.stringify(['stdu:m5-a01:owned:v1', ...keys.map((k) => a[k])]),
  );
  const a02Digest = digest(
    JSON.stringify(['stdu:m5-a02:procurement:v1', parentDigest, r.a02Nonce]),
  );
  return { parentDigest, a02Digest };
}
async function sqlFile(name: keyof typeof files) {
  const bytes = await readFile(
    new URL('../../../../prisma/m5-isolated/' + files[name], import.meta.url),
  );
  require(digest(bytes) === pinnedSql[name]);
  return bytes;
}
async function one(c: Queryable, sql: string, args: unknown[] = []) {
  const x = (await c.query(sql, args)).rows;
  require(x.length === 1 && x[0]);
  return x[0];
}
const identitySQL = `SELECT current_database()::text AS "databaseName",d.oid::text AS "databaseOid",pg_get_userbyid(d.datdba)::text AS "databaseOwner",
 current_user::text AS "currentRole",session_user::text AS "sessionRole",host(inet_server_addr()) AS host,inet_server_port() AS port,
 to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postmasterStartedAt",
 NOT pg_is_in_recovery() AS primary,current_setting('server_version_num')::integer AS version
 FROM pg_database d WHERE d.datname=current_database()`;
async function identity(c: Queryable, r: A02Receipt, role: Role) {
  profile();
  const a = validate(r).a01;
  const x = await one(c, identitySQL);
  require(
    x.databaseName === a.databaseName &&
      x.databaseOid === a.databaseOid &&
      x.databaseOwner === a.ownerRole &&
      x.currentRole === role &&
      x.sessionRole === role &&
      x.host === a.host &&
      x.port === a.port &&
      x.postmasterStartedAt === a.postmasterStartedAt &&
      x.primary === true &&
      x.version === 180006,
  );
}
const restrictedRolesSQL = `SELECT count(*)::integer AS valid FROM pg_roles p WHERE p.rolname IN ('stdu_runtime','m5dev_fixture')
 AND p.rolcanlogin AND NOT p.rolsuper AND NOT p.rolcreatedb AND NOT p.rolcreaterole AND NOT p.rolinherit AND NOT p.rolreplication AND NOT p.rolbypassrls
 AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=p.oid OR m.roleid=p.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_shdepend s WHERE s.refclassid='pg_authid'::regclass AND s.refobjid=p.oid AND s.deptype='o')
 AND has_database_privilege(p.oid,current_database(),'CONNECT') AND NOT has_database_privilege(p.oid,current_database(),'CREATE,TEMP')
 AND NOT has_schema_privilege(p.oid,'public','CREATE') AND NOT has_schema_privilege(p.oid,'m5dev','CREATE')
 AND NOT has_function_privilege(p.oid,'pg_catalog.pg_control_system()','EXECUTE')`;
const markerSQL = `SELECT singleton,run_id::text AS "runId",marker_digest AS "markerDigest",system_identifier AS "systemIdentifier",database_oid AS "databaseOid",
 database_name AS "databaseName",owner_role AS "ownerRole",runtime_role AS "runtimeRole",fixture_role AS "fixtureRole",server_host AS host,server_port AS port,
 postmaster_started_at AS "postmasterStartedAt" FROM m5dev.instance_marker`;
async function ownerIdentity(c: Queryable, r: A02Receipt) {
  await identity(c, r, 'postgres');
  const a = r.a01;
  require(
    (
      await one(
        c,
        'SELECT system_identifier::text AS id FROM pg_control_system()',
      )
    ).id === a.systemIdentifier,
  );
  require((await one(c, restrictedRolesSQL)).valid === 2);
  const m = await one(c, markerSQL);
  require(
    m.singleton === true &&
      m.markerDigest === markerInfo(r).parentDigest &&
      keys.filter((k) => k !== 'markerNonce').every((k) => m[k] === a[k]),
  );
}
/** Fingerprint explicitly pinned A01 catalog, never infer authority from a target's answer. */
export async function inspectA01PreimageForA02(c: Queryable) {
  const sql = (await sqlFile('preimage')).toString('utf8');
  return one(c, sql);
}
async function exactPreimage(c: Queryable, r: A02Receipt) {
  await ownerIdentity(c, r);
  const x = await inspectA01PreimageForA02(c);
  require(x.fingerprint === A01_A02_PREIMAGE && x.objects === A01_A02_OBJECTS);
  require(
    (
      await one(
        c,
        `SELECT NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend') AS quiescent`,
      )
    ).quiescent === true,
  );
  require(
    (
      await one(
        c,
        "SELECT to_regclass('m5dev.a02_marker') IS NULL AND to_regclass('m5dev.structure_marker') IS NULL AS absent",
      )
    ).absent === true,
  );
}
const lockSQL = `LOCK TABLE m5dev.instance_marker,m5dev.fixture_basis,m5dev.fixture_seller_profile,m5dev.fixture_occurrence,m5dev.fixture_offer_revision,
 m5dev.costing_root,m5dev.draft_version,m5dev.occurrence,m5dev.choice_receipt,m5dev.choice_binding,m5dev.command_receipt,public.permission,public.audit_event IN ACCESS EXCLUSIVE MODE`;
const newMarkerSQL = `SELECT singleton,profile,parent_digest AS "parentDigest",a02_digest AS "a02Digest",run_id::text AS "runId",
 system_identifier AS "systemIdentifier",database_oid AS "databaseOid",database_name AS "databaseName",server_host AS host,server_port AS port,
 postmaster_started_at AS "postmasterStartedAt" FROM m5dev.a02_marker`;
async function checkNewMarker(c: Queryable, r: A02Receipt) {
  const m = await one(c, newMarkerSQL),
    info = markerInfo(r),
    a = r.a01;
  require(
    m.singleton === true &&
      m.profile === A02_PROFILE &&
      m.parentDigest === info.parentDigest &&
      m.a02Digest === info.a02Digest &&
      (
        [
          'runId',
          'systemIdentifier',
          'databaseOid',
          'databaseName',
          'host',
          'port',
          'postmasterStartedAt',
        ] as const
      ).every((k) => m[k] === a[k]),
  );
}
export async function assertA02OwnerTarget(c: Queryable, r: A02Receipt) {
  try {
    await ownerIdentity(c, r);
    await checkNewMarker(c, r);
  } catch {
    deny();
  }
}
/** Restricted role proves new marker and actual database; no owner credentials or old marker access. */
export async function assertA02ReadTarget(
  c: Queryable,
  r: A02Receipt,
  role: 'stdu_runtime' | 'm5dev_fixture',
) {
  try {
    await identity(c, r, role);
    require(
      (
        await one(
          c,
          `SELECT p.rolcanlogin AND NOT p.rolsuper AND NOT p.rolcreatedb AND NOT p.rolcreaterole AND NOT p.rolinherit AND NOT p.rolreplication AND NOT p.rolbypassrls
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=p.oid OR m.roleid=p.oid)
      AND NOT EXISTS(SELECT 1 FROM pg_shdepend s WHERE s.refclassid='pg_authid'::regclass AND s.refobjid=p.oid AND s.deptype='o')
      AND NOT has_database_privilege(current_user,current_database(),'CREATE,TEMP') AND NOT has_schema_privilege(current_user,'public','CREATE')
      AND NOT has_schema_privilege(current_user,'m5dev','CREATE') AND NOT has_function_privilege(current_user,'pg_catalog.pg_control_system()','EXECUTE')
      AND NOT has_table_privilege(current_user,'m5dev.instance_marker','SELECT') AND NOT has_any_column_privilege(current_user,'m5dev.instance_marker','SELECT')
      AND has_table_privilege(current_user,'m5dev.a02_marker','SELECT')
      AND NOT has_table_privilege(current_user,'m5dev.a02_marker','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege(current_user,'m5dev.a02_marker','INSERT,UPDATE,REFERENCES')
      AND EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='m5dev' AND c.relname='a02_marker' AND c.relkind='r' AND pg_get_userbyid(c.relowner)='postgres') AS valid
      FROM pg_roles p WHERE p.rolname=current_user`,
        )
      ).valid === true,
    );
    await checkNewMarker(c, r);
  } catch {
    deny();
  }
}
/** Transaction-scoped owner-only upgrade. No live/ordinary target and no mixed writer.
 * rollbackWitness is an explicit test-only late failure after completed DDL, before commit. */
export async function installA02Profile(
  c: Queryable,
  r: A02Receipt,
  rollbackWitness = false,
) {
  let begun = false,
    lateWitness = false;
  try {
    profile();
    validate(r);
    const [, , a02] = await Promise.all([
      sqlFile('guard'),
      sqlFile('a01'),
      sqlFile('a02'),
      sqlFile('preimage'),
    ]);
    await c.query('BEGIN');
    begun = true;
    await c.query(
      "SET LOCAL search_path=pg_catalog,public; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';",
    );
    await exactPreimage(c, r);
    await c.query(lockSQL);
    await exactPreimage(c, r);
    const { markerNonce: _nonce, ...a } = r.a01;
    void _nonce;
    await c.query("SELECT set_config('m5dev.a02_install',$1,true)", [
      JSON.stringify({
        ...a,
        ...markerInfo(r),
        profile: A02_PROFILE,
        preimage: A01_A02_PREIMAGE,
      }),
    ]);
    await c.query(a02.toString('utf8'));
    await ownerIdentity(c, r);
    await checkNewMarker(c, r);
    if (rollbackWitness) {
      lateWitness = true;
      await c.query('SELECT 1/0');
    }
    await c.query('COMMIT');
    begun = false;
  } catch (error) {
    if (begun) await c.query('ROLLBACK').catch(() => undefined);
    if (lateWitness && (error as { code?: unknown })?.code === '22012')
      throw Error('A02_LATE_ROLLBACK_WITNESS', { cause: error });
    throw Error('A02_OWNED_TARGET_UNVERIFIED', { cause: error });
  }
}

export async function assertA02RuntimeTarget(
  tx: {
    $queryRawUnsafe<T = unknown>(sql: string, ...args: unknown[]): Promise<T>;
  },
  r: A02Receipt,
) {
  return assertA02ReadTarget(
    {
      query: async (sql, args = []) => ({
        rows: await tx.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...args),
      }),
    },
    r,
    'stdu_runtime',
  );
}
export async function assertA02FixtureTarget(c: Queryable, r: A02Receipt) {
  return assertA02ReadTarget(c, r, 'm5dev_fixture');
}
/** Quiescent owner target and exact catalog preimage prior to DDL. */
export async function assertA02UpgradeTarget(c: Queryable, r: A02Receipt) {
  try {
    await exactPreimage(c, r);
  } catch {
    deny();
  }
}

export function assertA02Dsn(dsn: string, r: A02Receipt, role: Role) {
  profile();
  validate(r);
  assertM5DevDsn(dsn, r.a01, role);
}
