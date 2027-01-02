/** A02-C isolated owner/runtime target proof. Never a production installer. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assertM5DevDsn } from '../../../install/ownership.js';
import type { A02Receipt } from '../../install/ownership.js';

export const A02_C_PROFILE = 'a02-c-v1' as const;
export const A02_C_PREIMAGE =
  'a6ce2e73ea05d6f5310debf66a9a2fa46d19a204e3863041bc776af9f31eaec7';
export const A02_C_OBJECTS = 1061;
const files = {
  guard: '00-guard-registry.sql',
  a01: '01-costing-draft.sql',
  pPreimage: '03-procurement-preimage.sql',
  preimage: '04-cost-composition-preimage.sql',
  a02: '03-procurement-calculation.sql',
  c04: '04-cost-composition-calculation.sql',
} as const;
const pinnedSql = {
  guard: '13745eed772f883369a060b132bbc2aaa3174c6a12eebbd7629ed13776522ab7',
  a01: '85a3f36dd76209a24c5c4b0e786ec2253cfd55aa8cc4746f80bc8455c586b5fd',
  pPreimage: 'e705f1e234ff7d40673ff80cb8e18abbdb9540ab29068c83623b89cf2046c129',
  preimage: 'f046aae049aa6e6b208a7b41eeaf8fb42e5142f00a908d0f599935cf18e43da9',
  a02: '34cd9eb01b654831222d84cad7c2964d06c88d4bee1df738cac9c5c84b8f6671',
  c04: '179ff23e7a239f0b0d1d4034113afe22a9c2aca1fb2ada6aefd98aa3b4221cda',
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
export type A02CReceipt = Readonly<{
  a02: A02Receipt;
  cNonce: string;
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
  throw Error('A02_C_OWNED_TARGET_UNVERIFIED');
}
function require(value: unknown): asserts value {
  if (!value) deny();
}
function exact(value: unknown, pattern: RegExp): boolean {
  return (
    typeof value === 'string' && !value.endsWith('\n') && pattern.test(value)
  );
}
function validate(r: A02CReceipt) {
  require(
    r &&
      typeof r === 'object' &&
      Reflect.ownKeys(r).length === 2 &&
      Object.hasOwn(r, 'a02') &&
      Object.hasOwn(r, 'cNonce'),
  );
  require(
    r.a02 &&
      typeof r.a02 === 'object' &&
      Reflect.ownKeys(r.a02).length === 2 &&
      Object.hasOwn(r.a02, 'a01') &&
      Object.hasOwn(r.a02, 'a02Nonce'),
  );
  const a = r.a02.a01;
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
      exact(r.a02.a02Nonce, hex) &&
      r.a02.a02Nonce !== a.markerNonce &&
      exact(r.cNonce, hex) &&
      r.cNonce !== a.markerNonce &&
      r.cNonce !== r.a02.a02Nonce,
  );
  return r;
}
function profile() {
  require(
    process.env.APP_ENV === 'development' &&
      process.env.NODE_ENV === 'test' &&
      process.env.M5_DEVELOPMENT_ISOLATED === A02_C_PROFILE &&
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
function markerInfo(r: A02CReceipt) {
  const a = validate(r).a02.a01;
  const parentDigest = digest(
    JSON.stringify(['stdu:m5-a01:owned:v1', ...keys.map((k) => a[k])]),
  );
  const a02Digest = digest(
    JSON.stringify([
      'stdu:m5-a02:procurement:v1',
      parentDigest,
      r.a02.a02Nonce,
    ]),
  );
  const cDigest = digest(
    JSON.stringify(['stdu:m5-a02-c:composition:v1', a02Digest, r.cNonce]),
  );
  return { parentDigest, a02Digest, cDigest };
}
async function sqlFile(name: keyof typeof files) {
  const bytes = await readFile(
    new URL(
      '../../../../../prisma/m5-isolated/' + files[name],
      import.meta.url,
    ),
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
async function identity(c: Queryable, r: A02CReceipt, role: Role) {
  profile();
  const a = validate(r).a02.a01;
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
async function ownerIdentity(c: Queryable, r: A02CReceipt) {
  await identity(c, r, 'postgres');
  const a = r.a02.a01;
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
  const p = await one(
    c,
    `SELECT singleton,profile,parent_digest AS "parentDigest",a02_digest AS "a02Digest",run_id::text AS "runId",system_identifier AS "systemIdentifier",database_oid AS "databaseOid",database_name AS "databaseName",server_host AS host,server_port AS port,postmaster_started_at AS "postmasterStartedAt" FROM m5dev.a02_marker`,
  );
  const info = markerInfo(r);
  require(
    p.singleton === true &&
      p.profile === 'a02-v1' &&
      p.parentDigest === info.parentDigest &&
      p.a02Digest === info.a02Digest &&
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
      ).every((k) => p[k] === a[k]),
  );
}
/** Fingerprint explicitly pinned A02 catalog, never infer authority from a target's answer. */
export async function inspectA02PreimageForC(c: Queryable) {
  const sql = (await sqlFile('preimage')).toString('utf8');
  return one(c, sql);
}
async function exactPreimage(c: Queryable, r: A02CReceipt) {
  await ownerIdentity(c, r);
  const x = await inspectA02PreimageForC(c);
  require(x.fingerprint === A02_C_PREIMAGE && x.objects === A02_C_OBJECTS);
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
        "SELECT to_regclass('m5dev.a02_c_marker') IS NULL AND to_regclass('m5dev.structure_marker') IS NULL AS absent",
      )
    ).absent === true,
  );
}
const lockSQL = `LOCK TABLE m5dev.instance_marker,m5dev.fixture_basis,m5dev.fixture_seller_profile,m5dev.fixture_occurrence,m5dev.fixture_offer_revision,
 m5dev.costing_root,m5dev.draft_version,m5dev.occurrence,m5dev.choice_receipt,m5dev.choice_binding,m5dev.command_receipt,m5dev.a02_marker,m5dev.fixture_a02_policy,m5dev.fixture_a02_offer_revision,m5dev.a02_choice_receipt,m5dev.a02_choice_binding,m5dev.calculation_version,m5dev.calculation_line,m5dev.calculation_scope,m5dev.calculation_command_receipt,public.permission,public.audit_event IN ACCESS EXCLUSIVE MODE`;
const newMarkerSQL = `SELECT singleton,profile,parent_digest AS "parentDigest",c_digest AS "cDigest",run_id::text AS "runId",
 system_identifier AS "systemIdentifier",database_oid AS "databaseOid",database_name AS "databaseName",server_host AS host,server_port AS port,
 postmaster_started_at AS "postmasterStartedAt" FROM m5dev.a02_c_marker`;
async function checkNewMarker(c: Queryable, r: A02CReceipt) {
  const m = await one(c, newMarkerSQL),
    info = markerInfo(r),
    a = r.a02.a01;
  require(
    m.singleton === true &&
      m.profile === A02_C_PROFILE &&
      m.parentDigest === info.a02Digest &&
      m.cDigest === info.cDigest &&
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
export async function assertA02COwnerTarget(c: Queryable, r: A02CReceipt) {
  try {
    await ownerIdentity(c, r);
    await checkNewMarker(c, r);
  } catch {
    deny();
  }
}
/** Restricted role proves new marker and actual database; no owner credentials or old marker access. */
export async function assertA02CReadTarget(
  c: Queryable,
  r: A02CReceipt,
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
      AND NOT has_table_privilege(current_user,'m5dev.a02_marker','SELECT') AND NOT has_any_column_privilege(current_user,'m5dev.a02_marker','SELECT')
      AND has_table_privilege(current_user,'m5dev.a02_c_marker','SELECT')
      AND NOT has_table_privilege(current_user,'m5dev.a02_c_marker','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege(current_user,'m5dev.a02_c_marker','INSERT,UPDATE,REFERENCES')
      AND EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='m5dev' AND c.relname='a02_c_marker' AND c.relkind='r' AND pg_get_userbyid(c.relowner)='postgres') AS valid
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
export async function installA02CProfile(
  c: Queryable,
  r: A02CReceipt,
  rollbackWitness = false,
) {
  let begun = false,
    lateWitness = false;
  try {
    profile();
    validate(r);
    const [, , , , , c04] = await Promise.all([
      sqlFile('guard'),
      sqlFile('a01'),
      sqlFile('a02'),
      sqlFile('pPreimage'),
      sqlFile('preimage'),
      sqlFile('c04'),
    ]);
    await c.query('BEGIN');
    begun = true;
    await c.query(
      "SET LOCAL search_path=pg_catalog,public; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';",
    );
    await exactPreimage(c, r);
    await c.query(lockSQL);
    await exactPreimage(c, r);
    const { markerNonce: _nonce, ...a } = r.a02.a01;
    void _nonce;
    await c.query("SELECT set_config('m5dev.a02_c_install',$1,true)", [
      JSON.stringify({
        ...a,
        ...markerInfo(r),
        profile: A02_C_PROFILE,
        preimage: A02_C_PREIMAGE,
      }),
    ]);
    await c.query(c04.toString('utf8'));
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
      throw Error('A02_C_LATE_ROLLBACK_WITNESS', { cause: error });
    throw Error('A02_C_OWNED_TARGET_UNVERIFIED', { cause: error });
  }
}

export async function assertA02CRuntimeTarget(
  tx: {
    $queryRawUnsafe<T = unknown>(sql: string, ...args: unknown[]): Promise<T>;
  },
  r: A02CReceipt,
) {
  return assertA02CReadTarget(
    {
      query: async (sql, args = []) => ({
        rows: await tx.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...args),
      }),
    },
    r,
    'stdu_runtime',
  );
}
export async function assertA02CFixtureTarget(c: Queryable, r: A02CReceipt) {
  return assertA02CReadTarget(c, r, 'm5dev_fixture');
}
/** Quiescent owner target and exact catalog preimage prior to DDL. */
export async function assertA02CUpgradeTarget(c: Queryable, r: A02CReceipt) {
  try {
    await exactPreimage(c, r);
  } catch {
    deny();
  }
}

export function assertA02CDsn(dsn: string, r: A02CReceipt, role: Role) {
  profile();
  validate(r);
  assertM5DevDsn(dsn, r.a02.a01, role);
}
