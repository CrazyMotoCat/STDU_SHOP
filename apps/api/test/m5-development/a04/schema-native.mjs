/** Native owned A01→actual procurement→composition→sales→margin→private quote preimage proof. PG only, never starts an app or Redis. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
  appendFileSync,
  openSync,
  closeSync,
} from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { prepareNativeFixtureRole } from '../../../scripts/fixture-role.mjs';
import { prepareToolConfigs } from '../../../scripts/r1-002b-owned-containers.mjs';
import { assertM5DevOwnerTarget } from '../install/ownership.ts';
import { runM5DevSchemaProof } from '../install/schema-proof.ts';
import {
  A01_A02_PREIMAGE,
  A01_A02_OBJECTS,
  inspectA01PreimageForA02,
  A02_PROFILE,
} from '../a02/install/ownership.ts';

assert(
  process.argv.length === 3 &&
    ['--preimage-only', '--install-only'].includes(process.argv[2]),
  'Use explicit --preimage-only or --install-only; direct Q domain proof has separate genuinely preseeded owned harness.',
);

const preimageOnly = process.argv[2] === '--preimage-only';
assert.equal(process.platform, 'linux');
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const require = createRequire(
  new URL('../../../package.json', import.meta.url),
);
const { Client } = require('pg');
const pgBin = realpathSync(process.env.M5_A04_PG_BIN ?? '');
const cleanEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      [
        'PATH',
        'HOME',
        'LD_LIBRARY_PATH',
        'LANG',
        'LC_ALL',
        'SSL_CERT_FILE',
        'SSL_CERT_DIR',
        'NODE_EXTRA_CA_CERTS',
      ].includes(k),
    ),
  ),
  LC_ALL: 'C',
};
for (const key of Object.keys(process.env))
  if (
    /^PG[A-Z0-9_]+$/.test(key) ||
    [
      'MIGRATION_DATABASE_URL',
      'STAFF_DATABASE_URL',
      'DATABASE_URL',
      'REDIS_URL',
    ].includes(key)
  )
    delete process.env[key];
assert(
  !Object.keys(process.env).some((k) =>
    /^(?:M46_|M4_ISOLATED|SEC_API_)/.test(k),
  ),
);
const pg = (name, args, seconds = 60) =>
  spawnSync(join(pgBin, name), args, {
    env: cleanEnv,
    encoding: 'utf8',
    timeout: seconds * 1000,
    maxBuffer: 64000,
  });
function checked(result, phase) {
  if (result.status !== 0) throw Error(phase + ' failed');
  return result.stdout;
}
assert.match(
  checked(pg('postgres', ['--version']), 'postgres version'),
  /^postgres \(PostgreSQL\) 18\.6\s*$/,
);
const runRoot = mkdtempSync(join(tmpdir(), 'stdu-m5-a04-'));
const pgData = join(runRoot, 'pgdata'),
  log = join(runRoot, 'postgres.log');
const runId = randomUUID();
const password = () => randomBytes(32).toString('base64url');
const ownerPass = password(),
  runtimePass = password(),
  fixturePass = password();
const db = 'stdu_m5_a01_test';
const live = new Set();
let pgPort,
  pgPid,
  startIntent = false,
  completed = false,
  phase = 'fresh-cluster',
  cleanup = false,
  interrupted = false;
process.once('SIGINT', () => {
  interrupted = true;
});
process.once('SIGTERM', () => {
  interrupted = true;
});
function checkSignal() {
  if (interrupted) throw Error('Interrupted; owned cleanup required');
}
const ownership = {
  kind: 'M5_A04_OWNED_NATIVE',
  runId,
  pgData,
  startIntent: false,
  cleanup: false,
};
function record() {
  writeFileSync(
    join(runRoot, 'ownership.json'),
    JSON.stringify(ownership, null, 2) + '\n',
    { mode: 0o600 },
  );
}
record();
function privateFile(path, data) {
  writeFileSync(path, data, { mode: 0o600, flag: 'wx' });
}
async function freePort() {
  for (let i = 0; i < 20; i++) {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert(addr && typeof addr !== 'string');
    const p = addr.port;
    await new Promise((ok, no) => server.close((e) => (e ? no(e) : ok())));
    if (p > 1024 && p !== 5432) return p;
  }
  throw Error('Own loopback unavailable');
}
function pgProof() {
  const pidfile = readFileSync(join(pgData, 'postmaster.pid'), 'utf8').split(
    /\r?\n/,
  );
  const pid = Number(pidfile[0]);
  assert(Number.isSafeInteger(pid) && pid > 1);
  assert.equal(realpathSync(pgData), pgData);
  assert(!lstatSync(pgData).isSymbolicLink());
  assert.equal(pidfile[1], pgData);
  assert.equal(Number(pidfile[3]), pgPort);
  assert.equal(pidfile[7]?.trim(), 'ready');
  assert.equal(readlinkSync('/proc/' + pid + '/cwd'), pgData);
  return pid;
}
const uri = (role, pwd, name) =>
  'postgresql://' +
  role +
  ':' +
  encodeURIComponent(pwd) +
  '@127.0.0.1:' +
  pgPort +
  '/' +
  name;
async function connect(u) {
  const c = new Client({
    connectionString: u,
    ssl: false,
    application_name: 'm5-a02-l-owned',
    connectionTimeoutMillis: 3000,
    query_timeout: 10000,
    statement_timeout: 9000,
  });
  c.on('error', () => {});
  await c.connect();
  live.add(c);
  return c;
}
async function close(c) {
  try {
    await c.end();
  } finally {
    live.delete(c);
  }
}
async function one(c, text, values = []) {
  const x = await c.query(text, values);
  assert.equal(x.rows.length, 1);
  return x.rows[0];
}
async function provePg(c, name) {
  const x = await one(
    c,
    `SELECT current_database() db,current_user::text role,session_user::text session_role,host(inet_server_addr()) host,inet_server_port() port,current_setting('data_directory') dir,
 (SELECT system_identifier::text FROM pg_control_system()) system,to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') boot,
 (SELECT oid::text FROM pg_database WHERE datname=current_database()) oid`,
  );
  assert.equal(x.db, name);
  assert.equal(x.role, 'postgres');
  assert.equal(x.session_role, 'postgres');
  assert.equal(x.host, '127.0.0.1');
  assert.equal(x.port, pgPort);
  assert.equal(x.dir, pgData);
  assert.match(x.system, /^[0-9]+$/);
  assert.match(x.oid, /^[0-9]+$/);
  assert.equal(pgProof(), pgPid);
  return x;
}
function deploy(ownerUri) {
  const configs = prepareToolConfigs(
    runRoot,
    root,
    require.resolve('prisma/config'),
  );
  const fd = openSync(join(runRoot, 'prisma-deploy.log'), 'wx', 0o600);
  let x;
  try {
    x = spawnSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        configs.prisma,
      ],
      {
        cwd: root,
        env: {
          ...cleanEnv,
          APP_ENV: 'development',
          NODE_ENV: 'test',
          MIGRATION_DATABASE_URL: ownerUri,
          CHECKPOINT_DISABLE: '1',
        },
        stdio: ['ignore', fd, fd],
        timeout: 180000,
        killSignal: 'SIGTERM',
      },
    );
  } finally {
    closeSync(fd);
  }
  if (x.status !== 0) throw Error('Owned prisma deploy failed');
}
try {
  pgPort = await freePort();
  ownership.pgPort = pgPort;
  record();
  const pw = join(runRoot, 'init-password');
  privateFile(pw, ownerPass + '\n');
  checked(
    pg('initdb', [
      '-D',
      pgData,
      '-U',
      'postgres',
      '--auth-local=scram-sha-256',
      '--auth-host=scram-sha-256',
      '--pwfile=' + pw,
      '--no-locale',
      '--encoding=UTF8',
    ]),
    'owned initdb',
  );
  appendFileSync(
    join(pgData, 'postgresql.conf'),
    `\nlisten_addresses = '127.0.0.1'\nport = ${pgPort}\nunix_socket_directories = ''\nlog_connections = off\nlog_disconnections = off\n`,
  );
  startIntent = true;
  ownership.startIntent = true;
  record();
  checked(
    pg('pg_ctl', ['-D', pgData, '-l', log, '-w', 'start']),
    'owned pg start',
  );
  pgPid = pgProof();
  ownership.pgPid = pgPid;
  record();
  const admin = await connect(uri('postgres', ownerPass, 'postgres'));
  const clean = await provePg(admin, 'postgres');
  assert.deepEqual(
    await one(
      admin,
      `SELECT (SELECT count(*)::int FROM pg_tables WHERE schemaname='public') tables,(SELECT count(*)::int FROM pg_roles WHERE rolname IN ('stdu_runtime','m5dev_fixture')) roles,(SELECT count(*)::int FROM pg_database WHERE NOT datistemplate) databases`,
    ),
    { tables: 0, roles: 0, databases: 1 },
  );
  await admin.query('CREATE DATABASE stdu_m5_a01_test');
  await admin.query('BEGIN');
  try {
    await provePg(admin, 'postgres');
    await admin.query(
      "SELECT set_config('stdu.m5dev_fixture_password',$1,true)",
      [fixturePass],
    );
    await admin.query(
      `DO $f$ BEGIN EXECUTE format('CREATE ROLE m5dev_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',current_setting('stdu.m5dev_fixture_password')); END $f$`,
    );
    await admin.query('COMMIT');
  } catch (e) {
    await admin.query('ROLLBACK');
    throw e;
  }
  await close(admin);
  const ownerUri = uri('postgres', ownerPass, db),
    runtimeUri = uri('stdu_runtime', runtimePass, db),
    fixtureUri = uri('m5dev_fixture', fixturePass, db);
  const owner = await connect(ownerUri);
  const actual = await provePg(owner, db);
  assert.equal(clean.system, actual.system);
  await prepareNativeFixtureRole(pgData, ownerUri, runtimePass);
  await provePg(owner, db);
  await owner.query(
    'REVOKE CREATE,TEMPORARY ON DATABASE stdu_m5_a01_test FROM PUBLIC,stdu_runtime,m5dev_fixture; REVOKE CREATE ON SCHEMA public FROM PUBLIC,stdu_runtime,m5dev_fixture; REVOKE EXECUTE ON FUNCTION pg_catalog.pg_control_system() FROM PUBLIC,stdu_runtime,m5dev_fixture;',
  );
  const receipt = {
    runId,
    systemIdentifier: actual.system,
    databaseOid: actual.oid,
    databaseName: db,
    ownerRole: 'postgres',
    runtimeRole: 'stdu_runtime',
    fixtureRole: 'm5dev_fixture',
    host: '127.0.0.1',
    port: pgPort,
    postmasterStartedAt: actual.boot,
    markerNonce: randomBytes(32).toString('hex'),
  };
  Object.assign(process.env, {
    APP_ENV: 'development',
    NODE_ENV: 'test',
    M5_DEVELOPMENT_ISOLATED: 'a01-v1',
    INQUIRY_PUBLIC_ENABLED: 'false',
  });
  checkSignal();
  phase = 'owned-prisma';
  await assertM5DevOwnerTarget(owner, receipt);
  deploy(ownerUri);
  checkSignal();
  phase = 'genuine-a01';
  const runtime = await connect(runtimeUri),
    fixture = await connect(fixtureUri);
  const a01 = await runM5DevSchemaProof(owner, runtime, fixture, receipt);
  console.log('A01_PREDECESSOR_PROOF ' + JSON.stringify(a01));
  phase = 'a01-catalog-preimage';
  await owner.query('SET search_path=pg_catalog,public');
  const preimage = await inspectA01PreimageForA02(owner);
  console.log('A01_A02_CATALOG_PREIMAGE ' + JSON.stringify(preimage));
  assert.deepEqual(preimage, {
    fingerprint: A01_A02_PREIMAGE,
    objects: A01_A02_OBJECTS,
  });
  checkSignal();
  phase = 'procurement-profile';
  process.env.M5_DEVELOPMENT_ISOLATED = A02_PROFILE;
  const a02 = {
    a01: receipt,
    a02Nonce: randomBytes(32).toString('hex'),
  };
  const { runA02SchemaProof } = await import('../a02/install/schema-proof.ts');
  const proof = await runA02SchemaProof(
    owner,
    runtime,
    fixture,
    a02,
    () => connect(runtimeUri),
    () => connect(fixtureUri),
    close,
  );
  checkSignal();
  console.log('A02_PROCUREMENT_NATIVE_PROOF ' + JSON.stringify(proof));
  phase = 'composition-preimage';
  const C = await import('../a02/c/install/ownership.ts');
  const cPreimage = await C.inspectA02PreimageForC(owner);
  assert.deepEqual(cPreimage, {
    fingerprint: C.A02_C_PREIMAGE,
    objects: C.A02_C_OBJECTS,
  });
  console.log('A02_C_CATALOG_PREIMAGE ' + JSON.stringify(cPreimage));
  // Ordered catalog-only definitions, no row contents or credentials, for
  // exact preimage diagnosis between two independently created owned labs.
  const catalogBase = readFileSync(
    new URL(
      '../../../prisma/m5-isolated/04-cost-composition-preimage.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const catalogQuery = catalogBase.replace(
    /SELECT encode\(sha256\(convert_to\(jsonb_agg[\s\S]*$/,
    'SELECT kind,name,definition FROM items ORDER BY kind COLLATE "C",name COLLATE "C";',
  );
  const catalog = await owner.query(catalogQuery);
  assert.equal(catalog.rows.length, C.A02_C_OBJECTS);
  assert.equal(
    new Set(catalog.rows.map((x) => JSON.stringify([x.kind, x.name]))).size,
    C.A02_C_OBJECTS,
  );
  privateFile(
    join(runRoot, 'preimage-catalog.private.json'),
    JSON.stringify(catalog.rows),
  );

  process.env.M5_DEVELOPMENT_ISOLATED = C.A02_C_PROFILE;
  const cReceipt = { a02, cNonce: randomBytes(32).toString('hex') };
  phase = 'composition-preflight';
  await C.assertA02CUpgradeTarget(owner, cReceipt);
  await assert.rejects(
    C.installA02CProfile(owner, { ...cReceipt, cNonce: a02.a02Nonce }),
    /A02_C_OWNED_TARGET_UNVERIFIED/,
  );
  assert.deepEqual(await C.inspectA02PreimageForC(owner), cPreimage);
  phase = 'composition-late-rollback';
  await assert.rejects(
    C.installA02CProfile(owner, cReceipt, true),
    /A02_C_LATE_ROLLBACK_WITNESS/,
  );
  assert.deepEqual(await C.inspectA02PreimageForC(owner), cPreimage);
  phase = 'composition-install';
  await C.installA02CProfile(owner, cReceipt);
  await C.assertA02COwnerTarget(owner, cReceipt);
  phase = 'composition-native-proof';
  const cr = await connect(runtimeUri),
    cf = await connect(fixtureUri);
  await C.assertA02CReadTarget(cr, cReceipt, 'stdu_runtime');
  await C.assertA02CFixtureTarget(cf, cReceipt);
  const old = await import('../a02/install/ownership.ts');
  process.env.M5_DEVELOPMENT_ISOLATED = A02_PROFILE;
  await assert.rejects(
    old.assertA02ReadTarget(cr, a02, 'stdu_runtime'),
    /A02_OWNED_TARGET_UNVERIFIED/,
  );
  process.env.M5_DEVELOPMENT_ISOLATED = C.A02_C_PROFILE;
  await assert.rejects(cr.query('SELECT * FROM m5dev.a02_marker'), {
    code: '42501',
  });
  await assert.rejects(cr.query('SELECT * FROM m5dev.instance_marker'), {
    code: '42501',
  });
  await assert.rejects(
    cr.query('UPDATE m5dev.a02_c_marker SET singleton=true'),
    { code: '42501' },
  );
  console.log(
    'A02_C_NATIVE_INSTALL_PROOF ' +
      JSON.stringify({
        preimage: cPreimage,
        rollback: true,
        staleRole: false,
        oldProfileRejected: true,
        markerAccess: 'read-only',
      }),
  );
  const { runA02CSchemaProof } =
    await import('../a02/c/install/schema-proof.ts');
  const cProof = await runA02CSchemaProof(owner, cr, cf, cReceipt);
  console.log('A02_C_NATIVE_DOMAIN_PROOF ' + JSON.stringify(cProof));
  await close(cr);
  await close(cf);
  phase = 'sales-preimage';
  await owner.query('SET search_path=pg_catalog,public');
  const lQuery = readFileSync(
    new URL(
      '../../../prisma/m5-isolated/05-sales-pricing-preimage.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const lPreimage = (await owner.query(lQuery)).rows[0];
  const lRows = (
    await owner.query(
      lQuery.replace(
        /SELECT encode\(sha256\(convert_to\(jsonb_agg[\s\S]*$/,
        'SELECT kind,name,definition FROM items ORDER BY kind COLLATE "C",name COLLATE "C";',
      ),
    )
  ).rows;
  assert.equal(lRows.length, lPreimage.objects);
  assert.equal(
    new Set(lRows.map((x) => JSON.stringify([x.kind, x.name]))).size,
    lRows.length,
  );
  privateFile(
    join(runRoot, 'sales-preimage-catalog.private.json'),
    JSON.stringify(lRows),
  );
  console.log('A02_L_CATALOG_PREIMAGE ' + JSON.stringify(lPreimage));
  const L = await import('../a02/l/install/ownership.ts');
  assert.deepEqual(lPreimage, {
    fingerprint: L.A02_L_PREIMAGE,
    objects: L.A02_L_OBJECTS,
  });
  process.env.M5_DEVELOPMENT_ISOLATED = L.A02_L_PROFILE;
  const lReceipt = { c: cReceipt, lNonce: randomBytes(32).toString('hex') };
  phase = 'sales-preflight';
  await L.assertA02LUpgradeTarget(owner, lReceipt);
  await assert.rejects(
    L.installA02LProfile(owner, { ...lReceipt, lNonce: cReceipt.cNonce }),
    /A02_L_OWNED_TARGET_UNVERIFIED/,
  );
  assert.deepEqual(await L.inspectA02CPreimageForL(owner), lPreimage);
  phase = 'sales-late-rollback';
  await assert.rejects(
    L.installA02LProfile(owner, lReceipt, true),
    /A02_L_LATE_ROLLBACK_WITNESS/,
  );
  assert.deepEqual(await L.inspectA02CPreimageForL(owner), lPreimage);
  phase = 'sales-install';
  const predecessorHistorySql = `SELECT jsonb_build_object('drafts',(SELECT jsonb_agg(to_jsonb(d)-'sales_profile' ORDER BY id) FROM m5dev.draft_version d),'calcs',(SELECT jsonb_agg(to_jsonb(c)-'sales_profile' ORDER BY id) FROM m5dev.calculation_version c),'pReceipts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.a02_choice_receipt x),'cInputs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.c_draft_input x),'cResults',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.c_calculation_result x),'audit',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.audit_event x WHERE action IN ('m5.costing.created','m5.costing.draft.saved','m5.costing.calculated','m5.costing.composition.calculated'))) v`;
  const priorHistory = (await owner.query(predecessorHistorySql)).rows[0].v;
  await L.installA02LProfile(owner, lReceipt);
  assert.deepEqual(
    (await owner.query(predecessorHistorySql)).rows[0].v,
    priorHistory,
  );
  await L.assertA02LOwnerTarget(owner, lReceipt);
  phase = 'sales-native-proof';
  const lr = await connect(runtimeUri),
    lf = await connect(fixtureUri);
  await L.assertA02LReadTarget(lr, lReceipt, 'stdu_runtime');
  await L.assertA02LFixtureTarget(lf, lReceipt);
  process.env.M5_DEVELOPMENT_ISOLATED = C.A02_C_PROFILE;
  await assert.rejects(
    C.assertA02CReadTarget(lr, cReceipt, 'stdu_runtime'),
    /A02_C_OWNED_TARGET_UNVERIFIED/,
  );
  process.env.M5_DEVELOPMENT_ISOLATED = L.A02_L_PROFILE;
  for (const name of ['instance_marker', 'a02_marker', 'a02_c_marker'])
    await assert.rejects(lr.query('SELECT * FROM m5dev.' + name), {
      code: '42501',
    });
  await assert.rejects(
    lr.query('UPDATE m5dev.a02_l_marker SET singleton=true'),
    { code: '42501' },
  );
  console.log(
    'A02_L_NATIVE_INSTALL_PROOF ' +
      JSON.stringify({
        preimage: lPreimage,
        rollback: true,
        oldProfilesDenied: true,
        priorRowsByteInvariant: true,
        markerAccess: 'read-only',
      }),
  );
  const { runA02LSchemaProof } =
    await import('../a02/l/install/schema-proof.ts');
  const lProof = await runA02LSchemaProof(owner, lr, lf, lReceipt);
  console.log('A02_L_NATIVE_DOMAIN_PROOF ' + JSON.stringify(lProof));
  await close(lr);
  await close(lf);
  phase = 'margin-preimage';
  await owner.query('SET search_path=pg_catalog,public');
  const mQuery = readFileSync(
    new URL(
      '../../../prisma/m5-isolated/06-margin-preimage.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const mPreimage = (await owner.query(mQuery)).rows[0];
  const mRows = (
    await owner.query(
      mQuery.replace(
        /SELECT encode\(sha256\(convert_to\(jsonb_agg[\s\S]*$/,
        'SELECT kind,name,definition FROM items ORDER BY kind COLLATE "C",name COLLATE "C";',
      ),
    )
  ).rows;
  assert.equal(mRows.length, mPreimage.objects);
  assert.equal(
    new Set(mRows.map((x) => JSON.stringify([x.kind, x.name]))).size,
    mRows.length,
  );
  privateFile(
    join(runRoot, 'margin-preimage-catalog.private.json'),
    JSON.stringify(mRows),
  );
  console.log('A03_CATALOG_PREIMAGE ' + JSON.stringify(mPreimage));
  {
    const M = await import('../a03/install/ownership.ts');
    assert.deepEqual(mPreimage, {
      fingerprint: M.A03_PREIMAGE,
      objects: M.A03_OBJECTS,
    });
    process.env.M5_DEVELOPMENT_ISOLATED = M.A03_PROFILE;
    const mReceipt = {
      l: lReceipt,
      marginNonce: randomBytes(32).toString('hex'),
    };
    phase = 'margin-preflight';
    await M.assertA03UpgradeTarget(owner, mReceipt);
    await assert.rejects(
      M.installA03Profile(owner, { ...mReceipt, marginNonce: lReceipt.lNonce }),
      /A03_OWNED_TARGET_UNVERIFIED/,
    );
    assert.deepEqual(await M.inspectA02LPreimageForM(owner), mPreimage);
    phase = 'margin-late-rollback';
    await assert.rejects(
      M.installA03Profile(owner, mReceipt, true),
      /A03_LATE_ROLLBACK_WITNESS/,
    );
    assert.deepEqual(await M.inspectA02LPreimageForM(owner), mPreimage);
    phase = 'margin-install';
    const historySql = `SELECT jsonb_build_object('roots',(SELECT jsonb_agg(to_jsonb(r)-'current_margin_assessment_id' ORDER BY id) FROM m5dev.costing_root r),'drafts',(SELECT jsonb_agg(to_jsonb(d)-'margin_profile' ORDER BY id) FROM m5dev.draft_version d),'calcs',(SELECT jsonb_agg(to_jsonb(c)-'margin_profile' ORDER BY id) FROM m5dev.calculation_version c),'pReceipts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.a02_choice_receipt x),'cInputs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.c_draft_input x),'cResults',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.c_calculation_result x),'lInputs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.l_draft_input x),'lResults',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.l_calculation_result x),'audit',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.audit_event x WHERE action IN ('m5.costing.created','m5.costing.draft.saved','m5.costing.calculated','m5.costing.composition.calculated','m5.costing.sales.calculated'))) v`;
    const oldHistory = (await owner.query(historySql)).rows[0].v;
    await M.installA03Profile(owner, mReceipt);
    assert.deepEqual((await owner.query(historySql)).rows[0].v, oldHistory);
    await M.assertA03OwnerTarget(owner, mReceipt);
    phase = 'margin-native-proof';
    const mr = await connect(runtimeUri),
      mf = await connect(fixtureUri);
    await M.assertA03ReadTarget(mr, mReceipt, 'stdu_runtime');
    await M.assertA03FixtureTarget(mf, mReceipt);
    process.env.M5_DEVELOPMENT_ISOLATED = L.A02_L_PROFILE;
    await assert.rejects(
      L.assertA02LReadTarget(mr, lReceipt, 'stdu_runtime'),
      /A02_L_OWNED_TARGET_UNVERIFIED/,
    );
    process.env.M5_DEVELOPMENT_ISOLATED = M.A03_PROFILE;
    for (const name of [
      'instance_marker',
      'a02_marker',
      'a02_c_marker',
      'a02_l_marker',
    ])
      await assert.rejects(mr.query('SELECT * FROM m5dev.' + name), {
        code: '42501',
      });
    await assert.rejects(
      mr.query('UPDATE m5dev.a03_marker SET singleton=true'),
      { code: '42501' },
    );
    console.log(
      'A03_NATIVE_INSTALL_PROOF ' +
        JSON.stringify({
          preimage: mPreimage,
          rollback: true,
          oldProfilesDenied: true,
          priorRowsByteInvariant: true,
          markerAccess: 'read-only',
        }),
    );
    {
      const { runA03SchemaProof } =
        await import('../a03/install/schema-proof.ts');
      const mProof = await runA03SchemaProof(owner, mr, mf, mReceipt);
      console.log('A03_NATIVE_DOMAIN_PROOF ' + JSON.stringify(mProof));
    }
    await close(mr);
    await close(mf);
    phase = 'quote-preimage';
    await owner.query('SET search_path=pg_catalog,public');
    const qQuery = readFileSync(
      new URL(
        '../../../prisma/m5-isolated/07-private-quote-preimage.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const qPreimage = (await owner.query(qQuery)).rows[0];
    const qRows = (
      await owner.query(
        qQuery.replace(
          /SELECT encode\(sha256\(convert_to\(jsonb_agg[\s\S]*$/,
          'SELECT kind,name,definition FROM items ORDER BY kind COLLATE "C",name COLLATE "C";',
        ),
      )
    ).rows;
    assert.equal(qRows.length, qPreimage.objects);
    assert.equal(
      new Set(qRows.map((x) => JSON.stringify([x.kind, x.name]))).size,
      qRows.length,
    );
    privateFile(
      join(runRoot, 'quote-preimage-catalog.private.json'),
      JSON.stringify(qRows),
    );
    console.log('A04_CATALOG_PREIMAGE ' + JSON.stringify(qPreimage));
    if (!preimageOnly) {
      const Q = await import('./install/ownership.ts');
      assert.deepEqual(qPreimage, {
        fingerprint: Q.A04_PREIMAGE,
        objects: Q.A04_OBJECTS,
      });
      process.env.M5_DEVELOPMENT_ISOLATED = Q.A04_PROFILE;
      const qReceipt = {
        m: mReceipt,
        quoteNonce: randomBytes(32).toString('hex'),
      };
      phase = 'quote-preflight';
      await Q.assertA04UpgradeTarget(owner, qReceipt);
      await assert.rejects(
        Q.installA04Profile(owner, {
          ...qReceipt,
          quoteNonce: mReceipt.marginNonce,
        }),
        /A04_OWNED_TARGET_UNVERIFIED/,
      );
      assert.deepEqual(await Q.inspectA03PreimageForQ(owner), qPreimage);
      phase = 'quote-late-rollback';
      await assert.rejects(
        Q.installA04Profile(owner, qReceipt, true),
        /A04_LATE_ROLLBACK_WITNESS/,
      );
      assert.deepEqual(await Q.inspectA03PreimageForQ(owner), qPreimage);
      phase = 'quote-install';
      const qhistory = `SELECT jsonb_build_object('roots',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM m5dev.costing_root r),'drafts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM m5dev.draft_version d),'calcs',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM m5dev.calculation_version c),'pReceipts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.a02_choice_receipt x),'cInputs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.c_draft_input x),'cResults',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.c_calculation_result x),'lInputs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.l_draft_input x),'lResults',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.l_calculation_result x),'mInputs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.m_draft_input x),'mResults',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.m_calculation_result x),'mDecisions',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.m_decision x),'mAssessments',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.m_assessment x),'audit',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.audit_event x WHERE action LIKE 'm5.costing.%')) v`;
      const qbefore = (await owner.query(qhistory)).rows[0].v;
      await Q.installA04Profile(owner, qReceipt);
      await Q.assertA04OwnerTarget(owner, qReceipt);
      assert.deepEqual((await owner.query(qhistory)).rows[0].v, qbefore);
      phase = 'quote-native-proof';
      const qr = await connect(runtimeUri),
        qf = await connect(fixtureUri);
      await Q.assertA04ReadTarget(qr, qReceipt, 'stdu_runtime');
      await Q.assertA04FixtureTarget(qf, qReceipt);
      process.env.M5_DEVELOPMENT_ISOLATED = M.A03_PROFILE;
      await assert.rejects(
        M.assertA03ReadTarget(qr, mReceipt, 'stdu_runtime'),
        /A03_OWNED_TARGET_UNVERIFIED/,
      );
      process.env.M5_DEVELOPMENT_ISOLATED = Q.A04_PROFILE;
      for (const name of [
        'instance_marker',
        'a02_marker',
        'a02_c_marker',
        'a02_l_marker',
        'a03_marker',
      ]) {
        await assert.rejects(qr.query('SELECT * FROM m5dev.' + name), {
          code: '42501',
        });
        await assert.rejects(qf.query('SELECT * FROM m5dev.' + name), {
          code: '42501',
        });
      }
      await assert.rejects(
        qr.query('UPDATE m5dev.a04_marker SET singleton=true'),
        { code: '42501' },
      );
      assert.equal(
        (
          await qr.query(
            `SELECT NOT has_table_privilege(current_user,'m5dev.costing_root','INSERT') AND NOT has_column_privilege(current_user,'m5dev.costing_root','version','UPDATE') AND NOT has_column_privilege(current_user,'m5dev.costing_root','current_draft_id','UPDATE') AND NOT has_column_privilege(current_user,'m5dev.costing_root','current_calculation_id','UPDATE') AND NOT has_column_privilege(current_user,'m5dev.costing_root','current_margin_assessment_id','UPDATE') AND has_column_privilege(current_user,'m5dev.costing_root','id','UPDATE') AND NOT has_table_privilege(current_user,'m5dev.m_assessment','INSERT') AS fenced`,
          )
        ).rows[0].fenced,
        true,
      );
      console.log(
        'A04_NATIVE_INSTALL_PROOF ' +
          JSON.stringify({
            preimage: qPreimage,
            rollback: true,
            oldProfilesDenied: true,
            priorRowsByteInvariant: true,
            oldRuntimeMutationFenced: true,
            markerAccess: 'read-only',
          }),
      );
      phase = 'quote-install-only';
      await close(qr);
      await close(qf);
    }
  }
  completed = true;
} catch (error) {
  try {
    privateFile(
      join(runRoot, 'last-error.private.txt'),
      String(error?.stack ?? error) +
        '\n' +
        String(error?.cause?.stack ?? error?.cause ?? ''),
    );
  } catch {
    /* private best effort */
  }
  console.error('A04_NATIVE_FAILED phase=' + phase);
  process.exitCode = 1;
} finally {
  for (const c of [...live]) await close(c).catch(() => {});
  if (pgPid) {
    try {
      assert.equal(pgProof(), pgPid);
      checked(
        pg('pg_ctl', ['-D', pgData, '-m', 'fast', '-w', 'stop'], 30),
        'owned pg stop',
      );
      assert(!existsSync(join(pgData, 'postmaster.pid')));
      cleanup = true;
    } catch {
      process.exitCode = 1;
    }
  } else if (startIntent && existsSync(join(pgData, 'postmaster.pid')))
    process.exitCode = 1;
  ownership.cleanup = cleanup;
  ownership.completed = completed;
  ownership.phase = phase;
  record();
  if (!cleanup || !completed) process.exitCode = 1;
  console.log(
    JSON.stringify({
      profile: 'a04-private-quote-v1',
      completed,
      phase,
      cleanup: { postgres: cleanup },
      redis: 'NOT_USED',
      docker: 'NOT_USED',
      application: 'NOT_MOUNTED',
    }),
  );
}
