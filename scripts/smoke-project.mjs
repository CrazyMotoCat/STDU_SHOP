import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  assertDockerTarget,
  dockerCommand,
  dockerQuery,
  durableReceipt,
  emptyResources,
  existingReceiptDirectory,
  inspectTargetPostgres,
  pinnedCompose,
  privateReceiptDirectory,
  readPrivateReceipt,
  rejectComposeOverrides,
  requireForeignPreserved,
  requireSamePostgres,
  requireSameResources,
  resolveDockerTarget,
  snapshotDockerTarget,
} from './docker-target.mjs';

const task = 'R1-001';
const ids = (output) => output.split(/\r?\n/).filter(Boolean);
const empty = { containers: [], networks: [], volumes: [] };
// An on-disk diagnostic receipt is never an executable capability. Only the
// live in-process owner of a newly confirmed smoke run grants DB access.
const activeSmoke = new Map();
function require(condition, message) {
  if (!condition) throw new Error(message);
}
function smokeName(project) {
  rejectComposeOverrides();
  require(process.env.STDU_ISOLATED_TEST === '1' &&
    process.env.STDU_COMPOSE_PROJECT === project &&
    /^stdu-shop-r1-002b-(?:host|compose)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      project,
    ), 'An exact isolated smoke project is required.');
}
function smokeServices(services) {
  require(JSON.stringify(services) === JSON.stringify(['postgres', 'redis']) ||
    JSON.stringify(services) ===
      JSON.stringify([
        'postgres',
        'redis',
        'api',
        'web',
        'ingestion',
      ]), 'Unexpected disposable smoke service scope.');
}
function snapshot(target, services) {
  return snapshotDockerTarget(target, { smoke: true, services });
}

// The DB entrypoints use this exact independently checked receipt, not a
// caller-supplied smoke flag or project name as authority.
export async function verifySmokeTarget() {
  const project = process.env.STDU_COMPOSE_PROJECT;
  smokeName(project);
  const active = activeSmoke.get(project);
  require(active &&
    !active.signal
      .aborted, 'No active owned smoke scope; retained receipts cannot authorize database mutations.');
  const target = await resolveDockerTarget(project);
  const dir = existingReceiptDirectory('smoke', project);
  const ledger = readPrivateReceipt(resolve(dir, 'ledger.json'));
  require(JSON.stringify(ledger) === JSON.stringify(active.ledger) &&
    ledger.version === 2 &&
    ledger.task === task &&
    ledger.project === project &&
    ledger.creation?.status === 'CONFIRMED' &&
    ledger.cleanup === 'NOT_VERIFIED' &&
    JSON.stringify(ledger.target) ===
      JSON.stringify(
        target,
      ), 'Disposable smoke target receipt is unavailable or unconfirmed.');
  smokeServices(ledger.creation.services);
  const current = await snapshot(target, ledger.creation.services);
  requireSameResources(ledger.resources, current.resources);
  requireSamePostgres(
    ledger.postgresIdentity,
    await inspectTargetPostgres(current),
  );
  const final = await snapshot(target, ledger.creation.services);
  requireSameResources(current.resources, final.resources);
  require(JSON.stringify(current.states) === JSON.stringify(final.states) &&
    JSON.stringify(current.imageTags) === JSON.stringify(final.imageTags) &&
    JSON.stringify(ledger) ===
      JSON.stringify(
        readPrivateReceipt(resolve(dir, 'ledger.json')),
      ), 'Disposable target state or receipt changed during verification.');
  require(activeSmoke.get(project) === active &&
    !active.signal
      .aborted, 'The owned smoke scope terminated during verification.');
  return { ...final, postgresIdentity: ledger.postgresIdentity };
}

export async function withSmokeProject(project, services, operation) {
  smokeName(project);
  smokeServices(services);
  const target = await resolveDockerTarget(project);
  const baseline = await snapshot(target, services);
  require(emptyResources(
    baseline.resources,
  ), 'Smoke project must begin with no existing resources.');
  const allImages = async () =>
    ids(
      await dockerQuery(target, [
        'image',
        'ls',
        '-a',
        '--no-trunc',
        '--format',
        '{{.ID}}\t{{.Repository}}:{{.Tag}}',
      ]),
    );
  const imageBaseline = await allImages();
  const expectedTags = new Set(
    ['api', 'web', 'ingestion'].map((s) => `${project}-${s}:latest`),
  );
  require(!imageBaseline.some((line) =>
    expectedTags.has(line.split('\t')[1]),
  ), 'A smoke image tag existed before this run.');
  const baselineImageIds = new Set(
    imageBaseline.map((line) => line.split('\t')[0]),
  );
  const parent = privateReceiptDirectory('smoke');
  const dir = resolve(parent, project);
  mkdirSync(dir, { recursive: false, mode: 0o700 });
  const path = resolve(dir, 'ledger.json');
  const ledger = {
    version: 2,
    task,
    project,
    target,
    creation: { services, status: 'INTENT', at: new Date().toISOString() },
    cleanup: 'NOT_VERIFIED',
    foreignBefore: Object.fromEntries(
      Object.entries(baseline.inventory).map(([kind, rows]) => [
        kind,
        {
          count: rows.length,
          sha256: createHash('sha256')
            .update(JSON.stringify(rows))
            .digest('hex'),
        },
      ]),
    ),
  };
  const save = () => durableReceipt(path, ledger);
  save();
  console.log(`Disposable smoke project: ${project}. Ledger: ${path}`);
  const controller = new AbortController();
  const cancel = (name, exitCode) =>
    controller.abort(
      Object.assign(new Error(`Smoke interrupted (${name}).`), { exitCode }),
    );
  const interrupt = () => cancel('SIGINT', 130),
    terminate = () => cancel('SIGTERM', 143);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  const imageInventory = async () =>
    ids(
      await dockerQuery(target, [
        'image',
        'ls',
        '--no-trunc',
        '--format',
        '{{.ID}} {{.Repository}}:{{.Tag}}',
        '--filter',
        `label=com.stdu.run=${project}`,
      ]),
    );
  const checkImages = async () => {
    const current = new Set(
      (await allImages()).map((line) => line.split('\t')[0]),
    );
    require([...baselineImageIds].every((id) =>
      current.has(id),
    ), 'Pre-existing Docker image identity is no longer present.');
  };
  let remaining,
    confirmed = false;
  const verify = async (expected = remaining) => {
    const current = await snapshot(target, services);
    requireSameResources(expected, current.resources);
    requireForeignPreserved(baseline.inventory, current.inventory, empty);
    return current;
  };
  const serviceId = (current, service) => {
    const container = current.resources.containers.find(
      (item) => item.service === service,
    );
    require(container, 'Unknown smoke service target.');
    return container.id;
  };
  // The smoke callback is restricted to this task's exact container IDs. No
  // project-name based pause/unpause/exec or arbitrary Compose subcommands.
  const compose = async (args, options = {}) => {
    const current = await verify();
    let command;
    if (
      ['pause', 'unpause'].includes(args[0]) &&
      args.length === 2 &&
      ['postgres', 'redis'].includes(args[1])
    )
      command = [args[0], serviceId(current, args[1])];
    else if (
      args[0] === 'exec' &&
      args[1] === '-T' &&
      args[2] === 'ingestion' &&
      args.length > 3
    )
      command = ['exec', serviceId(current, 'ingestion'), ...args.slice(3)];
    else throw new Error('Unsupported disposable smoke operation.');
    return dockerCommand(target, command, options);
  };
  const startHealthy = async (serviceNames, timeoutMs) => {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(timeoutMs),
    ]);
    const current = await verify();
    const exact = serviceNames.map((s) => serviceId(current, s));
    await dockerCommand(target, ['start', ...exact], { signal });
    const format =
      '{{index .Config.Labels "com.docker.compose.service"}} {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}';
    while (!signal.aborted) {
      await assertDockerTarget(target);
      const output = await dockerQuery(target, [
        'inspect',
        '--format',
        format,
        ...exact,
      ]);
      const states = new Map(ids(output).map((line) => line.split(' ')));
      if (serviceNames.every((name) => states.get(name) === 'healthy')) {
        const verified = await verify();
        if (serviceNames.includes('postgres')) {
          const actual = await inspectTargetPostgres(verified);
          require(actual, 'Disposable PostgreSQL origin unavailable.');
          if (ledger.postgresIdentity)
            requireSamePostgres(ledger.postgresIdentity, actual);
          else ledger.postgresIdentity = actual;
          await verify();
          save();
        }
        return;
      }
      if (
        serviceNames.some((name) =>
          ['exited', 'dead', 'unhealthy'].includes(states.get(name)),
        )
      )
        throw new Error('Smoke services failed to become healthy.');
      await delay(500, undefined, { signal });
    }
    signal.throwIfAborted();
  };
  let operationError, cleanupError;
  const cleanup = async () => {
    require(operationError?.code !==
      'M1_DB_CLEANUP_UNCONFIRMED', 'Disposable database transport cleanup is unconfirmed; preserve resources for reconciliation.');
    require(confirmed &&
      ledger.creation.status === 'CONFIRMED' &&
      remaining, 'Compose creation did not complete; the uncertain inventory was preserved.');
    // Re-attest live exact resources and all mounts/network attachments before
    // every state change, not just once before a project-wide deletion.
    for (const entry of [...remaining.containers]) {
      let current = await verify();
      if (current.states[entry.service]?.paused) {
        await dockerQuery(target, ['unpause', entry.id]);
        current = await verify();
      }
      if (current.states[entry.service]?.running) {
        await dockerQuery(target, ['stop', '--timeout', '10', entry.id], 25000);
        current = await verify();
      }
      require(!current.states[entry.service]?.running &&
        !current.states[entry.service]
          ?.paused, 'Smoke container is not stopped.');
      await dockerQuery(target, ['rm', entry.id]);
      remaining = {
        ...remaining,
        containers: remaining.containers.filter((c) => c.id !== entry.id),
      };
      const after = await verify();
      require(!after.inventory.container.some(
        (c) => c.id === entry.id,
      ), 'Exact smoke container absence not confirmed.');
      ledger.remaining = remaining;
      save();
    }
    for (const entry of [...remaining.networks]) {
      await verify();
      await dockerQuery(target, ['network', 'rm', entry.id]);
      remaining = {
        ...remaining,
        networks: remaining.networks.filter((n) => n.id !== entry.id),
      };
      const after = await verify();
      require(!after.inventory.network.some(
        (n) => n.id === entry.id,
      ), 'Exact smoke network absence not confirmed.');
      ledger.remaining = remaining;
      save();
    }
    const after = await verify();
    require(emptyResources(
      after.resources,
    ), 'Smoke resources are still present.');
    await checkImages();
    ledger.cleanup = 'CONFIRMED';
  };
  try {
    // Intent is durable before create. Never discover and adopt resources from
    // a failed/timed-out creation request, even with correct-looking labels.
    const immediate = await snapshot(target, services);
    require(emptyResources(
      immediate.resources,
    ), 'Smoke target changed before creation.');
    requireForeignPreserved(baseline.inventory, immediate.inventory, empty);
    require(!(await allImages()).some((line) =>
      expectedTags.has(line.split('\t')[1]),
    ), 'Smoke image tag appeared before creation.');
    controller.signal.throwIfAborted();
    await pinnedCompose(target, ['create', '--build', ...services], {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]),
    });
    const created = await snapshot(target, services);
    requireForeignPreserved(baseline.inventory, created.inventory, empty);
    require(created.resources.containers.length === services.length &&
      created.resources.networks.length === 1 &&
      created.resources.volumes.length ===
        0, 'Unexpected resource inventory after smoke creation.');
    for (const entry of [
      ...created.resources.containers,
      ...created.resources.networks,
    ])
      require(Date.parse(entry.creation) >=
        Date.parse(ledger.creation.at) -
          2000, 'Disposable resource predates successful creation request.');
    ledger.resources = created.resources;
    remaining = structuredClone(created.resources);
    ledger.remaining = remaining;
    ledger.retainedImages = await imageInventory();
    ledger.creation.status = 'CONFIRMED';
    try {
      save();
      confirmed = true;
    } catch (error) {
      ledger.creation.status = 'UNCONFIRMED';
      throw error;
    }
    controller.signal.throwIfAborted();
    activeSmoke.set(project, { ledger, signal: controller.signal });
    await operation(controller.signal, dir, compose, startHealthy);
    controller.signal.throwIfAborted();
  } catch (error) {
    operationError = error;
  } finally {
    activeSmoke.delete(project);
    try {
      await cleanup();
    } catch (error) {
      ledger.cleanup = 'BLOCKED';
      cleanupError = new Error(
        `Smoke cleanup blocked. Ledger: ${path}. ${error.message}${operationError ? ` Test error: ${operationError.message}` : ''}`,
        { cause: error },
      );
    } finally {
      try {
        await assertDockerTarget(target);
        const observed = await snapshot(target, services);
        ledger.residual = observed.resources;
        ledger.retainedImages ??= await imageInventory();
        if (ledger.cleanup === 'CONFIRMED') {
          require(emptyResources(
            observed.resources,
          ), 'Smoke resource appeared after cleanup.');
          requireForeignPreserved(
            baseline.inventory,
            observed.inventory,
            empty,
          );
          await checkImages();
        }
      } catch (error) {
        ledger.residual = 'UNKNOWN';
        if (ledger.cleanup === 'CONFIRMED') {
          ledger.cleanup = 'BLOCKED';
          cleanupError = new Error(
            'Final smoke cleanup evidence is uncertain; preserve the receipt.',
            { cause: error },
          );
        }
      }
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      save();
    }
  }
  if (cleanupError) throw cleanupError;
  if (operationError) throw operationError;
}
