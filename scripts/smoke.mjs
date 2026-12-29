import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  loadLocalEnv,
  requireFreePort,
  reportFailure,
  run,
  root,
} from './lib.mjs';

import { smokePorts, withHostApps } from './host-apps.mjs';

import { withSmokeProject } from './smoke-project.mjs';

const mode = process.argv[2];

async function request(compose, service, endpoint, signal) {
  if (service === 'ingestion' && mode === 'compose') {
    const code = [
      'import json,urllib.request,urllib.error',
      `url='http://127.0.0.1:8000${endpoint}'`,
      'try:',
      ' r=urllib.request.urlopen(url,timeout=8)',
      'except urllib.error.HTTPError as e:',
      ' r=e',
      "print(json.dumps({'code':r.code,'body':json.loads(r.read())}))",
    ].join('\n');
    return JSON.parse(
      await compose(['exec', '-T', 'ingestion', 'python', '-c', code], {
        capture: true,
        signal: AbortSignal.timeout(12000),
      }),
    );
  }
  const ports = smokePorts(mode);
  const response = await fetch(
    `http://127.0.0.1:${ports[service]}${endpoint}`,
    {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
        : AbortSignal.timeout(10000),
      cache: 'no-store',
    },
  );
  return { code: response.status, body: await response.json() };
}

async function waitReady(compose, signal) {
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    try {
      const responses = await Promise.all(
        ['api', 'web', 'ingestion'].map((service) =>
          request(compose, service, '/health/ready', signal),
        ),
      );
      if (
        responses.every(
          (response) =>
            response.code === 200 && response.body.status === 'ready',
        )
      )
        return;
    } catch {
      signal?.throwIfAborted();
      /* Services may still be starting. */
    }
    await delay(750, undefined, { signal });
  }
  throw new Error('Services did not become ready within 120 seconds.');
}

async function checkReady(compose, signal) {
  await waitReady(compose, signal);
  const api = await request(compose, 'api', '/health/ready', signal);
  assert.deepEqual(api.body.checks, { postgres: 'up', redis: 'up' });
  const webPort = smokePorts(mode).web;
  const page = await fetch(`http://127.0.0.1:${webPort}`, {
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000),
  });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /STDU SHOP/);
  for (const service of ['api', 'web', 'ingestion']) {
    const response = await request(compose, service, '/health/live', signal);
    assert.equal(response.code, 200);
    assert.deepEqual(response.body, { status: 'ok' });
  }
  console.log(
    `PASS ${mode}: web page + all liveness/readiness; real PostgreSQL SELECT 1 and Redis PING`,
  );
}

async function outage(compose, dependency, signal) {
  console.log(`Checking ${dependency} outage in the local ${mode} project...`);
  // Pause only this task's dependency. Stopping the isolated Compose PostgreSQL
  // container discards its test-only tmpfs data and prevents a meaningful
  // recovery check after it starts again.
  try {
    await compose(['pause', dependency], {
      signal: AbortSignal.timeout(10000),
    });
    const api = await request(compose, 'api', '/health/ready', signal);
    assert.equal(api.code, 503);
    assert.equal(api.body.status, 'not_ready');
    assert.equal(api.body.checks[dependency], 'down');
    const other = dependency === 'redis' ? 'postgres' : 'redis';
    assert.equal(api.body.checks[other], 'up');
    for (const service of ['api', 'web', 'ingestion']) {
      const ready = await request(compose, service, '/health/ready', signal);
      assert.equal(ready.code, 503, `${service} must refuse readiness`);
      const live = await request(compose, service, '/health/live', signal);
      assert.equal(live.code, 200, `${service} must remain live`);
      const encoded = JSON.stringify(ready.body);
      for (const key of [
        'POSTGRES_PASSWORD',
        'REDIS_PASSWORD',
        'DATABASE_URL',
        'REDIS_URL',
      ]) {
        assert.ok(
          !encoded.includes(process.env[key]),
          'Readiness leaked a secret',
        );
      }
    }
    console.log(
      `PASS ${dependency}: API/web/ingestion readiness 503, liveness 200, no secret leakage`,
    );
  } finally {
    // Restore this task's dependency; never remove containers, volumes or data.
    await compose(['unpause', dependency], {
      signal: AbortSignal.timeout(10000),
    });
    if (!signal?.aborted) await waitReady(compose, signal);
  }
}

async function main() {
  loadLocalEnv();
  configureIsolatedSmoke();
  const ports = [
    Number(process.env.POSTGRES_HOST_PORT),
    Number(process.env.REDIS_HOST_PORT),
    ...(mode === 'host'
      ? smokeHostPorts()
      : [Number(smokePorts(mode).web), Number(smokePorts(mode).api)]),
  ];
  if (
    ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535) ||
    new Set(ports).size !== ports.length
  )
    throw new Error('Smoke requires distinct ports between 1 and 65535.');
  for (const port of ports) await requireFreePort(port);

  const services =
    mode === 'host'
      ? ['postgres', 'redis']
      : ['postgres', 'redis', 'api', 'web', 'ingestion'];
  await withSmokeProject(
    process.env.STDU_COMPOSE_PROJECT,
    services,
    async (signal, dir, compose) => {
      process.env.FILE_STORAGE_ROOT = resolve(dir, 'files');
      await compose(
        ['start', '--wait', '--wait-timeout', '90', 'postgres', 'redis'],
        { signal: AbortSignal.timeout(105000) },
      );
      signal.throwIfAborted();
      await run('pnpm', ['db:runtime-role:init'], {
        signal: AbortSignal.timeout(60000),
      });
      signal.throwIfAborted();
      await run('pnpm', ['db:migrate:deploy'], {
        signal: AbortSignal.timeout(60000),
      });
      signal.throwIfAborted();
      if (mode === 'compose') {
        await compose(['start', '--wait', '--wait-timeout', '180'], {
          signal: AbortSignal.timeout(195000),
        });
        await checks(compose, signal);
      } else {
        if (
          !existsSync(resolve(root, 'apps/web/.next/BUILD_ID')) ||
          !existsSync(resolve(root, 'apps/api/dist/main.js'))
        )
          throw new Error(
            'Host smoke requires built apps. Run pnpm build first.',
          );
        await withHostApps((hostSignal) => checks(compose, hostSignal), {
          smoke: true,
          signal,
        });
        for (const port of smokeHostPorts()) await requireFreePort(port);
      }
    },
  );
  console.log(
    `PASS ${mode} infrastructure smoke completed; ${mode === 'host' ? 'shutdown verified; ' : ''}disposable containers and network removed.`,
  );
}

function smokeHostPorts() {
  return Object.values(smokePorts(mode)).map(Number);
}

function configureIsolatedSmoke() {
  if (mode !== 'compose' && mode !== 'host')
    throw new Error('Smoke mode must be compose or host.');
  const runtimePassword = randomBytes(32).toString('hex');
  const pgPort =
    process.env.STDU_SMOKE_POSTGRES_PORT ?? process.env.POSTGRES_HOST_PORT;
  const redisPort =
    process.env.STDU_SMOKE_REDIS_PORT ?? process.env.REDIS_HOST_PORT;
  const adminPassword = randomBytes(32).toString('hex');
  const redisPassword = randomBytes(32).toString('hex');
  Object.assign(process.env, {
    STDU_ISOLATED_TEST: '1',
    STDU_COMPOSE_PROJECT: `stdu-shop-r1-002b-${mode}-${randomUUID()}`,
    POSTGRES_HOST_PORT: pgPort ?? '',
    REDIS_HOST_PORT: redisPort ?? '',
    POSTGRES_USER: 'stdu',
    POSTGRES_DB: 'stdu',
    POSTGRES_PASSWORD: adminPassword,
    REDIS_PASSWORD: redisPassword,
    REDIS_URL: `redis://:${redisPassword}@127.0.0.1:${redisPort}/0`,
    STDU_RUNTIME_PASSWORD: runtimePassword,
    MIGRATION_DATABASE_URL: `postgresql://stdu:${adminPassword}@127.0.0.1:${pgPort}/stdu`,
    STAFF_DATABASE_URL: `postgresql://stdu_runtime:${runtimePassword}@127.0.0.1:${pgPort}/stdu`,
    STAFF_COMPOSE_DATABASE_URL: `postgresql://stdu_runtime:${runtimePassword}@postgres:5432/stdu`,
    SUPPLIER_INGESTION_WORKER_ENABLED: 'false',
    INQUIRY_PUBLIC_ENABLED: 'false',
  });
  process.env.DATABASE_URL = process.env.STAFF_DATABASE_URL;
}

async function checks(compose, signal) {
  await checkReady(compose, signal);
  await outage(compose, 'postgres', signal);
  await outage(compose, 'redis', signal);
  await checkReady(compose, signal);
}

main().catch(reportFailure);
