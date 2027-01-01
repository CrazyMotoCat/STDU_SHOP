import { prepareNativeFixtureRole } from '../../apps/api/scripts/fixture-role.mjs';
// Linux, isolated synthetic acceptance only. Never connects to an existing DB,
// Redis, API, staff account or document directory. Existing loopback listeners
// fail the run rather than being reused or killed.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer as httpServer, request } from 'node:http';
import { createServer as netServer } from 'node:net';
import { createRequire } from 'node:module';
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  readFile,
  readdir,
  access,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WEB, API, makeActor, login, seedCatalog } from './catalog-fixture.mjs';
import { assertNoServiceEnv } from './lab-guard.mjs';
import { runJourneys } from './journeys.mjs';
import { startOwned, interruptGuard } from './owned-process.mjs';
import {
  labInputs,
  labMigrationInputs,
  catalogReadTarget,
} from './lab-inputs.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const api = resolve(repo, 'apps/api'),
  web = resolve(repo, 'apps/web');
const require = createRequire(resolve(api, 'package.json')),
  { Client } = require('pg');
const exe = process.execPath,
  prisma = require.resolve('prisma/build/index.js'),
  tsx = require.resolve('tsx', { paths: [repo] }),
  next = require.resolve('next/dist/bin/next', { paths: [web] });
const mode = process.argv[2] ?? 'full';
const repeat = Number(process.argv[3]),
  width = Number(process.argv[4]);
assert.ok(
  [1, 2].includes(repeat) && [360, 768, 1440].includes(width),
  'Usage: lab.mjs full|navigation|cadence-c [1|2] [360|768|1440]; use matrix.mjs for all 6 labs',
);
assert.ok(
  ['navigation', 'full', 'cadence-c'].includes(mode),
  'mode: navigation, full or cadence-c',
);
assert.equal(process.platform, 'linux');
assert.equal(
  await access(join(api, 'prisma.config.ts')).then(() => true),
  true,
);
await assertNoServiceEnv(repo);
assert.equal(
  process.env.M2_LAB_ENTRY,
  'owned-supervisor',
  'Use the guarded lab.mjs entry',
);
const inputs = labInputs();
// Standalone lab execution must not inherit ambient DB/provider settings.
for (const key of Object.keys(process.env))
  if (!Object.hasOwn(inputs, key)) delete process.env[key];
const checkWithdrawals = process.argv[5] === '--passport-withdrawals';
assert.ok(
  process.argv.length === 5 ||
    (process.argv.length === 6 && checkWithdrawals && mode === 'cadence-c'),
  'Unexpected lab arguments',
);
let withdrawalReceipt;
const labId = randomBytes(8).toString('hex'),
  dbName = 'stdu_cat03_test_' + labId;
const runDir = await mkdtemp(join(tmpdir(), 'stdu-m2-journeys-'));
await writeFile(join(runDir, 'owner'), labId, { mode: 0o600 });
const base = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  LANG: 'C.UTF-8',
  TZ: 'UTC',
  NEXT_TELEMETRY_DISABLED: '1',
  XDG_CONFIG_HOME: runDir,
  ...Object.fromEntries(
    ['LD_LIBRARY_PATH', 'PRISMA_SCHEMA_ENGINE_BINARY', 'NODE_EXTRA_CA_CERTS']
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  ),
};
const pgBin = process.env.M2_FINAL_PG_BIN ?? '',
  pg = (name) => (pgBin ? join(pgBin, name) : name);
const redis = process.env.M2_FINAL_REDIS_SERVER ?? 'redis-server';
const usedPorts = new Set();
const children = new Set();
const guard = interruptGuard(() => {
  for (const c of children) void stop(c).catch(() => {});
});
let proxy, db, worker;
function child(bin, args, cwd, env) {
  guard.check();
  const c = startOwned(bin, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { p } = c;
  children.add(c);
  let tail = '';
  const logs = (d) => {
    tail = (tail + d.toString()).slice(-5000);
  };
  p.stdout.on('data', logs);
  p.stderr.on('data', logs);
  Object.defineProperty(c, 'tail', { get: () => tail });
  return c;
}
async function stop(c) {
  if (!c) return;
  await c.stop();
  children.delete(c);
}
async function run(bin, args, cwd, env, timeout = 90000) {
  const c = child(bin, args, cwd, env);
  try {
    const r = await Promise.race([
      c.closed,
      delay(timeout, null, { ref: false }),
    ]);
    guard.check();
    const status = r
      ? `code=${r.code} signal=${r.signal ?? 'none'}`
      : 'timeout';
    assert.ok(
      r && r.code === 0,
      bin + ' failed (' + status + '): ' + (r?.error ?? c.tail),
    );
    return c.tail;
  } finally {
    await stop(c);
  }
}
function start(bin, args, cwd, env) {
  return child(bin, args, cwd, env);
}
async function listen(s, port = 0) {
  await new Promise((ok, bad) => {
    s.once('error', bad);
    s.listen(port, '127.0.0.1', ok);
  });
  return s.address().port;
}
async function close(s) {
  if (!s?.listening) return;
  await new Promise((ok, bad) => {
    s.close((e) => (e ? bad(e) : ok()));
    s.closeAllConnections?.();
  });
}
async function free(port = 0) {
  const s = netServer();
  const n = await listen(s, port);
  await close(s);
  return n;
}
async function until(test, c, name, timeout = 90000) {
  const until = Date.now() + timeout;
  let last;
  for (;;) {
    guard.check();
    if (c && (c.p.exitCode !== null || c.p.signalCode !== null))
      throw Error(name + ' exited ' + c.tail);
    try {
      if (await test()) return;
    } catch (e) {
      last = e;
    }
    if (Date.now() > until)
      throw Error(
        name +
          ' readiness: ' +
          String(last ?? 'timeout') +
          ' ' +
          (c?.tail ?? ''),
      );
    await delay(200);
  }
}
function makeProxy() {
  let arm = null,
    seen = 0,
    recovered = false;
  const server = httpServer((req, res) => {
    const target = catalogReadTarget(req.method, req.url);
    if (!target) {
      res.writeHead(405);
      res.end();
      return;
    }
    const u = target.url;
    const match =
      arm &&
      u.pathname === '/v1/public/catalog/products' &&
      u.searchParams.get('q') === arm &&
      !u.searchParams.has('categorySlug');
    if (match && seen === 0) {
      seen++;
      res.writeHead(503, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json',
      });
      res.end('{"code":"DEPENDENCY_UNAVAILABLE"}');
      return;
    }
    const upstream = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.path,
        method: 'GET',
        headers: { accept: 'application/json' },
        timeout: 15000,
      },
      (r) => {
        if (match && seen === 1 && r.statusCode === 200) recovered = true;
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on('close', () => upstream.destroy());
    upstream.end();
  });
  return {
    server,
    arm(q) {
      assert.ok(!arm || recovered);
      arm = q;
      seen = 0;
      recovered = false;
    },
    remaining: () => (seen === 0 ? 1 : 0),
    recovered: () => recovered,
  };
}
const output = resolve(repo, '.local/m2-final');
await mkdir(output, { recursive: true });
const report = join(output, labId + '-' + mode + '.jsonl');
const full = mode !== 'navigation';
let phaseError;
let browserCleanupUncertain = false;
try {
  await free(3000);
  await free(3001);
  const pgPort = await free(),
    redisPort = await free();
  assert.ok(pgPort !== 5432 && redisPort !== 6379 && pgPort !== redisPort);
  for (const port of [pgPort, redisPort, 3000, 3001]) usedPorts.add(port);
  const secret = () => randomBytes(32).toString('hex'),
    ownerPassword = secret(),
    runtimePassword = secret(),
    redisPassword = secret(),
    scannerPassword = secret();
  const url = (user, pwd, db) =>
    'postgresql://' + user + ':' + pwd + '@127.0.0.1:' + pgPort + '/' + db;
  const ownerUrl = url('lab_owner', ownerPassword, dbName),
    runtimeUrl = url('stdu_runtime', runtimePassword, dbName);
  const envMigration = labMigrationInputs(base, ownerUrl, runtimePassword);
  const pgData = join(runDir, 'pg'),
    passwordPath = join(runDir, 'pgpw');
  await writeFile(passwordPath, ownerPassword, { mode: 0o600 });
  await run(
    pg('initdb'),
    [
      '-D',
      pgData,
      '-U',
      'lab_owner',
      '--auth=scram-sha-256',
      '--pwfile=' + passwordPath,
      '--no-locale',
      '--encoding=UTF8',
    ],
    runDir,
    base,
  );
  await rm(passwordPath);
  const pgChild = start(
    pg('postgres'),
    ['-D', pgData, '-h', '127.0.0.1', '-p', String(pgPort), '-k', ''],
    runDir,
    base,
  );
  await until(
    async () => {
      const c = new Client({
        connectionString: url('lab_owner', ownerPassword, 'postgres'),
        connectionTimeoutMillis: 1000,
      });
      try {
        await c.connect();
        await c.query('CREATE DATABASE ' + dbName);
        return true;
      } finally {
        await c.end();
      }
    },
    pgChild,
    'PostgreSQL',
  );
  db = new Client({ connectionString: ownerUrl });
  await db.connect();
  await db.query('CREATE SCHEMA cat03_test_guard');
  await db.query('REVOKE ALL ON SCHEMA cat03_test_guard FROM PUBLIC');
  await db.query(
    'CREATE TABLE cat03_test_guard.lab_identity(id text primary key)',
  );
  await db.query('INSERT INTO cat03_test_guard.lab_identity VALUES ($1)', [
    labId,
  ]);
  const redisConfig = join(runDir, 'redis.conf');
  await writeFile(
    redisConfig,
    'bind 127.0.0.1\nprotected-mode yes\nport ' +
      redisPort +
      '\ndir ' +
      runDir +
      '\nsave ""\nappendonly no\nrequirepass ' +
      redisPassword +
      '\n',
    { mode: 0o600 },
  );
  const red = start(redis, [redisConfig], runDir, base);
  const store = join(runDir, 'files');
  await mkdir(store, { mode: 0o700 });
  await prepareNativeFixtureRole(pgData, ownerUrl, runtimePassword);
  await run(exe, [prisma, 'generate'], api, envMigration);
  await run(exe, [prisma, 'migrate', 'deploy'], api, envMigration);
  if (full) {
    await run(
      exe,
      ['--import', tsx, 'scripts/cat03-synthetic-policy-activate.ts'],
      api,
      {
        ...envMigration,
        CAT03_LAB_ID: labId,
        CAT03_SYNTHETIC_LAB_ACTIVATE: labId,
        CAT03_SCANNER_COMPONENT_GO: 'c00f476fee25c0e79bf04cb79ed7900700eb518b',
      },
    );
    assert.match(scannerPassword, /^[0-9a-f]{64}$/);
    await db.query(
      "ALTER ROLE stdu_catalog_document_scanner LOGIN PASSWORD '" +
        scannerPassword +
        "'",
    );
  }
  const enabled = await db.query(
    "SELECT active,ready_until FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1'",
  );
  assert.deepEqual(enabled.rows, [{ active: full, ready_until: null }]);
  const apiEnv = {
    ...base,
    APP_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: '3001',
    COOKIE_PROFILE: 'loopback',
    STAFF_ORIGINS: WEB,
    FILE_STORAGE_ROOT: store,
    SESSION_HMAC_KEY: secret(),
    RATE_LIMIT_KEY: secret(),
    STAFF_DATABASE_URL: runtimeUrl,
    REDIS_URL: 'redis://:' + redisPassword + '@127.0.0.1:' + redisPort,
  };
  const apiProcess = start(exe, ['--import', tsx, 'src/main.ts'], api, apiEnv);
  await until(
    async () => {
      const r = await fetch(API + '/health/live', {
        signal: AbortSignal.timeout(2000),
      });
      return r.status === 200;
    },
    apiProcess,
    'real Nest',
  );
  assert.equal(red.p.exitCode, null);
  const { IdentityCrypto } =
    await import('../../apps/api/src/identity/crypto.ts');
  const crypto = new IdentityCrypto();
  const actor = (k) =>
    makeActor(db, labId, k, full, crypto.hashPassword.bind(crypto));
  const author = await login(await actor('author'));
  const publisher = await login(await actor('publisher'));
  const staff = await actor('staff');
  const catalog = await seedCatalog({
    labId,
    author,
    publisher,
    includeC: full,
  });
  console.log('M2 real catalog published; lab=' + labId + ' mode=' + mode);
  let passport;
  if (full) {
    const { startPassportWorker } = await import('./passport-worker.mjs');
    const { preparePassport } = await import('./passport.mjs');
    worker = await startPassportWorker({
      labId,
      databaseUrl: ownerUrl,
      runtimeDatabaseUrl: runtimeUrl,
      scannerDatabaseUrl: url(
        'stdu_catalog_document_scanner',
        scannerPassword,
        dbName,
      ),
      storageRoot: store,
      repoRoot: repo,
      runDir,
    });
    passport = await preparePassport({
      labId,
      databaseUrl: ownerUrl,
      apiOrigin: API,
      productId: catalog.c.target.id,
      slug: catalog.c.target.slug,
      sku: catalog.c.target.sku,
      author,
      publisher,
      runScannerOnce: worker.runScannerOnce,
    });
  }
  const fault = makeProxy();
  proxy = fault.server;
  const proxyPort = await listen(proxy);
  usedPorts.add(proxyPort);
  const nextEnv = {
    ...base,
    APP_ENV: 'development',
    NEXT_PUBLIC_API_BASE_URL: API,
    API_INTERNAL_URL: 'http://127.0.0.1:' + proxyPort,
  };
  await access(join(web, '.next/BUILD_ID'));
  const webServer = start(
    exe,
    [next, 'start', '--hostname', '127.0.0.1', '--port', '3000'],
    web,
    nextEnv,
  );
  await until(
    async () => {
      const r = await fetch(WEB, { signal: AbortSignal.timeout(8000) });
      return r.status === 200 && (await r.text()).includes('hero-title');
    },
    webServer,
    'real Next.js',
    160000,
  );
  const evidence = await runJourneys({
    catalog,
    staff,
    passport,
    fault,
    report,
    mode,
    width,
    repeat,
    beforeC: full ? () => worker.runScannerOnce('idle') : undefined,
    signal: guard.signal,
    onCleanupUncertain: () => {
      browserCleanupUncertain = true;
    },
  });
  guard.check();
  if (checkWithdrawals) {
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].scenario, 'C');
    assert.equal(evidence[0].ok, true);
    const { provePassportWithdrawals } =
      await import('./passport-withdrawals.mjs');
    withdrawalReceipt = await provePassportWithdrawals({
      labId,
      databaseUrl: ownerUrl,
      apiOrigin: API,
      runDir,
      storageRoot: store,
      primary: catalog.c.target,
      primaryPassport: passport,
      secondary: catalog.c.survivor,
      author,
      publisher,
      revoker: await login(await actor('revoker')),
      archiver: await login(staff),
      runScannerOnce: worker.runScannerOnce,
    });
  }
  guard.check();
  console.log(
    'M2 actual browser rows=' + evidence.length + ' report=' + report,
  );
} catch (error) {
  phaseError = error;
}
try {
  const cleanup = [];
  if (worker)
    cleanup.push(
      await worker.close().then(
        () => true,
        () => false,
      ),
    );
  if (proxy)
    cleanup.push(
      await close(proxy).then(
        () => true,
        () => false,
      ),
    );
  if (db)
    cleanup.push(
      await db.end().then(
        () => true,
        () => false,
      ),
    );
  cleanup.push(
    ...(await Promise.all(
      [...children].map((c) =>
        stop(c).then(
          () => true,
          () => false,
        ),
      ),
    )),
  );
  for (const port of usedPorts)
    cleanup.push(
      await free(port).then(
        () => true,
        () => false,
      ),
    );
  const unconfirmedWorker = (await readdir(runDir)).some((name) =>
    name.startsWith('g02-'),
  );
  if (
    !cleanup.every(Boolean) ||
    children.size ||
    unconfirmedWorker ||
    browserCleanupUncertain
  )
    throw new Error(
      'Unconfirmed owned lab cleanup: ' +
        labId +
        (phaseError ? ' (after ' + phaseError.message + ')' : ''),
      { cause: phaseError },
    );
  assert.equal(await readFile(join(runDir, 'owner'), 'utf8'), labId);
  await rm(runDir, { recursive: true });
  // This is an inner checkpoint, not a proof of empty OS descendants.
  console.log('M2 local cleanup complete: ' + labId);
  guard.check();
} finally {
  guard.close();
}
if (phaseError) throw phaseError;

if (withdrawalReceipt) {
  const path = join(output, labId + '-passport-withdrawals-prepared.json');
  await writeFile(path, JSON.stringify(withdrawalReceipt, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  console.log('M2_PASSPORT_WITHDRAWALS_PREPARED ' + path);
}
