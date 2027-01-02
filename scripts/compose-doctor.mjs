import { isAbsolute, resolve } from 'node:path';
import {
  SERVICES,
  assertDockerTarget,
  dockerCommand,
  ordinaryMode,
  pinnedCompose,
  resolveDockerTarget,
} from './docker-target.mjs';
import { loadLocalEnv } from './lib.mjs';

const LIMIT = 32 * 1024;
const DEADLINE_MS = 20_000;
const fullId = /^[a-f0-9]{64}$/;
const knownStates = new Set([
  'created',
  'running',
  'paused',
  'restarting',
  'removing',
  'exited',
  'dead',
]);
const knownHealth = new Set(['starting', 'healthy', 'unhealthy']);
const failedStates = new Set([
  'paused',
  'restarting',
  'removing',
  'exited',
  'dead',
]);
const listArgs = ['ps', '--all', '--quiet', '--no-trunc'];
// Only project/checkout ownership fields and health; no Config.Env, command,
// health-check logs, connection strings or arbitrary labels are requested.
const label = (name) =>
  '{{json (index .Config.Labels "com.docker.compose.' + name + '")}}';
const inspection = [
  '{"id":{{json .Id}}',
  '"service":' + label('service'),
  '"project":' + label('project'),
  '"workdir":' + label('project.working_dir'),
  '"files":' + label('project.config_files'),
  '"number":' + label('container-number'),
  '"oneoff":' + label('oneoff'),
  '"state":{{json .State.Status}}',
  '"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}}',
].join(',');

const must = (value) => {
  if (!value) throw new Error('Unconfirmed local observation.');
};

function bounded(text) {
  must(typeof text === 'string' && Buffer.byteLength(text) <= LIMIT);
  return text.trim();
}
function parseIds(text) {
  text = bounded(text);
  const ids = text ? text.split(/\r?\n/) : [];
  must(
    ids.length <= SERVICES.length &&
      ids.every((id) => fullId.test(id)) &&
      new Set(ids).size === ids.length,
  );
  return ids.sort();
}
function pathEqual(left, right) {
  if (typeof left !== 'string' || !isAbsolute(left) || !isAbsolute(right))
    return false;
  const abs = (path) =>
    process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
  return abs(left) === abs(right);
}
function serviceStatus(s, h) {
  if (s === 'unknown' || h === 'unknown') return 'UNKNOWN';
  if (failedStates.has(s) || h === 'unhealthy') return 'DEGRADED';
  if (s === 'created' || h === 'starting') return 'STARTING';
  return s === 'running' && h === 'healthy' ? 'HEALTHY' : 'UNKNOWN';
}
export const doctorExitCode = (status) =>
  status === 'HEALTHY' ? 0 : status === 'UNKNOWN' ? 2 : 1;

function reportFor(ids, text, target) {
  text = bounded(text);
  const rawRows = text ? text.split(/\r?\n/) : [];
  must(rawRows.length === ids.length);
  const rows = new Map(),
    seen = new Set();
  for (const raw of rawRows) {
    const row = JSON.parse(raw);
    must(
      row &&
        !Array.isArray(row) &&
        ids.includes(row.id) &&
        !seen.has(row.id) &&
        SERVICES.includes(row.service) &&
        !rows.has(row.service) &&
        row.project === target.project &&
        row.number === '1' &&
        typeof row.oneoff === 'string' &&
        row.oneoff.toLowerCase() === 'false' &&
        pathEqual(row.workdir, target.workdir),
    );
    const files = typeof row.files === 'string' ? row.files.split(',') : [];
    const base = resolve(target.workdir, 'infra/compose/compose.yaml');
    const host = resolve(target.workdir, 'infra/compose/compose.host.yaml');
    // infra:up can add the loopback host overlay on its two dependencies.
    must(
      pathEqual(files[0], base) &&
        (files.length === 1 ||
          (files.length === 2 &&
            ['postgres', 'redis'].includes(row.service) &&
            pathEqual(files[1], host))),
    );
    seen.add(row.id);
    const state = knownStates.has(row.state) ? row.state : 'unknown';
    const health =
      row.health === null || row.health === ''
        ? 'none'
        : knownHealth.has(row.health)
          ? row.health
          : 'unknown';
    rows.set(row.service, {
      service: row.service,
      state,
      health,
      status: serviceStatus(state, health),
    });
  }
  const services = SERVICES.map(
    (service) =>
      rows.get(service) ?? {
        service,
        state: 'absent',
        health: 'none',
        status: 'INCOMPLETE',
      },
  );
  const status = [
    'UNKNOWN',
    'DEGRADED',
    'INCOMPLETE',
    'STARTING',
    'HEALTHY',
  ].find((kind) => services.some((entry) => entry.status === kind));
  return { status, services };
}

const local = {
  loadLocalEnv,
  ordinaryMode,
  resolveDockerTarget,
  assertDockerTarget,
  pinnedCompose,
  dockerCommand,
};
export async function runComposeDoctor(ports = local) {
  try {
    ports.loadLocalEnv();
    ports.ordinaryMode();
    // One deadline for every child, not one renewable timeout per container.
    const options = {
      captureLimitBytes: LIMIT,
      signal: AbortSignal.timeout(DEADLINE_MS),
    };
    const pipe = { capture: true, ...options };
    const preflight = { ...options, strictLocalEndpoint: true };
    const target = await ports.resolveDockerTarget(undefined, preflight);
    await ports.assertDockerTarget(target, preflight);
    const listIds = async () =>
      parseIds(await ports.pinnedCompose(target, listArgs, pipe));
    const ids = await listIds();
    const inspected = ids.length
      ? await ports.dockerCommand(
          target,
          ['inspect', '--type', 'container', '--format', inspection, ...ids],
          pipe,
        )
      : '';
    const result = reportFor(ids, inspected, target);
    must(ids.join() === (await listIds()).join());
    await ports.assertDockerTarget(target, preflight);
    return result;
  } catch {
    // All failure paths share a fixed, non-sensitive record. Never report raw
    // CLI output, local paths, stderr, stack traces or arbitrary status text.
    return { status: 'UNKNOWN', services: [] };
  }
}
