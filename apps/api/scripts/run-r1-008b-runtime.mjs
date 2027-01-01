import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve, dirname } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import { m23CleanEnv, m23CleanDirectEnv } from './m23-acceptance-stand.mjs';
import { m23Markers, markTtlSeconds } from './m23-runtime-ownership.mjs';
import { runCreateMigrationProof } from './r1-009b-migration-proof.mjs';
import { withProcesses } from '../../../scripts/process-lifecycle.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const apiRoot = fileURLToPath(new URL('../', import.meta.url));
const composeFile = resolve(
  repoRoot,
  'infra/compose/compose.r1-008b-test.yaml',
);
const require = createRequire(resolve(repoRoot, 'package.json'));
const prismaCli = require.resolve('prisma/build/index.js', {
  paths: [apiRoot],
});
const vitestCli = resolve(
  dirname(require.resolve('vitest/package.json', { paths: [repoRoot] })),
  'vitest.mjs',
);
const project = `stdu-r1-008b-test-${process.pid}-${randomUUID().slice(0, 8)}`;
const pgPassword = randomBytes(32).toString('base64url');
const runtimePassword = randomBytes(32).toString('base64url');
const redisPassword = randomBytes(32).toString('base64url');
const create = process.argv.includes('--create');
const crossOnly = process.argv.includes('--cross-only');
const review =
  crossOnly ||
  process.argv.includes('--review') ||
  process.env.R1_009A_TEST_ENABLED === 'true';
const portEnv = {};
let composeAttempted = false;
let exitCode = 0;

function spawnOwned(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const closed = new Promise((resolveClose, rejectClose) => {
    let settled = false;
    child.once('error', (error) => {
      if (!settled) {
        settled = true;
        rejectClose(error);
      }
    });
    child.once('close', (code, signal) => {
      if (!settled) {
        settled = true;
        resolveClose({ code, signal });
      }
    });
  });
  return {
    child,
    closed,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
  };
}

async function run(command, args, options = {}) {
  const info = spawnOwned(command, args, options);
  const timeoutMs = options.timeoutMs ?? 180_000;
  let timer;
  const outcome = await Promise.race([
    info.closed.then((result) => ({ kind: 'closed', result })),
    new Promise((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
  if (outcome.kind === 'timeout') {
    if (info.child.pid) {
      if (process.platform === 'win32') {
        await new Promise((resolveClose) => {
          const killer = spawn(
            'taskkill',
            ['/PID', String(info.child.pid), '/T', '/F'],
            {
              stdio: 'ignore',
              windowsHide: true,
            },
          );
          killer.once('close', resolveClose);
          killer.once('error', resolveClose);
        });
      } else {
        try {
          process.kill(-info.child.pid, 'SIGKILL');
        } catch (error) {
          if (error?.code !== 'ESRCH') throw error;
        }
      }
    }
    throw new Error(
      `${command} exceeded ${timeoutMs}ms and its owned process tree was terminated.`,
    );
  }
  if (outcome.result.code === 0)
    return options.includeStderr
      ? `${info.stdout}\n${info.stderr}`.trim()
      : info.stdout.trim();
  const output = `${info.stdout}\n${info.stderr}`;
  throw new Error(
    `${command} exited ${outcome.result.code ?? outcome.result.signal}:\n${output.slice(-5000)}`,
  );
}

async function reservePort(port = 0) {
  const server = createServer();
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', accept);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Could not reserve an isolated loopback test port.');
  await new Promise((accept, reject) =>
    server.close((error) => (error ? reject(error) : accept())),
  );
  return address.port;
}

async function compose(args, env) {
  return run('docker', ['compose', '-p', project, '-f', composeFile, ...args], {
    env,
  });
}

async function waitForPostgres(url) {
  const deadline = Date.now() + 90_000;
  let lastError;
  while (Date.now() < deadline) {
    const client = new Client({
      connectionString: url,
      connectionTimeoutMillis: 1_000,
    });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await delay(300);
    }
  }
  throw new Error(
    `Disposable PostgreSQL did not become ready: ${lastError?.message ?? 'timeout'}`,
  );
}

async function cleanupCompose(env) {
  if (!composeAttempted) return;
  const ids = await compose(['ps', '-aq'], env)
    .then((output) => output.split(/\r?\n/).filter(Boolean))
    .catch(() => []);
  if (ids.length) {
    const inspected = JSON.parse(await run('docker', ['inspect', ...ids]));
    if (
      inspected.some(
        (container) =>
          container.Config?.Labels?.['com.docker.compose.project'] !== project,
      )
    )
      throw new Error(
        `Refusing cleanup: Compose project ${project} returned a container with a mismatched ownership label.`,
      );
  }
  // Only the generated Compose project owns the PostgreSQL test volume.
  await compose(
    ['down', '--volumes', '--remove-orphans', '--timeout', '15'],
    env,
  );
}

async function main() {
  if (crossOnly && create)
    throw new Error('Choose a single M23 or create profile.');
  const pgPort = await reservePort();
  const redisPort = await reservePort();
  const pythonPort = await reservePort();
  const webOrigin =
    review || create ? 'https://127.0.0.1:' + (await reservePort()) : null;
  const ingestionToken = randomBytes(32).toString('hex');
  Object.assign(portEnv, {
    R1_008B_TEST_PG_PORT: String(pgPort),
    R1_008B_TEST_REDIS_PORT: String(redisPort),
    R1_008B_TEST_PG_PASSWORD: pgPassword,
    R1_008B_TEST_REDIS_PASSWORD: redisPassword,
  });
  const composeEnv = { ...process.env, ...portEnv };
  composeAttempted = true;
  console.log(
    `Starting owned disposable project ${project} on loopback ports ${pgPort}/${redisPort}; PostgreSQL uses a project-owned disposable volume.`,
  );
  await compose(['up', '-d', '--wait', '--wait-timeout', '120'], composeEnv);

  const ownerUrl = `postgresql://postgres:${encodeURIComponent(pgPassword)}@127.0.0.1:${pgPort}/stdu_r1_008b_test`;
  const runtimeUrl = `postgresql://stdu_runtime:${encodeURIComponent(runtimePassword)}@127.0.0.1:${pgPort}/stdu_r1_008b_test`;
  const redisUrl = `redis://default:${encodeURIComponent(redisPassword)}@127.0.0.1:${redisPort}/0`;
  await waitForPostgres(ownerUrl);

  const sentinel = new Client({ connectionString: ownerUrl });
  await sentinel.connect();
  await sentinel.query('CREATE SCHEMA r1_008b_runtime_sentinel');
  await sentinel.query(
    'CREATE TABLE r1_008b_runtime_sentinel.marker (key text PRIMARY KEY, value text NOT NULL)',
  );
  await sentinel.query(
    "INSERT INTO r1_008b_runtime_sentinel.marker VALUES ('preserved', 'disposable test database only')",
  );
  await sentinel.end();

  const migrationEnv = {
    ...process.env,
    MIGRATION_DATABASE_URL: ownerUrl,
    STDU_RUNTIME_PASSWORD: runtimePassword,
  };
  await run(
    process.execPath,
    [resolve(apiRoot, 'scripts/prepare-runtime-role.mjs')],
    { env: migrationEnv },
  );
  await run(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: apiRoot,
    env: migrationEnv,
  });

  if (create) {
    await runCreateMigrationProof({
      ownerUrl,
      migrationsRoot: resolve(apiRoot, 'prisma/migrations'),
      prisma: (url, args) =>
        run(process.execPath, [prismaCli, ...args], {
          cwd: apiRoot,
          env: { ...migrationEnv, MIGRATION_DATABASE_URL: url },
        }),
      execPostgres: (args) =>
        compose(
          ['exec', '-T', '--user', 'postgres', 'postgres', ...args],
          composeEnv,
        ),
    });
  }

  const python = resolve(
    repoRoot,
    'services/ingestion/.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  const testEnv = {
    ...process.env,
    MIGRATION_DATABASE_URL: ownerUrl,
    STAFF_DATABASE_URL: runtimeUrl,
    REDIS_URL: redisUrl,
    APP_ENV: review || create ? 'production' : 'development',
    HOST: '127.0.0.1',
    PORT: '3001',
    COOKIE_PROFILE: review || create ? 'https' : 'loopback',
    STAFF_ORIGINS: webOrigin ?? 'http://127.0.0.1:3000',
    ...(webOrigin
      ? {
          R1_009A_WEB_ORIGIN: webOrigin,
          PUBLIC_WEB_ORIGIN: webOrigin,
          TRUSTED_PROXY_ADDRESS: '127.0.0.1',
          SUPPLIER_OFFER_FRESHNESS_DAYS: '',
        }
      : {}),
    SESSION_HMAC_KEY: randomBytes(32).toString('hex'),
    RATE_LIMIT_KEY: randomBytes(32).toString('hex'),
    SUPPLIER_INGESTION_TOKEN: ingestionToken,
    SUPPLIER_INGESTION_URL: `http://127.0.0.1:${pythonPort}`,
    SUPPLIER_INGESTION_WORKER_ENABLED: 'false',
    R1_008B_TEST_ENABLED: 'true',
    R1_009A_TEST_ENABLED: review ? 'true' : 'false',
    SUPPLIER_INGESTION_CREATE_ENABLED: create ? 'true' : 'false',
    SUPPLIER_INGESTION_CLEAR_ENABLED: create ? 'true' : 'false',
    SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED: create ? 'true' : 'false',
    SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED: create ? 'true' : 'false',
    R1_009B_CREATE_TEST_ENABLED: create ? 'true' : 'false',
    R1_008B_TEST_COMPOSE_PROJECT: project,
    R1_008B_TEST_COMPOSE_FILE: composeFile,
    ...portEnv,
  };
  await withProcesses(
    [
      {
        name: 'r1-008b-python',
        command: python,
        args: [
          '-m',
          'uvicorn',
          'ingestion.main:app',
          '--host',
          '127.0.0.1',
          '--port',
          String(pythonPort),
          '--log-level',
          'warning',
        ],
        cwd: resolve(repoRoot, 'services/ingestion'),
        // Both normal review and cross-only enter this launcher. Python needs
        // only its TEST credential, never database/Redis credentials. A missing
        // API_INTERNAL_URL makes /health/ready fail before any outgoing call.
        env: review
          ? m23CleanEnv({
              APP_ENV: testEnv.APP_ENV,
              SUPPLIER_INGESTION_TOKEN: ingestionToken,
            })
          : testEnv,
        capture: true,
      },
    ],
    async () => {
      const deadline = Date.now() + 30_000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          ready = (
            await fetch(`${testEnv.SUPPLIER_INGESTION_URL}/health/live`, {
              signal: AbortSignal.timeout(1000),
            })
          ).ok;
        } catch {
          /* Owned child is starting. */
        }
        if (ready) break;
        await delay(100);
      }
      if (!ready)
        throw new Error('Owned Python extraction service did not start.');
      const suites = crossOnly
        ? ['m23-cross-track.runtime.test.ts']
        : create
          ? ['r1-009b.create.runtime.test.ts']
          : review
            ? [
                'r1-009a.review.runtime.test.ts',
                'm23-cross-track.runtime.test.ts',
              ]
            : ['r1-008b.ingestion.runtime.test.ts'];
      // Sequential processes: the original review suite independently asserts
      // that none of its source decisions modified any catalog product/match.
      for (const suite of suites) {
        let suiteEnv = {
          ...testEnv,
          M23_TEST_ENABLED: 'false',
          M23_TEST_RUN_PROOF: '',
        };
        if (suite === 'm23-cross-track.runtime.test.ts') {
          // Only after this invocation created its fresh Compose project, DB
          // schema and services. Never adopt an ambient marker or an old lab.
          const nonce = randomBytes(32).toString('hex');
          const mark = m23Markers(nonce);
          const markerDb = new Client({ connectionString: ownerUrl });
          try {
            await markerDb.connect();
            const marker = await markerDb.query(
              "SELECT value FROM r1_008b_runtime_sentinel.marker WHERE key='preserved'",
            );
            if (marker.rows[0]?.value !== 'disposable test database only')
              throw new Error('Missing owned PostgreSQL sentinel.');
            // Fixed DB name, value generated solely from 32 random bytes.
            const escaped = await markerDb.query(
              "SELECT format('COMMENT ON DATABASE %I IS %L',current_database(),$1::text) AS statement",
              [mark.database],
            );
            await markerDb.query(escaped.rows[0].statement);
          } finally {
            await markerDb.end();
          }
          const markerRedis = new Redis(redisUrl, {
            lazyConnect: true,
            connectTimeout: 3000,
            commandTimeout: 3000,
            retryStrategy: () => null,
            maxRetriesPerRequest: 0,
          });
          markerRedis.on('error', () => {});
          try {
            await markerRedis.connect();
            if (
              (await markerRedis.set(
                mark.redisKey,
                mark.redisValue,
                'EX',
                markTtlSeconds,
                'NX',
              )) !== 'OK'
            )
              throw new Error('Could not establish fresh owned Redis marker.');
          } finally {
            markerRedis.disconnect();
          }
          // Pass the new profile only its generated credentials/URLs. Never
          // import a user's connector keys, DATABASE_URL fallback or unrelated
          // opt-in workers from the host environment.
          const generatedFields = [
            'MIGRATION_DATABASE_URL',
            'STAFF_DATABASE_URL',
            'REDIS_URL',
            'APP_ENV',
            'HOST',
            'PORT',
            'COOKIE_PROFILE',
            'STAFF_ORIGINS',
            'PUBLIC_WEB_ORIGIN',
            'R1_009A_WEB_ORIGIN',
            'TRUSTED_PROXY_ADDRESS',
            'SUPPLIER_OFFER_FRESHNESS_DAYS',
            'SESSION_HMAC_KEY',
            'RATE_LIMIT_KEY',
            'SUPPLIER_INGESTION_TOKEN',
            'SUPPLIER_INGESTION_URL',
            'SUPPLIER_INGESTION_WORKER_ENABLED',
            'R1_008B_TEST_ENABLED',
            'R1_009A_TEST_ENABLED',
            'R1_008B_TEST_PG_PORT',
            'R1_008B_TEST_REDIS_PORT',
            'SUPPLIER_INGESTION_CREATE_ENABLED',
            'SUPPLIER_INGESTION_CLEAR_ENABLED',
            'SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED',
            'SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED',
          ];
          suiteEnv = {
            ...m23CleanDirectEnv(),
            ...Object.fromEntries(generatedFields.map((k) => [k, testEnv[k]])),
            ...(process.env.PLAYWRIGHT_BROWSERS_PATH
              ? {
                  PLAYWRIGHT_BROWSERS_PATH:
                    process.env.PLAYWRIGHT_BROWSERS_PATH,
                }
              : {}),
            M23_TEST_ENABLED: 'true',
            M23_TEST_RUN_PROOF: nonce,
          };
        }
        const output = await run(
          process.execPath,
          [vitestCli, 'run', '--silent=false', 'apps/api/test/' + suite],
          {
            cwd: repoRoot,
            includeStderr: true,
            env: suiteEnv,
            timeoutMs: 300_000,
          },
        );
        if (suite === 'm23-cross-track.runtime.test.ts') {
          const prefix = 'M23_CROSS_RUNTIME_PASS ';
          const receipts = output
            .split(/\r?\n/)
            .filter((line) => line.startsWith(prefix));
          const checkoutSha = await run('git', [
            'rev-parse',
            '--verify',
            'HEAD',
          ]);
          if (
            receipts.length !== 1 ||
            JSON.parse(receipts[0].slice(prefix.length)).checkoutSha !==
              checkoutSha
          )
            throw new Error(
              'Missing unique M23 runtime receipt for this checkout; a skipped suite is not evidence.',
            );
        }
        console.log(output);
      }
    },
  );

  const verify = new Client({ connectionString: ownerUrl });
  await verify.connect();
  const persisted = await verify.query(
    "SELECT value FROM r1_008b_runtime_sentinel.marker WHERE key='preserved'",
  );
  await verify.end();
  if (persisted.rows[0]?.value !== 'disposable test database only')
    throw new Error(
      'R1-008B migration or runtime changed its isolated sentinel.',
    );
  console.log('PASS R1-008B disposable PostgreSQL sentinel preserved.');
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof Error ? error.stack : 'R1-008B runtime failed.',
  );
  exitCode = 1;
} finally {
  try {
    await cleanupCompose({ ...process.env, ...portEnv });
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Owned Compose cleanup failed.',
    );
    exitCode = 1;
  }
  process.exitCode = exitCode;
}
