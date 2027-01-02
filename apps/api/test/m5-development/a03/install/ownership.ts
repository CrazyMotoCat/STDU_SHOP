/** A03 isolated owner/runtime target proof. Never a production installer. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assertM5DevDsn } from '../../install/ownership.js';
import type { A02LReceipt } from '../../a02/l/install/ownership.js';

export const A03_PROFILE = 'a03-margin-v1' as const;
export const A03_PREIMAGE =
  '2300cdd1b2520e828fd08367f8ab6a55b399f2e053ece6d0c60d2f38e9b0d0ac';
export const A03_OBJECTS = 2512;
const files = {
  guard: '00-guard-registry.sql',
  a01: '01-costing-draft.sql',
  pPreimage: '03-procurement-preimage.sql',
  cPreimage: '04-cost-composition-preimage.sql',
  lPreimage: '05-sales-pricing-preimage.sql',
  preimage: '06-margin-preimage.sql',
  a02: '03-procurement-calculation.sql',
  c04: '04-cost-composition-calculation.sql',
  l05: '05-sales-pricing-calculation.sql',
  m06: '06-margin-assessment.sql',
} as const;
const pinnedSql = {
  guard: '13745eed772f883369a060b132bbc2aaa3174c6a12eebbd7629ed13776522ab7',
  a01: '85a3f36dd76209a24c5c4b0e786ec2253cfd55aa8cc4746f80bc8455c586b5fd',
  pPreimage: 'e705f1e234ff7d40673ff80cb8e18abbdb9540ab29068c83623b89cf2046c129',
  cPreimage: 'f046aae049aa6e6b208a7b41eeaf8fb42e5142f00a908d0f599935cf18e43da9',
  lPreimage: 'ddc6fa4a15bb3519ca6031bb92fb4ab9a4a686b4414b42e09cb2e45ca30884fa',
  preimage: 'f82e170eedbe29b26eba35a0f1917bb93f348c68a51347cad40dbb04347f8b4f',
  a02: '34cd9eb01b654831222d84cad7c2964d06c88d4bee1df738cac9c5c84b8f6671',
  c04: '179ff23e7a239f0b0d1d4034113afe22a9c2aca1fb2ada6aefd98aa3b4221cda',
  l05: 'a2a95a4670d1fb5d4db7903aa0fa7206e67f5b73413d860c9b1900850ba23bdf',
  m06: '87455e0973200c79531dbb473de8cd35679db1c2466682acccb10a3b0b292595',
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
export type A03Receipt = Readonly<{
  l: A02LReceipt;
  marginNonce: string;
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
  throw Error('A03_OWNED_TARGET_UNVERIFIED');
}
function require(value: unknown): asserts value {
  if (!value) deny();
}
function exact(value: unknown, pattern: RegExp): boolean {
  return (
    typeof value === 'string' && !value.endsWith('\n') && pattern.test(value)
  );
}
function validate(r: A03Receipt) {
  require(
    r &&
      typeof r === 'object' &&
      Reflect.ownKeys(r).length === 2 &&
      Object.hasOwn(r, 'l') &&
      Object.hasOwn(r, 'marginNonce'),
  );
  require(
    r.l &&
      typeof r.l === 'object' &&
      Reflect.ownKeys(r.l).length === 2 &&
      Object.hasOwn(r.l, 'c') &&
      Object.hasOwn(r.l, 'lNonce'),
  );
  require(
    r.l.c &&
      typeof r.l.c === 'object' &&
      Reflect.ownKeys(r.l.c).length === 2 &&
      Object.hasOwn(r.l.c, 'a02') &&
      Object.hasOwn(r.l.c, 'cNonce'),
  );
  require(
    r.l.c.a02 &&
      typeof r.l.c.a02 === 'object' &&
      Reflect.ownKeys(r.l.c.a02).length === 2 &&
      Object.hasOwn(r.l.c.a02, 'a01') &&
      Object.hasOwn(r.l.c.a02, 'a02Nonce'),
  );
  const a = r.l.c.a02.a01;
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
      exact(r.l.c.a02.a02Nonce, hex) &&
      r.l.c.a02.a02Nonce !== a.markerNonce &&
      exact(r.l.c.cNonce, hex) &&
      r.l.c.cNonce !== a.markerNonce &&
      r.l.c.cNonce !== r.l.c.a02.a02Nonce &&
      exact(r.l.lNonce, hex) &&
      r.l.lNonce !== a.markerNonce &&
      r.l.lNonce !== r.l.c.a02.a02Nonce &&
      r.l.lNonce !== r.l.c.cNonce &&
      exact(r.marginNonce, hex) &&
      r.marginNonce !== a.markerNonce &&
      r.marginNonce !== r.l.c.a02.a02Nonce &&
      r.marginNonce !== r.l.c.cNonce &&
      r.marginNonce !== r.l.lNonce,
  );
  return r;
}
function profile() {
  require(
    process.env.APP_ENV === 'development' &&
      process.env.NODE_ENV === 'test' &&
      process.env.M5_DEVELOPMENT_ISOLATED === A03_PROFILE &&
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
function markerInfo(r: A03Receipt) {
  const a = validate(r).l.c.a02.a01;
  const parentDigest = digest(
    JSON.stringify(['stdu:m5-a01:owned:v1', ...keys.map((k) => a[k])]),
  );
  const a02Digest = digest(
    JSON.stringify([
      'stdu:m5-a02:procurement:v1',
      parentDigest,
      r.l.c.a02.a02Nonce,
    ]),
  );
  const cDigest = digest(
    JSON.stringify(['stdu:m5-a02-c:composition:v1', a02Digest, r.l.c.cNonce]),
  );
  const lDigest = digest(
    JSON.stringify(['stdu:m5-a02-l:sales:v1', cDigest, r.l.lNonce]),
  );
  const marginDigest = digest(
    JSON.stringify(['stdu:m5-a03:margin:v1', lDigest, r.marginNonce]),
  );
  return { parentDigest, a02Digest, cDigest, lDigest, marginDigest };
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
async function identity(c: Queryable, r: A03Receipt, role: Role) {
  profile();
  const a = validate(r).l.c.a02.a01;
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
async function ownerIdentity(c: Queryable, r: A03Receipt) {
  await identity(c, r, 'postgres');
  const a = r.l.c.a02.a01;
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
  const cp = await one(
    c,
    `SELECT singleton,profile,parent_digest AS "parentDigest",c_digest AS "cDigest",run_id::text AS "runId",system_identifier AS "systemIdentifier",database_oid AS "databaseOid",database_name AS "databaseName",server_host AS host,server_port AS port,postmaster_started_at AS "postmasterStartedAt" FROM m5dev.a02_c_marker`,
  );
  require(
    cp.singleton === true &&
      cp.profile === 'a02-c-v1' &&
      cp.parentDigest === info.a02Digest &&
      cp.cDigest === info.cDigest &&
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
      ).every((k) => cp[k] === a[k]),
  );
  const lp = await one(
    c,
    `SELECT singleton,profile,parent_digest AS "parentDigest",l_digest AS "lDigest",run_id::text AS "runId",system_identifier AS "systemIdentifier",database_oid AS "databaseOid",database_name AS "databaseName",server_host AS host,server_port AS port,postmaster_started_at AS "postmasterStartedAt" FROM m5dev.a02_l_marker`,
  );
  require(
    lp.singleton === true &&
      lp.profile === 'a02-l-v1' &&
      lp.parentDigest === info.cDigest &&
      lp.lDigest === info.lDigest &&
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
      ).every((k) => lp[k] === a[k]),
  );
}
/** Fingerprint explicitly pinned genuine 05 catalog, never infer authority from a target's answer. */
export async function inspectA02LPreimageForM(c: Queryable) {
  const sql = (await sqlFile('preimage')).toString('utf8');
  return one(c, sql);
}
async function exactPreimage(c: Queryable, r: A03Receipt) {
  await ownerIdentity(c, r);
  const x = await inspectA02LPreimageForM(c);
  require(x.fingerprint === A03_PREIMAGE && x.objects === A03_OBJECTS);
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
        "SELECT to_regclass('m5dev.a03_marker') IS NULL AND to_regclass('m5dev.structure_marker') IS NULL AS absent",
      )
    ).absent === true,
  );
}
const lockSQL = `LOCK TABLE m5dev.instance_marker,m5dev.fixture_basis,m5dev.fixture_seller_profile,m5dev.fixture_occurrence,m5dev.fixture_offer_revision,
 m5dev.costing_root,m5dev.draft_version,m5dev.occurrence,m5dev.choice_receipt,m5dev.choice_binding,m5dev.command_receipt,m5dev.a02_marker,m5dev.fixture_a02_policy,m5dev.fixture_a02_offer_revision,m5dev.a02_choice_receipt,m5dev.a02_choice_binding,m5dev.calculation_version,m5dev.calculation_line,m5dev.calculation_scope,m5dev.calculation_command_receipt,m5dev.a02_c_marker,m5dev.fixture_c_economic_basis_version,m5dev.fixture_c_sellable_basis_version,m5dev.fixture_c_plan_version,m5dev.c_draft_input,m5dev.c_confirmation_identity,m5dev.c_confirmation_slot,m5dev.c_cost_occurrence_version,m5dev.c_economic_coverage,m5dev.c_cost_basis_link,m5dev.c_sales_line_version,m5dev.c_allocation_intent,m5dev.c_logistics_plan,m5dev.c_sellable_binding,m5dev.c_coverage_portion,m5dev.c_view_version,m5dev.c_calculation_result,m5dev.c_calculation_cost_result,m5dev.c_calculation_recipient_result,m5dev.c_calculation_scope,m5dev.c_calculation_coverage,m5dev.c_calculation_view,m5dev.a02_l_marker,m5dev.fixture_l_seller_profile_version,m5dev.fixture_l_treatment_rule_version,m5dev.fixture_l_price_rule_version,m5dev.fixture_l_catalog_version,m5dev.fixture_l_discount_plan_version,m5dev.fixture_l_pricing_plan_version,m5dev.l_draft_input,m5dev.l_receipt_identity,m5dev.l_pricing_identity,m5dev.l_line_decision,m5dev.l_candidate_rule,m5dev.l_discount_selection,m5dev.l_discount_stage,m5dev.l_discount_target,m5dev.l_calculation_result,m5dev.l_calculation_line,m5dev.l_calculation_discount_trace,m5dev.l_calculation_scope,m5dev.l_calculation_view,m5dev.l_calculation_treatment_breakdown,public.permission,public.audit_event IN ACCESS EXCLUSIVE MODE`;
const newMarkerSQL = `SELECT singleton,profile,parent_digest AS "parentDigest",margin_digest AS "marginDigest",run_id::text AS "runId",
 system_identifier AS "systemIdentifier",database_oid AS "databaseOid",database_name AS "databaseName",server_host AS host,server_port AS port,
 postmaster_started_at AS "postmasterStartedAt" FROM m5dev.a03_marker`;
async function checkNewMarker(c: Queryable, r: A03Receipt) {
  const m = await one(c, newMarkerSQL),
    info = markerInfo(r),
    a = r.l.c.a02.a01;
  require(
    m.singleton === true &&
      m.profile === A03_PROFILE &&
      m.parentDigest === info.lDigest &&
      m.marginDigest === info.marginDigest &&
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
export async function assertA03OwnerTarget(c: Queryable, r: A03Receipt) {
  try {
    await ownerIdentity(c, r);
    await checkNewMarker(c, r);
  } catch {
    deny();
  }
}
/** Restricted role proves new marker and actual database; no owner credentials or old marker access. */
export async function assertA03ReadTarget(
  c: Queryable,
  r: A03Receipt,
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
      AND NOT has_table_privilege(current_user,'m5dev.a02_c_marker','SELECT') AND NOT has_any_column_privilege(current_user,'m5dev.a02_c_marker','SELECT')
      AND NOT has_table_privilege(current_user,'m5dev.a02_l_marker','SELECT') AND NOT has_any_column_privilege(current_user,'m5dev.a02_l_marker','SELECT')
      AND has_table_privilege(current_user,'m5dev.a03_marker','SELECT')
      AND NOT has_table_privilege(current_user,'m5dev.a03_marker','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege(current_user,'m5dev.a03_marker','INSERT,UPDATE,REFERENCES')
      AND EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='m5dev' AND c.relname='a03_marker' AND c.relkind='r' AND pg_get_userbyid(c.relowner)='postgres') AS valid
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
export async function installA03Profile(
  c: Queryable,
  r: A03Receipt,
  rollbackWitness = false,
) {
  let begun = false,
    lateWitness = false;
  try {
    profile();
    validate(r);
    const [, , , , , , , , , m06] = await Promise.all([
      sqlFile('guard'),
      sqlFile('a01'),
      sqlFile('a02'),
      sqlFile('pPreimage'),
      sqlFile('cPreimage'),
      sqlFile('c04'),
      sqlFile('lPreimage'),
      sqlFile('l05'),
      sqlFile('preimage'),
      sqlFile('m06'),
    ]);
    await c.query('BEGIN');
    begun = true;
    await c.query(
      "SET LOCAL search_path=pg_catalog,public; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';",
    );
    await exactPreimage(c, r);
    await c.query(lockSQL);
    await exactPreimage(c, r);
    const { markerNonce: _nonce, ...a } = r.l.c.a02.a01;
    void _nonce;
    await c.query("SELECT set_config('m5dev.a03_install',$1,true)", [
      JSON.stringify({
        ...a,
        ...markerInfo(r),
        profile: A03_PROFILE,
        preimage: A03_PREIMAGE,
      }),
    ]);
    await c.query(m06.toString('utf8'));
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
      throw Error('A03_LATE_ROLLBACK_WITNESS', { cause: error });
    throw Error('A03_OWNED_TARGET_UNVERIFIED', { cause: error });
  }
}

export async function assertA03RuntimeTarget(
  tx: {
    $queryRawUnsafe<T = unknown>(sql: string, ...args: unknown[]): Promise<T>;
  },
  r: A03Receipt,
) {
  return assertA03ReadTarget(
    {
      query: async (sql, args = []) => ({
        rows: await tx.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...args),
      }),
    },
    r,
    'stdu_runtime',
  );
}
export async function assertA03FixtureTarget(c: Queryable, r: A03Receipt) {
  return assertA03ReadTarget(c, r, 'm5dev_fixture');
}
/** Quiescent owner target and exact catalog preimage prior to DDL. */
export async function assertA03UpgradeTarget(c: Queryable, r: A03Receipt) {
  try {
    await exactPreimage(c, r);
  } catch {
    deny();
  }
}

export function assertA03Dsn(dsn: string, r: A03Receipt, role: Role) {
  profile();
  validate(r);
  assertM5DevDsn(dsn, r.l.c.a02.a01, role);
}
