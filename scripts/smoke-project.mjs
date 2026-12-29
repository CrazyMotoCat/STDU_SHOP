import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { composeArgs, requireLocalDocker, root, run } from './lib.mjs';

const docker = (args, ms = 10000) =>
  run('docker', args, { capture: true, signal: AbortSignal.timeout(ms) });
const ids = (output) => output.split(/\r?\n/).filter(Boolean);
const task = 'R1-001';

async function dockerTarget() {
  const { context, endpoint, flags } = await requireLocalDocker();
  const daemon = await docker([...flags, 'info', '--format', '{{.ID}}']);
  if (!daemon) throw new Error('Cannot identify the Docker daemon.');
  return { context, endpoint, daemon, flags };
}

async function projectResources(query, project, owned = false) {
  const filters = ['--filter', `label=com.docker.compose.project=${project}`];
  if (owned)
    filters.push(
      '--filter',
      `label=com.stdu.task=${task}`,
      '--filter',
      `label=com.stdu.run=${project}`,
    );
  const [containers, networks, volumes] = await Promise.all([
    query(['ps', '-aq', '--no-trunc', ...filters]),
    query(['network', 'ls', '-q', '--no-trunc', ...filters]),
    query(['volume', 'ls', '-q', ...filters]),
  ]);
  return {
    containers: ids(containers),
    networks: ids(networks),
    volumes: ids(volumes),
  };
}

function isEmpty(resources) {
  return Object.values(resources).every((values) => values.length === 0);
}

async function removeResources(query, resources) {
  if (resources.containers.length > 0) {
    const running = ids(await query(['ps', '-q', '--no-trunc']));
    const active = resources.containers.filter((id) => running.includes(id));
    if (active.length > 0) {
      const paused = ids(
        await query(['ps', '-q', '--no-trunc', '--filter', 'status=paused']),
      );
      const toUnpause = active.filter((id) => paused.includes(id));
      if (toUnpause.length > 0) await query(['unpause', ...toUnpause]);
      await query(['stop', '--timeout', '10', ...active], 25000);
    }
    await query(['rm', ...resources.containers]);
  }
  if (resources.networks.length > 0)
    await query(['network', 'rm', ...resources.networks]);
}

export async function withSmokeProject(project, services, operation) {
  const { flags, ...target } = await dockerTarget();
  const query = (args, ms) => docker([...flags, ...args], ms);
  const compose = (args, options) =>
    run('docker', [...flags, ...composeArgs(), ...args], options);
  const checkTarget = async () => {
    const current = await dockerTarget();
    if (Object.keys(target).some((key) => target[key] !== current[key]))
      throw new Error('Docker target changed during the smoke run.');
  };
  if (!isEmpty(await projectResources(query, project)))
    throw new Error('Smoke project must begin with no existing resources.');

  const parent = resolve(root, '.local', 'smoke');
  mkdirSync(parent, { recursive: true });
  const dir = resolve(parent, project);
  mkdirSync(dir, { recursive: false });
  const ledger = {
    task,
    project,
    ...target,
    creation: { services, status: 'INTENT' },
    cleanup: 'NOT_VERIFIED',
  };
  const path = resolve(dir, 'ledger.json');
  const save = () =>
    writeFileSync(path, JSON.stringify(ledger, null, 2) + '\n');
  save();
  console.log(`Disposable smoke project: ${project}. Ledger: ${path}`);

  const controller = new AbortController();
  const cancel = (name, exitCode) =>
    controller.abort(
      Object.assign(new Error(`Smoke interrupted (${name}).`), { exitCode }),
    );
  const interrupt = () => cancel('SIGINT', 130);
  const terminate = () => cancel('SIGTERM', 143);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);

  const imageInventory = async () =>
    ids(
      await query([
        'image',
        'ls',
        '--no-trunc',
        '--format',
        '{{.ID}} {{.Repository}}:{{.Tag}}',
        '--filter',
        `label=com.stdu.run=${project}`,
      ]),
    );
  const startHealthy = async (serviceNames, timeoutMs) => {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(timeoutMs),
    ]);
    await compose(['start', ...serviceNames], { signal });
    const format =
      '{{index .Config.Labels "com.docker.compose.service"}} {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}';
    while (!signal.aborted) {
      const inventory = await query([
        'inspect',
        '--format',
        format,
        ...ledger.resources.containers,
      ]);
      const states = new Map(ids(inventory).map((line) => line.split(' ')));
      if (serviceNames.every((name) => states.get(name) === 'healthy')) return;
      if (
        serviceNames.some((name) =>
          ['exited', 'dead', 'unhealthy'].includes(states.get(name)),
        )
      )
        throw new Error(
          `Smoke services failed to become healthy: ${serviceNames.map((name) => `${name}=${states.get(name) ?? 'missing'}`).join(', ')}.`,
        );
      await delay(500, undefined, { signal });
    }
    signal.throwIfAborted();
  };
  let operationError;
  let cleanupError;
  const cleanup = async () => {
    await checkTarget();
    const owned = await projectResources(query, project, true);
    if (ledger.creation.status !== 'CONFIRMED')
      throw new Error(
        'Compose creation did not complete; the uncertain inventory was preserved.',
      );
    if (owned.volumes.length > 0)
      throw new Error(
        'Unexpected volumes exist in the disposable smoke project.',
      );
    for (const kind of ['containers', 'networks']) {
      if (owned[kind].some((id) => !ledger.resources[kind].includes(id)))
        throw new Error('A resource appeared after the recorded creation.');
    }
    await removeResources(query, owned);
    await checkTarget();
    const [containers, networks] = await Promise.all([
      query(['ps', '-aq', '--no-trunc']),
      query(['network', 'ls', '-q', '--no-trunc']),
    ]);
    if (
      ledger.resources.containers.some((id) => ids(containers).includes(id)) ||
      ledger.resources.networks.some((id) => ids(networks).includes(id)) ||
      !isEmpty(await projectResources(query, project))
    )
      throw new Error('Smoke resources are still present.');
    ledger.cleanup = 'CONFIRMED';
  };

  try {
    await compose(['create', '--build', ...services], {
      signal: AbortSignal.timeout(600000),
    });
    await checkTarget();
    ledger.resources = await projectResources(query, project, true);
    ledger.retainedImages = await imageInventory();
    if (
      ledger.resources.containers.length !== services.length ||
      ledger.resources.networks.length !== 1 ||
      ledger.resources.volumes.length > 0
    )
      throw new Error('Unexpected resource inventory after smoke creation.');
    ledger.creation.status = 'CONFIRMED';
    save();
    controller.signal.throwIfAborted();
    await operation(controller.signal, dir, compose, startHealthy);
    controller.signal.throwIfAborted();
  } catch (error) {
    operationError = error;
  } finally {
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
        await checkTarget();
        ledger.residual = await projectResources(query, project);
        ledger.retainedImages ??= await imageInventory();
      } catch {
        ledger.residual = 'UNKNOWN';
      }
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      save();
    }
  }
  if (cleanupError) throw cleanupError;
  if (operationError) throw operationError;
}
