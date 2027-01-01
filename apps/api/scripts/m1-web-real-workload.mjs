import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import {
  isolatedEnvironment,
  prepareToolConfigs,
  workerLease,
} from './r1-002b-owned-containers.mjs';
import { verifyM1RealWorkload } from '../../../scripts/m1-web-real-receipt.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const api = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const exec = promisify(execFile);
const git = async (...args) =>
  (
    await exec('git', args, { cwd: root, timeout: 10000, encoding: 'utf8' })
  ).stdout.trim();
const port = (n) => Number.isInteger(n) && n > 0 && n <= 65535;
const password = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
async function waitPg(url) {
  const end = Date.now() + 45000;
  do {
    const db = new Client({
      connectionString: url,
      connectionTimeoutMillis: 1500,
      query_timeout: 5000,
      statement_timeout: 5000,
    });
    db.on('error', () => {});
    try {
      await db.connect();
      await db.query('SELECT 1');
      return db;
    } catch {
      await db.end();
      await delay(250);
    }
  } while (Date.now() < end);
  throw Error('Owned PostgreSQL not ready');
}
async function waitRedis(url) {
  const end = Date.now() + 45000;
  do {
    const observer = new Redis(url, {
      lazyConnect: true,
      connectTimeout: 1500,
      commandTimeout: 2000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    observer.on('error', () => {});
    try {
      await observer.connect();
      assert.equal(await observer.ping(), 'PONG');
      return observer;
    } catch {
      observer.disconnect();
      await delay(250);
    }
  } while (Date.now() < end);
  throw Error('Owned Redis not ready');
}
async function command(args, env, label) {
  try {
    await exec(process.execPath, args, {
      cwd: api,
      env,
      timeout: 120000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });
  } catch {
    throw Error(
      'Isolated M1 ' +
        label +
        ' failed (no credential-bearing child output retained)',
    );
  }
}

// Only the hosted entry below consumes a Docker lease. The native diagnostic
// may call this core with a separately owned freshly initdb'd cluster/Redis,
// but it never emits built-image evidence. No ambient service DSN is used.
async function runM1RealWorkload({
  lease,
  run,
  pgPassword,
  webPort,
  sha,
  tree,
  profile,
  browserExecutable,
  schemaEngine,
}) {
  assert.ok(['built-image', 'native-standalone'].includes(profile));
  assert.ok(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(run));
  const [pgPort, redisPort] = lease.ports;
  assert.ok(
    [pgPort, redisPort, webPort].every(port) &&
      new Set([pgPort, redisPort, webPort]).size === 3 &&
      password(pgPassword),
  );
  assert.equal(await git('rev-parse', 'HEAD'), sha);
  assert.equal(await git('rev-parse', 'HEAD^{tree}'), tree);
  assert.equal(await git('status', '--porcelain'), '');
  assert.equal(realpathSync(lease.dir), lease.dir);
  assert.equal(realpathSync(lease.storage), join(lease.dir, 'private-files'));
  assert.ok(lstatSync(lease.storage).isDirectory());
  assert.deepEqual(readdirSync(lease.storage), []);
  const migrationUrl =
    'postgresql://postgres:' +
    pgPassword +
    '@127.0.0.1:' +
    pgPort +
    '/postgres';
  const runtimePassword = randomBytes(32).toString('base64url');
  const runtimeUrl =
    'postgresql://stdu_runtime:' +
    runtimePassword +
    '@127.0.0.1:' +
    pgPort +
    '/postgres?application_name=m1-web-real-api';
  const redisUrl = 'redis://127.0.0.1:' + redisPort + '/0';
  const pg = await waitPg(migrationUrl);
  let redis;
  try {
    // Refuse a populated target before any DDL. Docker ownership was checked
    // by workerLease; native diagnostics supply only their own fresh cluster.
    const identity = (
      await pg.query(
        "SELECT current_database() AS db,current_user AS actor,current_setting('server_version_num') AS version,(SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS tables,(SELECT count(*)::int FROM pg_roles WHERE rolname='stdu_runtime') AS roles,(SELECT count(*)::int FROM pg_namespace WHERE nspname='fixture_sentinel') AS sentinels",
      )
    ).rows[0];
    assert.deepEqual(identity, {
      db: 'postgres',
      actor: 'postgres',
      version: '180006',
      tables: 0,
      roles: 0,
      sentinels: 0,
    });
    const system = (
      await pg.query(
        'SELECT system_identifier::text AS system FROM pg_control_system()',
      )
    ).rows[0].system;
    assert.match(system, /^[0-9]+$/);
    async function verifyNativeTarget(client) {
      assert.equal(realpathSync(lease.pgData), join(lease.dir, 'pgdata'));
      const pid = readFileSync(
        join(lease.pgData, 'postmaster.pid'),
        'utf8',
      ).split('\n');
      assert.equal(pid[1], lease.pgData);
      assert.equal(Number(pid[3]), pgPort);
      assert.equal(
        (await client.query('SHOW data_directory')).rows[0].data_directory,
        lease.pgData,
      );
    }
    if (profile === 'native-standalone') await verifyNativeTarget(pg);
    redis = await waitRedis(redisUrl);
    assert.equal(await redis.dbsize(), 0);
    assert.match(await redis.info('server'), /^redis_version:8\.10\.1\r?$/m);
    const sentinel = randomUUID(),
      key = 'm1-real-sentinel:' + run;
    await pg.query(
      'CREATE SCHEMA fixture_sentinel; CREATE TABLE fixture_sentinel.sentinel (key text PRIMARY KEY, payload text NOT NULL)',
    );
    await pg.query('INSERT INTO fixture_sentinel.sentinel VALUES ($1,$2)', [
      run,
      sentinel,
    ]);
    assert.equal(await redis.set(key, sentinel, 'NX'), 'OK');
    const configs = prepareToolConfigs(
      lease.dir,
      root,
      require.resolve('prisma/config'),
    );
    const env = isolatedEnvironment(process.env, {
      APP_ENV: 'development',
      MIGRATION_DATABASE_URL: migrationUrl,
      CHECKPOINT_DISABLE: '1',
      ...(schemaEngine ? { PRISMA_SCHEMA_ENGINE_BINARY: schemaEngine } : {}),
    });
    const prisma = require.resolve('prisma/build/index.js');
    // Shared M1 target-authorized fixture helper: no ambient ordinary CLI
    // bypass. The hosted lease and native PGDATA identity remain distinct.
    const { prepareLeasedFixtureRole, prepareNativeFixtureRole } =
      await import('./fixture-role.mjs');
    if (profile === 'built-image')
      await prepareLeasedFixtureRole(lease, migrationUrl, runtimePassword);
    else
      await prepareNativeFixtureRole(
        lease.pgData,
        migrationUrl,
        runtimePassword,
      );
    console.log('M1_WEB_REAL_SETUP OWNED_ROLE_VERIFIED');
    await command(
      [prisma, 'generate', '--config', configs.prisma],
      env,
      'Prisma generate',
    );
    if (profile === 'built-image') {
      const live = await workerLease(root, run);
      assert.deepEqual(live, lease);
    } else await verifyNativeTarget(pg);
    // Reconnect with the exact generated owner capability, positively witness
    // the same cluster/database plus unchanged pre-migration sentinel before
    // the independent Prisma CLI is allowed to perform any schema writes.
    const preMigration = await waitPg(migrationUrl);
    try {
      const target = (
        await preMigration.query(
          'SELECT current_database() AS db,current_user AS actor,system_identifier::text AS system FROM pg_control_system()',
        )
      ).rows[0];
      assert.deepEqual(target, { db: 'postgres', actor: 'postgres', system });
      assert.equal(
        (
          await preMigration.query(
            'SELECT payload FROM fixture_sentinel.sentinel WHERE key=$1',
            [run],
          )
        ).rows[0].payload,
        sentinel,
      );
      if (profile === 'native-standalone')
        await verifyNativeTarget(preMigration);
    } finally {
      await preMigration.end();
    }
    await command(
      [prisma, 'migrate', 'deploy', '--config', configs.prisma],
      env,
      'migrations',
    );
    const readRole = async () =>
      (
        await pg.query(
          "SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname='stdu_runtime'",
        )
      ).rows[0];
    const role = await readRole();
    assert.ok(role && Object.values(role).every((x) => x === false));
    assert.equal(
      (
        await pg.query(
          "SELECT 1 FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname='stdu_runtime') OR member=(SELECT oid FROM pg_roles WHERE rolname='stdu_runtime')",
        )
      ).rowCount,
      0,
    );
    // Exercise the same decorator metadata and compiled Nest application as
    // ordinary production startup, never a transpiler-only test substitute.
    await command(
      [require.resolve('typescript/bin/tsc'), '-p', join(api, 'tsconfig.json')],
      isolatedEnvironment(process.env, { APP_ENV: 'development' }),
      'compiled Nest build',
    );
    const expectedMigrations = readdirSync(join(api, 'prisma/migrations'), {
      withFileTypes: true,
    })
      .filter((x) => x.isDirectory())
      .map((x) => x.name)
      .sort();
    const actualMigrations = (
      await pg.query(
        'SELECT migration_name,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name',
      )
    ).rows;
    assert.deepEqual(
      actualMigrations.map((x) => x.migration_name),
      expectedMigrations,
    );
    assert.ok(
      actualMigrations.every((x) => x.finished_at && !x.rolled_back_at),
    );
    const { runRealStaffBrowser } = await import('./m1-web-real-browser.mjs');
    const cases = await runRealStaffBrowser({
      migrationUrl,
      runtimeUrl,
      redisUrl,
      redis,
      storage: lease.storage,
      dir: lease.dir,
      run,
      webPort,
      browserExecutable,
    });
    const finalRole = await readRole();
    assert.deepEqual(finalRole, role);
    assert.equal(
      (
        await pg.query(
          "SELECT 1 FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname='stdu_runtime') OR member=(SELECT oid FROM pg_roles WHERE rolname='stdu_runtime')",
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await pg.query(
          'SELECT system_identifier::text AS system FROM pg_control_system()',
        )
      ).rows[0].system,
      system,
    );
    const dbSentinel = (
      await pg.query('SELECT key,payload FROM fixture_sentinel.sentinel')
    ).rows;
    const postgresUnchanged =
      dbSentinel.length === 1 &&
      dbSentinel[0].key === run &&
      dbSentinel[0].payload === sentinel;
    const redisUnchanged =
      (await redis.get(key)) === sentinel && (await redis.pttl(key)) === -1;
    cases['immutable-synthetic-sentinels'] = {
      postgresUnchanged,
      redisUnchanged,
      restrictedRuntimeRole: Object.values(finalRole).every((x) => x === false),
      allMigrationsApplied:
        actualMigrations.length === expectedMigrations.length,
    };
    const receipt = verifyM1RealWorkload(
      { sha, tree, run, profile, webPort, authority: 'NONE', cases },
      { sha, tree, run, profile, webPort },
    );
    console.log('M1_WEB_REAL_CASE immutable-synthetic-sentinels PASS');
    return receipt;
  } finally {
    redis?.disconnect();
    await pg.end();
  }
}

// The separately owned native diagnostic can never choose the built-image label.
export async function runM1NativeWorkload(args) {
  assert.ok(args.lease?.pgData);
  return runM1RealWorkload({ ...args, profile: 'native-standalone' });
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [mode, run, webPort, sha, tree, ...extra] = process.argv.slice(2);
  assert.equal(mode, '--owned-workload');
  assert.equal(extra.length, 0);
  const pgPassword = process.env.R1_002B_SYNTHETIC_PG_PASSWORD;
  delete process.env.R1_002B_SYNTHETIC_PG_PASSWORD;
  const lease = await workerLease(root, run);
  try {
    const receipt = await runM1RealWorkload({
      lease,
      run,
      pgPassword,
      webPort: Number(webPort),
      sha,
      tree,
      profile: 'built-image',
    });
    const fd = openSync(
      join(lease.dir, 'm1-web-real-workload.json'),
      'wx',
      0o600,
    );
    try {
      writeFileSync(fd, JSON.stringify(receipt, null, 2) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    console.log('M1_WEB_REAL_WORKLOAD_PREPARED ' + run);
  } catch (error) {
    // Do not dump Playwright call logs, assertion operands, SQL or password/token values.
    console.error(
      'M1 real HTTPS workload failed: ' +
        (error instanceof Error ? error.name : 'unknown'),
    );
    process.exitCode = 1;
  }
}
