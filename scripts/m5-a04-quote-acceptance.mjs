/** Native A04 private quote acceptance, starting from genuine isolated A01, A02-P, C04, L05 and M06 history. No ordinary deployment, operator DSN, Docker,
 * M3/M4 source or application installation is used. Retain the owned synthetic
 * lab files and sanitized logs for diagnosis; stop only our own processes. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  realpathSync,
  readlinkSync,
  existsSync,
  statSync,
  openSync,
  closeSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { prepareNativeFixtureRole } from '../apps/api/scripts/fixture-role.mjs';
import { prepareToolConfigs } from '../apps/api/scripts/r1-002b-owned-containers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const directSchemaProof =
  args.length === 1 && args[0] === '--direct-schema-proof';
assert(args.length === 0 || directSchemaProof);
const require = createRequire(
  new URL('../apps/api/package.json', import.meta.url),
);
const { Client } = require('pg');
const { Redis } = require('ioredis');
const pgBin = realpathSync(process.env.M5_A04_PG_BIN ?? '');
const redisBin = realpathSync(process.env.M5_A04_REDIS_BIN ?? '');
const envBase = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    [
      'PATH',
      'HOME',
      'LD_LIBRARY_PATH',
      'LANG',
      'LC_ALL',
      'FONTCONFIG_PATH',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
      'NODE_EXTRA_CA_CERTS',
    ].includes(k),
  ),
);
const envClean = { ...envBase, LC_ALL: 'C' };
// Do not inherit any client-routing or ordinary deployment DSN override.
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

const pg = (name, args, seconds = 60) =>
  spawnSync(join(pgBin, name), args, {
    env: envClean,
    encoding: 'utf8',
    timeout: seconds * 1000,
    maxBuffer: 64 * 1024,
  });
function checked(result, phase) {
  if (result.status !== 0) throw Error(phase + ' failed');
  return result.stdout;
}
assert.match(
  checked(pg('postgres', ['--version']), 'postgres version'),
  /^postgres \(PostgreSQL\) 18\.6\s*$/,
);
assert.match(
  checked(
    spawnSync(redisBin, ['--version'], {
      env: envClean,
      encoding: 'utf8',
      timeout: 5000,
    }),
    'Redis version',
  ),
  /Redis server v=8\.10\.1\b/,
);
assert.equal(process.platform, 'linux');
const runId = randomUUID(),
  nonce = randomBytes(32).toString('hex');
const ownPassword = () => randomBytes(32).toString('base64url');
const ownerPass = ownPassword(),
  runtimePass = ownPassword(),
  fixturePass = ownPassword(),
  redisPass = ownPassword();
const runRoot = mkdtempSync(join(tmpdir(), 'stdu-m5-a04-native-'));
const pgData = join(runRoot, 'pgdata'),
  redisDirectory = join(runRoot, 'redis');
const pgLog = join(runRoot, 'postgres.log'),
  redisLog = join(runRoot, 'redis.log'),
  ledger = join(runRoot, 'ownership.json');
const dbName = 'stdu_m5_a01_test';
mkdirSync(redisDirectory, { mode: 0o700 });
let pgStarted = false,
  pgPid,
  redisProcess,
  redisIdentity,
  pgPort,
  redisPort,
  owner,
  redis;
let receipt,
  phase = 'fresh-cluster',
  finished = false,
  cleanupFailures = [];
let interrupted = false;
process.once('SIGINT', () => {
  interrupted = true;
});
process.once('SIGTERM', () => {
  interrupted = true;
});
const identityRecord = {
  kind: 'M5_A04_OWNED_NATIVE_FIXTURE',
  runId,
  runRoot,
  pgData,
  redisDirectory,
  pgStarted: false,
  redisStarted: false,
  completed: false,
  cleanup: { postgres: false, redis: false },
};
const record = () =>
  writeFileSync(ledger, JSON.stringify(identityRecord, null, 2) + '\n', {
    mode: 0o600,
  });
record();
const connections = new Set();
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
    await new Promise((ok, no) =>
      server.close((err) => (err ? no(err) : ok())),
    );
    if (p > 1024 && ![3000, 3001, 5432, 6379, pgPort, redisPort].includes(p))
      return p;
  }
  throw Error('Own loopback ports unavailable');
}
async function connect(uri, name) {
  const c = new Client({
    connectionString: uri,
    ssl: false,
    application_name: name,
    connectionTimeoutMillis: 3000,
    query_timeout: 10000,
    statement_timeout: 9000,
  });
  c.on('error', () => {});
  await c.connect();
  connections.add(c);
  return c;
}
async function closeClient(c) {
  if (!c) return;
  try {
    await c.end();
  } finally {
    connections.delete(c);
  }
}
async function one(c, text, values = []) {
  const x = await c.query(text, values);
  assert.equal(x.rows.length, 1);
  return x.rows[0];
}
function uri(role, password, database, port) {
  return (
    'postgresql://' +
    role +
    ':' +
    encodeURIComponent(password) +
    '@127.0.0.1:' +
    port +
    '/' +
    database
  );
}
function pgProof() {
  const pidfile = readFileSync(join(pgData, 'postmaster.pid'), 'utf8').split(
    /\r?\n/,
  );
  const pid = Number(pidfile[0]);
  assert(Number.isSafeInteger(pid) && pid > 1);
  assert.equal(realpathSync(pgData), pgData);
  assert(!statSync(pgData).isSymbolicLink());
  assert.equal(pidfile[1], pgData);
  assert.equal(Number(pidfile[3]), pgPort);
  assert.equal(pidfile[7]?.trim(), 'ready');
  assert.equal(readlinkSync('/proc/' + pid + '/cwd'), pgData);
  return pid;
}
async function provePg(c, database, role) {
  const row = await one(
    c,
    `SELECT current_database() db,current_user::text role,session_user::text session_role,
     host(inet_server_addr()) host,inet_server_port() port,current_setting('data_directory') dir,
     (SELECT system_identifier::text FROM pg_control_system()) system,
     to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') boot,
     (SELECT oid::text FROM pg_database WHERE datname=current_database()) oid`,
  );
  assert.equal(row.db, database);
  assert.equal(row.role, role);
  assert.equal(row.session_role, role);
  assert.equal(row.host, '127.0.0.1');
  assert.equal(row.port, pgPort);
  assert.equal(row.dir, pgData);
  assert.match(row.system, /^[0-9]+$/);
  assert.match(row.oid, /^[0-9]+$/);
  assert.equal(pgProof(), pgPid);
  return row;
}
async function verifyRestricted(c, role) {
  const row = await one(
    c,
    `SELECT current_user::text role, current_user=session_user AS same,
  NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls AND rolcanlogin AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid OR roleid=pg_roles.oid) AS restricted
  FROM pg_roles WHERE rolname=current_user`,
  );
  assert.deepEqual(row, { role, same: true, restricted: true });
}
function runChild(
  program,
  args,
  env,
  label,
  milliseconds = 120000,
  cwd = root,
) {
  const path = join(runRoot, label + '.log'),
    fd = openSync(path, 'wx', 0o600);
  let result;
  try {
    result = spawnSync(program, args, {
      cwd,
      env,
      stdio: ['ignore', fd, fd],
      timeout: milliseconds,
      killSignal: 'SIGTERM',
    });
  } finally {
    closeSync(fd);
  }
  if (result.status !== 0)
    throw Error(label + ' failed; inspect owned local log');
  if (interrupted)
    throw Error(
      'Interrupted after bounded child; owned resource cleanup required',
    );
  return readFileSync(path, 'utf8');
}
async function stopOwned() {
  const failures = [];
  try {
    for (const c of [...connections]) await closeClient(c).catch(() => {});
    if (redis) {
      try {
        if (
          redisIdentity &&
          Number(redisIdentity.processId) === redisProcess?.pid &&
          redisProcess.exitCode === null &&
          redisProcess.signalCode === null
        ) {
          const info = await redis.info('server');
          assert(info.includes('run_id:' + redisIdentity.runId));
          assert(info.includes('process_id:' + redisIdentity.processId));
          assert(info.includes('tcp_port:' + redisPort));
          redis.disconnect();
          redisProcess.kill('SIGTERM');
          const deadline = Date.now() + 10000;
          while (
            redisProcess.exitCode === null &&
            redisProcess.signalCode === null &&
            Date.now() < deadline
          )
            await sleep(50);
          assert(
            redisProcess.exitCode !== null || redisProcess.signalCode !== null,
            'owned Redis must stop',
          );
          identityRecord.cleanup.redis = true;
        } else if (
          redisProcess &&
          (redisProcess.exitCode !== null || redisProcess.signalCode !== null)
        ) {
          redis.disconnect();
          identityRecord.cleanup.redis = true;
        } else {
          redis.disconnect();
          if (redisProcess) failures.push('REDIS_OWNERSHIP_NOT_CONFIRMED');
        }
      } catch {
        failures.push('REDIS_STOP_NOT_CONFIRMED');
        redis.disconnect();
      }
    } else if (
      redisProcess &&
      (redisProcess.exitCode !== null || redisProcess.signalCode !== null)
    )
      identityRecord.cleanup.redis = true;
  } catch {
    failures.push('CONNECTION_CLEANUP_UNCERTAIN');
  }
  // Even if Redis failed during its authentication startup, our directly
  // spawned child handle is local ownership. Never target a server by port.
  if (
    redisProcess &&
    redisProcess.exitCode === null &&
    redisProcess.signalCode === null &&
    !redisIdentity
  ) {
    try {
      assert.equal(identityRecord.redisPid, redisProcess.pid);
      assert.equal(
        realpathSync('/proc/' + redisProcess.pid + '/exe'),
        redisBin,
      );
      redisProcess.kill('SIGTERM');
      const end = Date.now() + 10000;
      while (
        redisProcess.exitCode === null &&
        redisProcess.signalCode === null &&
        Date.now() < end
      )
        await sleep(50);
      assert(
        redisProcess.exitCode !== null || redisProcess.signalCode !== null,
      );
      identityRecord.cleanup.redis = true;
    } catch {
      failures.push('REDIS_STARTUP_CHILD_OWNERSHIP_OR_STOP_NOT_CONFIRMED');
    }
  }
  if (pgStarted) {
    try {
      assert.equal(pgProof(), pgPid);
      checked(
        pg('pg_ctl', ['-D', pgData, '-m', 'fast', '-w', 'stop'], 30),
        'owned pg stop',
      );
      assert(!existsSync(join(pgData, 'postmaster.pid')));
      identityRecord.cleanup.postgres = true;
    } catch {
      failures.push('POSTGRES_STOP_NOT_CONFIRMED');
    }
  }
  if (
    identityRecord.pgStartIntent &&
    !pgStarted &&
    existsSync(join(pgData, 'postmaster.pid'))
  )
    failures.push('POSTGRES_STARTUP_OWNERSHIP_NOT_CONFIRMED');
  cleanupFailures = failures;
  identityRecord.cleanupFailures = failures;
  identityRecord.completed = finished;
  record();
}
try {
  pgPort = await freePort();
  redisPort = await freePort();
  identityRecord.pgPort = pgPort;
  identityRecord.redisPort = redisPort;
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
  identityRecord.pgStartIntent = true;
  record();
  checked(
    pg('pg_ctl', ['-D', pgData, '-l', pgLog, '-w', 'start'], 60),
    'owned pg start',
  );
  pgStarted = true;
  pgPid = pgProof();
  identityRecord.pgStarted = true;
  identityRecord.pgPid = pgPid;
  record();
  const adminUri = uri('postgres', ownerPass, 'postgres', pgPort),
    ownerUri = uri('postgres', ownerPass, dbName, pgPort),
    runtimeUri = uri('stdu_runtime', runtimePass, dbName, pgPort),
    fixtureUri = uri('m5dev_fixture', fixturePass, dbName, pgPort);
  const admin = await connect(adminUri, 'm5-a01-own-bootstrap');
  const system = await provePg(admin, 'postgres', 'postgres');
  const fresh = await one(
    admin,
    `SELECT (SELECT count(*)::int FROM pg_tables WHERE schemaname='public') tables,
  (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('stdu_runtime','m5dev_fixture')) roles,
  (SELECT count(*)::int FROM pg_database WHERE NOT datistemplate) databases`,
  );
  assert.deepEqual(fresh, { tables: 0, roles: 0, databases: 1 });
  await admin.query('CREATE DATABASE stdu_m5_a01_test');
  await admin.query('BEGIN');
  try {
    await provePg(admin, 'postgres', 'postgres');
    await admin.query(
      "SELECT set_config('stdu.m5dev_fixture_password',$1,true)",
      [fixturePass],
    );
    await admin.query(
      `DO $f$ BEGIN EXECUTE format('CREATE ROLE m5dev_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',current_setting('stdu.m5dev_fixture_password')); END $f$`,
    );
    await admin.query('COMMIT');
  } catch (e) {
    await admin.query('ROLLBACK').catch(() => {});
    throw e;
  }
  await closeClient(admin);
  owner = await connect(ownerUri, 'm5-a01-owned-installer');
  const row = await provePg(owner, dbName, 'postgres');
  assert.equal(row.system, system.system);
  await prepareNativeFixtureRole(pgData, ownerUri, runtimePass);
  // Exact fresh-owned DB only; ordinary runtime and fixture have no temp or
  // schema-creation privilege. Existing migrations provide their own grants.
  await provePg(owner, dbName, 'postgres');
  await owner.query(
    'REVOKE CREATE,TEMPORARY ON DATABASE stdu_m5_a01_test FROM PUBLIC,stdu_runtime,m5dev_fixture; REVOKE CREATE ON SCHEMA public FROM PUBLIC,stdu_runtime,m5dev_fixture; REVOKE EXECUTE ON FUNCTION pg_catalog.pg_control_system() FROM PUBLIC,stdu_runtime,m5dev_fixture;',
  );

  for (const [u, role] of [
    [runtimeUri, 'stdu_runtime'],
    [fixtureUri, 'm5dev_fixture'],
  ]) {
    const c = await connect(u, 'm5-a01-owned-role-proof');
    await verifyRestricted(c, role);
    await closeClient(c);
  }
  receipt = {
    runId,
    systemIdentifier: row.system,
    databaseOid: row.oid,
    databaseName: dbName,
    ownerRole: 'postgres',
    runtimeRole: 'stdu_runtime',
    fixtureRole: 'm5dev_fixture',
    host: '127.0.0.1',
    port: pgPort,
    postmasterStartedAt: row.boot,
    markerNonce: nonce,
  };
  phase = 'owned-redis';
  const config = join(redisDirectory, 'redis.conf');
  privateFile(
    config,
    `bind 127.0.0.1\nport ${redisPort}\nprotected-mode yes\nrequirepass ${redisPass}\ndaemonize no\ndir ${redisDirectory}\nlogfile ${redisLog}\nsave ""\nappendonly no\n`,
  );
  identityRecord.redisStartIntent = true;
  record();
  redisProcess = spawn(redisBin, [config], {
    env: envClean,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  identityRecord.redisPid = redisProcess.pid;
  record();
  const redisUri =
    'redis://default:' +
    encodeURIComponent(redisPass) +
    '@127.0.0.1:' +
    redisPort +
    '/0';
  for (let i = 0; i < 100; i++) {
    const c = new Redis(redisUri, {
      lazyConnect: true,
      connectTimeout: 1000,
      commandTimeout: 1000,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
    });
    c.on('error', () => {});
    try {
      await c.connect();
      assert.equal(await c.ping(), 'PONG');
      redis = c;
      break;
    } catch {
      c.disconnect();
      await sleep(100);
    }
  }
  assert(redis);
  assert.equal(await redis.dbsize(), 0);
  const info = await redis.info('server');
  redisIdentity = {
    processId: /^process_id:(\d+)\r?$/m.exec(info)?.[1],
    runId: /^run_id:([0-9a-f]{40})\r?$/m.exec(info)?.[1],
  };
  assert.equal(Number(redisIdentity.processId), redisProcess.pid);
  assert(redisIdentity.runId);
  assert(info.includes('tcp_port:' + redisPort));
  identityRecord.redisStarted = true;
  identityRecord.redisPid = redisProcess.pid;
  identityRecord.redisRunId = redisIdentity.runId;
  record();
  const redisProof = {
    port: redisPort,
    key: 'stdu:m5dev:' + runId + ':owner',
    nonce: randomBytes(32).toString('hex'),
  };
  assert.equal(
    await redis.set(redisProof.key, redisProof.nonce, 'EX', 1800, 'NX'),
    'OK',
  );
  const privateProof = join(runRoot, 'instance.private.json');
  // The privileged QA parent reads this mode-0600 file. Its separate Nest
  // child receives neither this capability path nor any owner/fixture DSN.
  privateFile(
    privateProof,
    JSON.stringify({
      receipt,
      redisProof,
      ownerUri,
      fixtureUri,
      a02Nonce: randomBytes(32).toString('hex'),
      cNonce: randomBytes(32).toString('hex'),
      lNonce: randomBytes(32).toString('hex'),
      marginNonce: randomBytes(32).toString('hex'),
      quoteNonce: randomBytes(32).toString('hex'),
    }),
  );
  const commonEnv = {
    ...envClean,
    APP_ENV: 'development',
    NODE_ENV: 'test',
    M5_DEVELOPMENT_ISOLATED: 'a01-v1',
    M5_A04_TEST_ENABLED: 'true',
    M5_A04_DIRECT_SCHEMA_PROOF: directSchemaProof ? 'true' : 'false',
    M5_A04_RECEIPT_FILE: privateProof,
    HOST: '127.0.0.1',
    PORT: '3001',
    COOKIE_PROFILE: 'loopback',
    STAFF_ORIGINS: 'http://127.0.0.1:3000',
    STAFF_DATABASE_URL: runtimeUri,
    DATABASE_URL: runtimeUri,
    REDIS_URL: redisUri,
    SESSION_HMAC_KEY: randomBytes(32).toString('hex'),
    RATE_LIMIT_KEY: randomBytes(32).toString('hex'),
    CHECKPOINT_DISABLE: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    INQUIRY_PUBLIC_ENABLED: 'false',
    SUPPLIER_INGESTION_WORKER_ENABLED: 'false',
  };
  phase = 'baseline-prisma';
  const configs = prepareToolConfigs(
    runRoot,
    root,
    require.resolve('prisma/config'),
  );
  const prisma = require.resolve('prisma/build/index.js');
  // Ownership module and exact marker bootstrap are supplied by the isolated
  // installer. No ordinary operator migration or ambient .env is used.
  Object.assign(process.env, commonEnv);
  const installer =
    await import('../apps/api/test/m5-development/install/ownership.ts');
  await installer.assertM5DevOwnerTarget(owner, receipt);
  runChild(
    process.execPath,
    [prisma, 'generate', '--config', configs.prisma],
    {
      ...envClean,
      APP_ENV: 'development',
      NODE_ENV: 'test',
      MIGRATION_DATABASE_URL: runtimeUri,
      CHECKPOINT_DISABLE: '1',
    },
    'prisma-generate',
  );
  await installer.assertM5DevOwnerTarget(owner, receipt);
  runChild(
    process.execPath,
    [prisma, 'migrate', 'deploy', '--config', configs.prisma],
    {
      ...envClean,
      APP_ENV: 'development',
      NODE_ENV: 'test',
      MIGRATION_DATABASE_URL: ownerUri,
      CHECKPOINT_DISABLE: '1',
    },
    'prisma-migrate',
    180000,
  );
  phase = 'a01-baseline-install';
  // Install genuine A01; the privileged Vitest parent first creates actual
  // historical A01 roots/receipts through its own real Nest child, closes
  // all other DB connections and performs the independently guarded 03 A02
  // upgrade. No A02 structural-probe/02 schema is installed.
  await installer.installM5DevSchema(owner, receipt);
  await closeClient(owner);
  owner = undefined;
  phase = directSchemaProof
    ? 'a04-direct-schema-proof'
    : 'a04-private-quote-runtime';
  const vitest = join(
    dirname(require.resolve('vitest/package.json')),
    'vitest.mjs',
  );
  const log = runChild(
    process.execPath,
    [
      vitest,
      'run',
      '--config',
      configs.vitest,
      'apps/api/test/r1-014b-a04-private-quote.runtime.test.ts',
    ],
    commonEnv,
    phase,
    480000,
  );
  assert(
    (directSchemaProof
      ? /Tests\s+1 passed \(1\)/
      : /Tests\s+6 passed \(6\)/
    ).test(log) && !/[0-9]+ skipped/.test(log),
  );
  assert(
    log.includes('A04_CHILD_READY_RESTRICTED') &&
      log.includes(
        directSchemaProof ? 'A04_DIRECT_SCHEMA_RECEIPT' : 'A04_RUNTIME_RECEIPT',
      ) &&
      log.includes('A01_PREDECESSOR_HISTORY_WITNESS') &&
      log.includes('A02_P_PREDECESSOR_HISTORY_WITNESS') &&
      log.includes('A02_C_PREDECESSOR_HISTORY_WITNESS') &&
      log.includes('A02_L_PREDECESSOR_HISTORY_WITNESS') &&
      log.includes('A03_PREDECESSOR_HISTORY_WITNESS'),
  );
  process.stdout.write(log.replaceAll(runRoot, 'OWNED-A04-RUN'));
  finished = true;
} catch (error) {
  try {
    privateFile(
      join(runRoot, 'last-error.private.txt'),
      String(error?.stack ?? error),
    );
  } catch {
    // Best-effort private diagnostics only; cleanup still executes.
  }
  console.error(
    'A04 native acceptance did not complete:',
    phase,
    'inspect owned private diagnostic',
  );
} finally {
  await stopOwned();
  console.log(
    JSON.stringify({
      profile: 'A04_PRIVATE_QUOTE_SYNTHETIC_NATIVE_ONLY',
      mode: directSchemaProof
        ? 'DIRECT_SCHEMA_PROOF_FROM_A01_AND_A02_P_AND_A02_C_AND_A02_L_AND_A03'
        : 'HTTP_RUNTIME_UPGRADE_FROM_A01_AND_A02_P_AND_A02_C_AND_A02_L_AND_A03',
      completed: finished,
      phase,
      cleanup: identityRecord.cleanup,
      cleanupFailures,
      DOCKER_RESOURCES: 'NOT_USED',
    }),
  );
}
process.exitCode =
  finished &&
  identityRecord.cleanup.postgres &&
  identityRecord.cleanup.redis &&
  cleanupFailures.length === 0
    ? 0
    : 1;
