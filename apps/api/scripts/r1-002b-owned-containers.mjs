import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { startProcesses } from '../../../scripts/process-lifecycle.mjs';

const exec = promisify(execFile);
const task = 'R1-002B';
const owner = 'stdu-r1-002b-runtime-tests';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const fullId = /^[a-f0-9]{64}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const specs = {
  pg: {
    image: 'postgres:18.6-bookworm',
    mount: '/var/lib/postgresql',
    size: '512m',
    port: '5432/tcp',
  },
  redis: {
    image: 'redis:8.10.1-alpine3.23',
    mount: '/data',
    size: '128m',
    port: '6379/tcp',
  },
};
const budgets = {
  workload: 720_000,
  stop: 15_000,
  remove: 10_000,
  cleanup: 70_000,
};
const now = () => new Date().toISOString();
const fail = (message) => {
  throw new Error(message);
};
const networkFormat =
  '{{.Id}}|{{.Name}}|{{.Driver}}|{{.Scope}}|{{index .Labels "stdu.task.id"}}|{{index .Labels "stdu.run.id"}}|{{.Ingress}}|{{range $id, $c := .Containers}}{{$id}},{{end}}';
const imageFormat = '{{.Id}}|{{range .RepoDigests}}{{.}},{{end}}';
// Deliberately never request or persist Config.Env, raw inspect, or bind sources.
const inspectFormat =
  '{{.Id}}|{{.Name}}|{{.Image}}|{{index .Config.Labels "stdu.task.id"}}|{{index .Config.Labels "stdu.run.id"}}|{{index .Config.Labels "stdu.role"}}|{{index .Config.Labels "com.stdu.owner"}}|{{.State.Status}}|{{range .HostConfig.Binds}}bind,{{end}}|{{range .Mounts}}{{.Type}}:{{.Destination}},{{end}}|{{range $p, $v := .HostConfig.Tmpfs}}{{$p}},{{end}}|{{.HostConfig.AutoRemove}}|{{.HostConfig.NetworkMode}}|{{range $n, $v := .NetworkSettings.Networks}}{{$n}}={{$v.NetworkID}},{{end}}';

function privateDir(path) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  if (!lstatSync(path).isDirectory())
    fail('Refusing an unsafe ledger directory.');
}
function persist(dir, ledger) {
  const temp = join(dir, '.ledger-' + randomUUID());
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(ledger, null, 2) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, join(dir, 'ledger.json'));
}
function readLedger(dir) {
  const p = join(dir, 'ledger.json');
  if (!lstatSync(dir).isDirectory() || !lstatSync(p).isFile())
    fail('Invalid prior ledger.');
  return JSON.parse(readFileSync(p, 'utf8'));
}
function localTarget(context, endpoint) {
  if (
    !/^[\w.-]+$/.test(context) ||
    !/^(?:unix:\/\/\/[^\s#?@]+|npipe:\/\/\/\/\.\/pipe\/[\w.-]+)$/.test(endpoint)
  )
    fail(
      'A local Docker socket or named pipe is required; no resources created.',
    );
  return { context, endpoint };
}
async function docker(args, { ms, signal, env = {} }) {
  // Ignore ambient host/context when an explicit effective endpoint is pinned.
  const childEnv = { ...process.env, ...env };
  if (args[0] === '--host') {
    delete childEnv.DOCKER_CONTEXT;
    delete childEnv.DOCKER_HOST;
  }
  try {
    const { stdout } = await exec('docker', args, {
      env: childEnv,
      timeout: ms,
      signal,
      killSignal: 'SIGKILL',
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch (e) {
    // execFile's message includes argv; do not leak credentials or arbitrary daemon diagnostics.
    throw Object.assign(
      new Error('Docker request failed or exceeded its deadline.'),
      { absent: absenceMarker(e, signal?.aborted) },
    );
  }
}
// A timeout/transport error, mixed stderr, a different object, or an empty list is not proof of absence.
export function absenceMarker(e, aborted = false) {
  if (
    e.code !== 1 ||
    e.killed ||
    aborted ||
    !['', '[]'].includes(String(e.stdout ?? '').trim())
  )
    return null;
  const match =
    /^(?:Error|Error response from daemon): No such (container|object|image|network): (\S+)$/i.exec(
      String(e.stderr ?? '').trim(),
    );
  if (match) return { kind: match[1].toLowerCase(), ref: match[2] };
  const network =
    /^(?:Error|Error response from daemon): network (\S+) not found$/i.exec(
      String(e.stderr ?? '').trim(),
    );
  return network ? { kind: 'network', ref: network[1] } : null;
}
function missing(e, kind, ref) {
  return (
    e?.absent?.ref === ref &&
    (e.absent.kind === kind || e.absent.kind === 'object')
  );
}
function scopedQuery(execute, env) {
  const request = (...args) => execute(...args);
  request.environment = env;
  return request;
}
async function target(query, options) {
  const context = await query(['context', 'show'], options());
  const override = query.environment.DOCKER_CONTEXT
    ? null
    : query.environment.DOCKER_HOST;
  const endpoint =
    override ||
    (await query(
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', context],
      options(),
    ));
  const t = localTarget(context, endpoint);
  const daemon = await query(
    ['--host', endpoint, 'info', '--format', '{{.ID}}'],
    options(),
  );
  if (!/^[\w:-]{8,160}$/.test(daemon))
    fail('Cannot identify the selected Docker daemon.');
  return { ...t, daemon };
}
function remaining(deadline, ms = 10_000, signal) {
  signal?.throwIfAborted();
  const left = Math.floor(deadline - performance.now());
  if (left <= 0) fail('Operation deadline exceeded.');
  return { ms: Math.min(left, ms), signal };
}
async function same(query, t, opts) {
  const current = await target(query, opts);
  if (!t || Object.keys(current).some((k) => current[k] !== t[k]))
    fail('Docker target identity changed; refusing the operation.');
}
// Missing is accepted only from the same healthy daemon, never inferred from an empty list.
async function inspect(query, t, ref, opts, kind = 'container') {
  await same(query, t, opts);
  try {
    return await query(
      [
        '--host',
        t.endpoint,
        kind,
        'inspect',
        '--format',
        kind === 'image'
          ? imageFormat
          : kind === 'network'
            ? networkFormat
            : inspectFormat,
        ref,
      ],
      opts(),
    );
  } catch (e) {
    if (!missing(e, kind, ref)) throw e;
    await same(query, t, opts);
    return null;
  }
}
function owned(l, r, row) {
  const a = row?.split('|');
  const spec = specs[r.role];
  if (
    !spec ||
    !fullId.test(r.id) ||
    !a ||
    a.length !== 14 ||
    a[0] !== r.id ||
    a[1] !== '/' + r.name ||
    a[2] !== r.imageId ||
    a[3] !== task ||
    a[4] !== l.run ||
    a[5] !== r.role ||
    a[6] !== owner ||
    !['created', 'running', 'exited'].includes(a[7]) ||
    a[8] ||
    (a[9] && a[9] !== 'tmpfs:' + spec.mount + ',') ||
    a[10] !== spec.mount + ',' ||
    a[11] !== 'false' ||
    ![l.network.name, l.network.id].includes(a[12]) ||
    ![
      l.network.name + '=' + l.network.id + ',',
      l.network.id + '=' + l.network.id + ',',
      ...(a[7] === 'running'
        ? []
        : ['', l.network.name + '=,', l.network.id + '=,']),
    ].includes(a[13]) ||
    !r.disposable
  )
    fail(
      'Container identity, labels, state or retention does not match the recorded intent.',
    );
  r.storageVerified = true;
  return a[7];
}
function openCid(dir, role) {
  const p = join(dir, role + '.cid');
  if (!existsSync(p)) return null;
  if (!lstatSync(p).isFile()) fail('Invalid private CID file.');
  const id = readFileSync(p, 'utf8').trim();
  if (!fullId.test(id))
    fail('CID file did not confirm an immutable container ID.');
  return id;
}
async function prepareImage(l, r, query, opts, save) {
  const spec = specs[r.role];
  let info = await inspect(query, l.target, spec.image, opts, 'image');
  const img = {
    ref: spec.image,
    retained: true,
    reason: 'Shared base; never removed',
    acquisition: info === null ? 'pull requested' : 'reused',
  };
  l.images.push(img);
  save();
  if (info === null) {
    await same(query, l.target, opts);
    await query(
      ['--host', l.target.endpoint, 'image', 'pull', spec.image],
      opts(180_000),
    );
    img.acquisition = 'pulled';
    info = await inspect(query, l.target, spec.image, opts, 'image');
  }
  const [id, digests, ...rest] = (info ?? '').split('|');
  const refs = (digests ?? '').split(',').filter(Boolean);
  if (
    rest.length ||
    !imageId.test(id) ||
    !refs.length ||
    refs.some((d) => !/^[\w./:-]+@sha256:[0-9a-f]{64}$/.test(d))
  )
    fail('Base image ID or repository digest unavailable.');
  Object.assign(img, { id, digests: refs });
  r.imageId = id;
  save();
}
function networkMembers(l, row, expected = l.network.id) {
  const a = row?.split('|');
  if (
    !a ||
    a.length !== 8 ||
    !fullId.test(expected) ||
    a[0] !== expected ||
    a[1] !== l.network.name ||
    a[2] !== 'bridge' ||
    a[3] !== 'local' ||
    a[4] !== task ||
    a[5] !== l.run ||
    a[6] !== 'false'
  )
    fail('Network identity/labels/driver do not match the recorded run.');
  const members = a[7].split(',').filter(Boolean);
  if (
    members.some(
      (id) => !fullId.test(id) || !l.resources.some((r) => r.id === id),
    )
  )
    fail('An unowned endpoint is present; network preserved.');
  return members;
}
async function createNetwork(l, query, opts, save) {
  const n = l.network;
  if ((await inspect(query, l.target, n.name, opts, 'network')) !== null)
    fail('Network name already exists; preserved.');
  n.creation = 'REQUESTED';
  n.intentAt = now();
  save();
  const id = await query(
    [
      '--host',
      l.target.endpoint,
      'network',
      'create',
      '--driver',
      'bridge',
      '--label',
      'stdu.task.id=' + task,
      '--label',
      'stdu.run.id=' + l.run,
      n.name,
    ],
    opts(30_000),
  );
  if (!fullId.test(id))
    fail('Network create did not return a full immutable ID.');
  n.id = id;
  save();
  if (
    networkMembers(l, await inspect(query, l.target, id, opts, 'network'))
      .length
  )
    fail('New network is not empty.');
  n.creation = 'CONFIRMED';
  save();
}
async function cleanupNetwork(l, query, deadline, save) {
  const n = l.network,
    opts = () => remaining(deadline);
  if (n.creation === 'NOT_ATTEMPTED') {
    n.cleanup = 'NOT_CREATED';
    return;
  }
  if (
    !l.quiescent ||
    l.resources.some((r) => !['ABSENT', 'NOT_CREATED'].includes(r.cleanup))
  )
    fail('Container/writer state uncertain; network preserved.');
  if (!n.id) {
    const row = await inspect(query, l.target, n.name, opts, 'network');
    if (row) {
      const id = row.split('|')[0];
      try {
        networkMembers(l, row, id);
        n.observedCandidateId = id;
      } catch {
        /* never remove by name */
      }
    }
    fail('Network create may still complete; no daemon-returned ID.');
  }
  if (!fullId.test(n.id)) fail('Unverifiable network ID.');
  const read = () => inspect(query, l.target, n.id, opts, 'network');
  const row = await read();
  if (row !== null) {
    if (networkMembers(l, row).length)
      fail('Network still has endpoints; no automatic detach.');
    n.removeAttemptedAt = now();
    save();
    await same(query, l.target, opts);
    try {
      await query(
        ['--host', l.target.endpoint, 'network', 'rm', n.id],
        remaining(deadline, budgets.remove),
      );
      n.remove = 'RETURNED';
    } catch {
      n.remove = 'FAILED';
    }
    if ((await read()) !== null)
      fail('Network removal not confirmed; exact ID is still present.');
  }
  n.cleanup = 'ABSENT';
  n.verifiedAbsentAt = now();
}
export function isolatedEnvironment(source, overrides = {}) {
  // startProcesses overlays definitions on its own env. Explicit undefined masks
  // all ambient business, database, service, proxy, loader and credentials.
  const allowed =
    /^(?:PATH|HOME|USERPROFILE|LANG|LC_ALL|LC_CTYPE|USER|USERNAME|LOGNAME|SYSTEMDRIVE|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|LOCALAPPDATA|APPDATA|PROGRAMFILES(?:\(X86\))?|XDG_CACHE_HOME|PLAYWRIGHT_BROWSERS_PATH|DOCKER_CONTEXT|DOCKER_HOST|DOCKER_CONFIG)$/i;
  return {
    ...Object.fromEntries(
      Object.entries(source).map(([k, v]) => [
        k,
        allowed.test(k) ? v : undefined,
      ]),
    ),
    ...overrides,
  };
}
function storagePath(root, run, identity) {
  const dir = join(root, '.local', 'r1-002b-lab', run);
  const p = join(dir, 'private-files');
  if (
    !lstatSync(p).isDirectory() ||
    realpathSync(p) !== join(realpathSync(dir), 'private-files')
  )
    fail('Isolated file storage identity is uncertain.');
  const stat = lstatSync(p, { bigint: true });
  if (
    !identity ||
    !stat.ino ||
    identity.dev !== String(stat.dev) ||
    identity.ino !== String(stat.ino)
  )
    fail('Private storage identity changed; preserve it.');
  return p;
}
async function portReleased(port, ms) {
  const socket = createServer();
  return new Promise((ok, no) => {
    let settled = false;
    const finish = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e)
        no(
          new Error(
            'Recorded loopback port cannot be proven free; no foreign process was touched.',
          ),
        );
      else ok();
    };
    const timer = setTimeout(() => {
      socket.close(() => {});
      finish(true);
    }, ms);
    socket.once('error', finish);
    socket.listen({ host: '127.0.0.1', port, exclusive: true }, () =>
      socket.close(finish),
    );
  });
}
async function create(l, r, dir, query, opts, save, pgPassword) {
  const spec = specs[r.role];
  await prepareImage(l, r, query, opts, save);
  networkMembers(
    l,
    await inspect(query, l.target, l.network.id, opts, 'network'),
  );
  if ((await inspect(query, l.target, r.name, opts)) !== null)
    fail('Expected name is not free; existing resource untouched.');
  r.creation = 'REQUESTED';
  r.intentAt = now();
  save();
  const args = [
    'container',
    'create',
    '--pull=never',
    '--cidfile',
    join(dir, r.role + '.cid'),
    '--name',
    r.name,
    '--network',
    l.network.id,
    '--label',
    'com.stdu.owner=' + owner,
    '--label',
    'stdu.task.id=' + task,
    '--label',
    'stdu.run.id=' + l.run,
    '--label',
    'stdu.role=' + r.role,
    '--tmpfs',
    spec.mount + ':rw,noexec,nosuid,size=' + spec.size,
    '--publish',
    '127.0.0.1::' + spec.port.split('/')[0],
  ];
  if (r.role === 'pg') args.push('--env', 'POSTGRES_PASSWORD');
  args.push(r.imageId);
  if (r.role === 'redis')
    args.push('redis-server', '--save', '', '--appendonly', 'no');
  const id = await query(['--host', l.target.endpoint, ...args], {
    ...opts(30_000),
    env: r.role === 'pg' ? { POSTGRES_PASSWORD: pgPassword } : {},
  });
  if (!fullId.test(id))
    fail('Create response did not contain a full immutable ID.');
  r.id = id;
  r.creation = 'RETURNED';
  save();
  const cid = openCid(dir, r.role);
  if (cid && cid !== id) {
    r.creation = 'CONFLICT';
    save();
    fail('Create response and private CID disagree.');
  }
  if (owned(l, r, await inspect(query, l.target, id, opts)) !== 'created')
    fail('Unexpected newly created container state.');
  r.creation = 'CONFIRMED';
  save();
  await same(query, l.target, opts);
  await query(
    ['--host', l.target.endpoint, 'container', 'start', id],
    opts(30_000),
  );
  if (owned(l, r, await inspect(query, l.target, id, opts)) !== 'running')
    fail('Container failed to start.');
  const mapped = await query(
    ['--host', l.target.endpoint, 'container', 'port', id, spec.port],
    opts(),
  );
  const match = /^127\.0\.0\.1:(\d{1,5})$/.exec(mapped);
  if (!match || +match[1] < 1 || +match[1] > 65535)
    fail('Unexpected local port binding.');
  r.port = Number(match[1]);
  save();
}
async function cleanupOne(l, r, dir, query, deadline, save) {
  if (r.creation === 'NOT_ATTEMPTED') {
    r.cleanup = 'NOT_CREATED';
    return;
  }
  if (!l.quiescent) fail('Writer boundary has not been verified quiescent.');
  if (r.creation === 'CONFLICT') fail('Container identity conflict; retained.');
  const cid = openCid(dir, r.role);
  if (r.id && cid && r.id !== cid)
    fail('Container identity conflict; retained.');
  if (!r.id && cid) {
    r.id = cid;
    r.creation = 'CID_RECOVERED';
    save();
  }
  const opts = () => remaining(deadline);
  if (!r.id) {
    // A name can help an operator reconcile a lost create, never authorize removal.
    const seen = await inspect(query, l.target, r.name, opts);
    r.nameObservation =
      seen === null ? 'ABSENT_BUT_CREATE_MAY_COMPLETE' : 'UNVERIFIED';
    if (seen) {
      const candidate = seen.split('|')[0];
      try {
        owned(l, { ...r, id: candidate }, seen);
        r.observedCandidateId = candidate;
        r.nameObservation = 'MATCHING_INTENT_NOT_AUTHORITY';
      } catch {
        /* Foreign or unparseable; preserve it. */
      }
    }
    save();
    fail(
      'Create may still complete; no daemon-returned ID or private CID. Reconcile manually.',
    );
  }
  if (!fullId.test(r.id)) fail('Unverifiable container ID.');
  const read = () => inspect(query, l.target, r.id, opts);
  let row = await read();
  if (row !== null && owned(l, r, row) === 'running') {
    networkMembers(
      l,
      await inspect(query, l.target, l.network.id, opts, 'network'),
    );
    r.stopAttemptedAt = now();
    save();
    await same(query, l.target, opts);
    try {
      await query(
        [
          '--host',
          l.target.endpoint,
          'container',
          'stop',
          '--timeout',
          '8',
          r.id,
        ],
        remaining(deadline, budgets.stop),
      );
      r.stop = 'RETURNED';
    } catch {
      r.stop = 'FAILED';
    }
    save();
    row = await read(); // A failed stop may coincide with a normal exit.
  }
  if (row !== null) {
    if (!['created', 'exited'].includes(owned(l, r, row)))
      fail('Container not stopped; preserved, no forced removal.');
    networkMembers(
      l,
      await inspect(query, l.target, l.network.id, opts, 'network'),
    );
    r.removeAttemptedAt = now();
    save();
    await same(query, l.target, opts);
    try {
      await query(
        ['--host', l.target.endpoint, 'container', 'rm', r.id],
        remaining(deadline, budgets.remove),
      );
      r.remove = 'RETURNED';
    } catch {
      r.remove = 'FAILED';
    }
    save();
    if ((await read()) !== null)
      fail('Container removal not confirmed; exact ID is still present.');
  }
  r.cleanup = 'ABSENT';
  r.verifiedAbsentAt = now();
}
const reconciled = (l) => ['CONFIRMED', 'NO_CREATE'].includes(l.cleanup);
// Never resume destructive work on a previous run. A lost creator/writer or local lock needs an operator.
async function reconcilePrior(base, query) {
  for (const name of readdirSync(base).filter((n) => n !== 'active.lock')) {
    if (!uuid.test(name))
      fail('Unrecognized entry in R1-002B evidence directory; preserved.');
    const dir = join(base, name);
    const l = readLedger(dir);
    if (l.task !== task || l.run !== name || !Array.isArray(l.resources))
      fail('Invalid prior R1-002B ledger.');
    if (reconciled(l)) continue;
    const pending = l.resources.filter((r) => r.creation !== 'NOT_ATTEMPTED');
    if (
      !l.quiescent ||
      (!pending.length && l.network?.creation === 'NOT_ATTEMPTED') ||
      pending.some((r) => !fullId.test(r.id) || r.creation === 'CONFLICT')
    )
      fail(
        'Unresolved prior R1-002B creation/writer; reconcile ' +
          name +
          ' before a new run.',
      );
    const deadline = performance.now() + budgets.cleanup;
    for (const r of pending) {
      if (
        (await inspect(query, l.target, r.id, () => remaining(deadline))) !==
        null
      )
        fail('Prior R1-002B resource retained: ' + r.id);
      r.cleanup = 'ABSENT';
      r.verifiedAbsentAt = now();
    }
    if (l.network?.creation !== 'NOT_ATTEMPTED') {
      if (
        !fullId.test(l.network?.id) ||
        (await inspect(
          query,
          l.target,
          l.network.id,
          () => remaining(deadline),
          'network',
        )) !== null
      )
        fail('Prior R1-002B network remains unresolved; no new run.');
      l.network.cleanup = 'ABSENT';
      l.network.verifiedAbsentAt = now();
    }
    // Never auto-resolve previous unverified host storage/port evidence.
    if (
      l.storage?.cleanup !== 'EMPTY_REMOVED' ||
      l.portEvidence === 'UNCONFIRMED'
    )
      fail('Previous host evidence needs manual reconciliation.');
    l.cleanup = 'CONFIRMED';
    l.reconciledAt = now();
    persist(dir, l);
  }
}
export async function withOwnedContainers({
  root,
  pgPassword,
  workload,
  query: execute = docker,
  environment = process.env,
  signals = process,
  report = console.log,
  proveFreePort = portReleased,
  ms = budgets.workload,
  armDeadline = (expire, budget) => {
    const handle = setTimeout(expire, budget);
    return () => clearTimeout(handle);
  },
}) {
  const query = scopedQuery(execute, environment);
  if (environment.APP_ENV && environment.APP_ENV !== 'development')
    fail('Refusing a non-development Docker lab.');
  const base = join(root, '.local', 'r1-002b-lab');
  privateDir(join(root, '.local'));
  privateDir(base);
  const run = randomUUID();
  const lock = join(base, 'active.lock');
  // O_EXCL prevents overlapping launch/cleanup in a checkout; hard kills retain the lock and evidence.
  try {
    writeFileSync(lock, run, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code === 'EEXIST') {
      // Read only a regular, bounded private marker. Never break an ambiguous lock.
      let evidence = lock;
      try {
        const stat = lstatSync(lock);
        if (stat.isFile() && stat.size <= 64) {
          const previous = readFileSync(lock, 'utf8');
          if (uuid.test(previous)) evidence = join(base, previous);
        }
      } catch {
        /* Preserve unknown marker. */
      }
      fail(
        'Previous R1-002B supervisor lock is active or unresolved: ' + evidence,
      );
    }
    throw e;
  }
  const cancel = new AbortController();
  const onInt = () => cancel.abort(new Error('Workload interrupted (SIGINT).'));
  const onTerm = () =>
    cancel.abort(new Error('Workload interrupted (SIGTERM).'));
  const clearDeadline = armDeadline(
    () => cancel.abort(new Error('Workload deadline exceeded.')),
    ms,
  );
  signals.on('SIGINT', onInt);
  signals.on('SIGTERM', onTerm);
  try {
    await reconcilePrior(base, query);
    const dir = join(base, run);
    mkdirSync(dir, { mode: 0o700 });
    mkdirSync(join(dir, 'private-files'), { mode: 0o700 });
    const storeStat = lstatSync(join(dir, 'private-files'), { bigint: true });
    const l = {
      task,
      run,
      target: null,
      budgetsMs: { ...budgets, workload: ms },
      createdAt: now(),
      quiescent: true,
      workload: 'NOT_STARTED',
      cleanup: 'NOT_VERIFIED',
      resources: Object.keys(specs).map((role) => ({
        kind: 'container',
        role,
        expectedLabels: {
          'com.stdu.owner': owner,
          'stdu.task.id': task,
          'stdu.run.id': run,
          'stdu.role': role,
        },
        expectedTmpfs: specs[role].mount,
        expectedImage: specs[role].image,
        name: owner + '-' + run + '-' + role,
        id: null,
        creation: 'NOT_ATTEMPTED',
        disposable: true,
        cleanup: 'NOT_VERIFIED',
      })),
      images: [],
      // A declared/implicit volume is ruled out only by allowlisted inspection.
      volumesCreated: null,
      network: {
        kind: 'network',
        name: 'stdu-r1-002b-' + run,
        expectedDriver: 'bridge',
        expectedLabels: { 'stdu.task.id': task, 'stdu.run.id': run },
        id: null,
        creation: 'NOT_ATTEMPTED',
        cleanup: 'NOT_VERIFIED',
      },
      storage: {
        relative: 'private-files',
        identity: { dev: String(storeStat.dev), ino: String(storeStat.ino) },
        cleanup: 'NOT_VERIFIED',
      },
      portEvidence: 'NOT_APPLICABLE',
    };
    const save = () => persist(dir, l);
    save();
    report('R1_002B_RUN ' + run + ' ' + dir);
    const until = performance.now() + ms;
    const opts = (max = 10_000) => remaining(until, max, cancel.signal);
    let primary;
    try {
      l.target = await target(query, opts);
      save();
      await createNetwork(l, query, opts, save);
      for (const r of l.resources)
        await create(l, r, dir, query, opts, save, pgPassword);
      cancel.signal.throwIfAborted();
      if (readdirSync(storagePath(root, run, l.storage.identity)).length)
        fail('New run storage must be empty.');
      l.quiescent = false;
      l.workload = 'RUNNING';
      save();
      await workload({
        run,
        ports: l.resources.map((r) => r.port),
        signal: cancel.signal,
        quiescent: (proof) => {
          l.quiescent = true;
          if (proof) l.processBoundary = proof;
          save();
        },
      });
      cancel.signal.throwIfAborted();
      if (!l.quiescent) fail('Workload did not verify quiescence.');
      l.workload = 'PASS';
    } catch (e) {
      primary = e;
      l.workload = 'FAILED';
    }
    clearDeadline();
    // Evidence (no argv/env/DB URL) is durable before removing any resource.
    save();
    const deadline = performance.now() + budgets.cleanup;
    const issues = [];
    for (const r of [...l.resources].reverse()) {
      try {
        await cleanupOne(l, r, dir, query, deadline, save);
      } catch (e) {
        r.cleanup = 'UNCONFIRMED';
        r.reason = e.message;
        issues.push(r.role + ': ' + r.reason);
      }
      save();
    }
    try {
      await cleanupNetwork(l, query, deadline, save);
    } catch (e) {
      l.network.cleanup = 'UNCONFIRMED';
      l.network.reason = e.message;
      issues.push('network: ' + e.message);
    }
    save();
    // Never recursively delete storage or kill a listener to free a port.
    try {
      if (!l.quiescent) fail('storage retained: writer not quiescent');
      const storage = storagePath(root, run, l.storage.identity);
      rmdirSync(storage);
      l.storage.cleanup = 'EMPTY_REMOVED';
    } catch {
      l.storage.cleanup = 'RETAINED';
      issues.push(
        'Owned storage retained; contents/identity/quiescence require reconciliation.',
      );
    }
    for (const r of l.resources.filter(
      (r) => r.port && r.cleanup === 'ABSENT',
    )) {
      try {
        await proveFreePort(r.port, remaining(deadline, 1000).ms);
        r.portReleased = true;
        if (l.portEvidence !== 'UNCONFIRMED') l.portEvidence = 'VERIFIED';
      } catch {
        r.portReleased = false;
        l.portEvidence = 'UNCONFIRMED';
        issues.push(
          'Loopback port release unverified; no foreign process touched.',
        );
      }
    }
    l.cleanup = issues.length
      ? 'BLOCKED'
      : l.network.cleanup === 'NOT_CREATED' &&
          l.resources.every((r) => r.cleanup === 'NOT_CREATED')
        ? 'NO_CREATE'
        : 'CONFIRMED';
    if (
      l.resources.every(
        (r) =>
          r.creation === 'NOT_ATTEMPTED' ||
          (r.storageVerified && r.cleanup === 'ABSENT'),
      )
    )
      l.volumesCreated = [];
    if (cancel.signal.aborted) {
      primary ??= cancel.signal.reason;
      l.interrupted = true;
    }
    save();
    report('R1_002B_RESOURCE_REPORT ' + JSON.stringify(l));
    report(
      'DOCKER_CLEANUP: ' +
        (l.cleanup === 'NO_CREATE'
          ? 'NOT_APPLICABLE (no create submitted)'
          : l.cleanup),
    );
    if (issues.length || primary)
      fail(
        [
          primary?.message,
          ...issues,
          l.cleanup === 'BLOCKED'
            ? 'DOCKER_CLEANUP: BLOCKED. Ledger: ' + dir
            : null,
        ]
          .filter(Boolean)
          .join(' | '),
      );
    return l;
  } finally {
    clearDeadline();
    signals.off('SIGINT', onInt);
    signals.off('SIGTERM', onTerm);
    if (readFileSync(lock, 'utf8') === run) unlinkSync(lock);
  }
}
export async function runBoundedChild(
  definition,
  signal,
  quiescent,
  start = startProcesses,
  platform = process.platform,
) {
  signal.throwIfAborted();
  const group = start([definition]);
  const entry = group.entries[0];
  let interrupt;
  const interrupted = new Promise((_, reject) => {
    interrupt = () => reject(signal.reason);
  });
  signal.addEventListener('abort', interrupt, { once: true });
  let error;
  try {
    if (signal.aborted) interrupt();
    await Promise.race([
      interrupted,
      group.failure.catch(() => {
        const code = platform === 'win32' ? entry.appExitCode : entry.exitCode;
        if (entry.boundaryError || code !== 0)
          fail(
            'R1-002B workload child failed (' + (code ?? 'no status') + ').',
          );
      }),
    ]);
  } catch (e) {
    error = e;
  } finally {
    signal.removeEventListener('abort', interrupt);
  }
  try {
    const stopped = await group.stop();
    // Closing a helper pipe (even after escalation) is not evidence that the
    // helper started the child, observed an empty Job and closed normally.
    if (
      platform === 'win32' &&
      (!Number.isSafeInteger(entry.pid) ||
        entry.pid <= 0 ||
        entry.active !== 0 ||
        entry.closed !== true ||
        entry.exitCode !== 0 ||
        entry.boundaryError ||
        typeof stopped?.forced !== 'boolean')
    )
      fail(
        'Windows Job empty/clean close unverified; writer resources retained.',
      );
    quiescent();
  } catch (e) {
    fail([error?.message, e.message].filter(Boolean).join(' | '));
  }
  if (error) throw error;
}

// A direct invocation of the internal worker is not an alternate way to point
// migrations at arbitrary ports. Re-bind both freshly captured IDs to this live
// supervisor's private lease and compare the actual Docker port mappings.
export async function workerLease(
  root,
  run,
  execute = docker,
  environment = process.env,
) {
  const query = scopedQuery(execute, environment);
  if (!uuid.test(run) || environment.APP_ENV !== 'development')
    fail('Missing R1-002B worker lease.');
  const base = join(root, '.local', 'r1-002b-lab');
  if (readFileSync(join(base, 'active.lock'), 'utf8') !== run)
    fail('R1-002B worker lease is not active.');
  const l = readLedger(join(base, run));
  if (
    l.run !== run ||
    l.task !== task ||
    l.workload !== 'RUNNING' ||
    l.quiescent !== false ||
    l.resources?.length !== 2
  )
    fail('Invalid R1-002B worker lease.');
  const deadline = performance.now() + 30_000;
  const opts = () => remaining(deadline);
  networkMembers(
    l,
    await inspect(query, l.target, l.network.id, opts, 'network'),
  );
  const storage = storagePath(root, run, l.storage.identity);
  if (readdirSync(storage).length)
    fail('Worker requires empty new file storage.');
  const ports = [];
  for (const role of Object.keys(specs)) {
    const r = l.resources.find((x) => x.role === role);
    if (
      !r ||
      r.creation !== 'CONFIRMED' ||
      !fullId.test(r.id) ||
      !Number.isInteger(r.port) ||
      r.port < 1 ||
      r.port > 65535 ||
      owned(l, r, await inspect(query, l.target, r.id, opts)) !== 'running'
    )
      fail('R1-002B worker requires the two isolated running containers.');
    const mapped = await query(
      [
        '--host',
        l.target.endpoint,
        'container',
        'port',
        r.id,
        specs[role].port,
      ],
      opts(),
    );
    if (mapped !== '127.0.0.1:' + r.port)
      fail('Worker port no longer matches its captured container.');
    ports.push(r.port);
  }
  return { ports, storage, dir: join(base, run) };
}

export function verifiedReceipt(root, run) {
  if (!uuid.test(run)) fail('Invalid Linux process lease.');
  const path = join(
    root,
    '.local',
    'r1-002b-lab',
    run,
    'process-quiescence.json',
  );
  if (!existsSync(path) || !lstatSync(path).isFile())
    fail('Linux subreaper receipt absent; writer quiescence unverified.');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (
    value.run !== run ||
    value.method !== 'LINUX_SUBREAPER_ECHILD' ||
    value.quiescent !== true ||
    !Number.isInteger(value.rootExit)
  )
    fail('Linux subreaper receipt invalid.');
  return value;
}
export function prepareToolConfigs(dir, root, prismaModule) {
  const prisma = join(dir, 'prisma.config.mjs');
  const vitest = join(dir, 'vitest.config.mjs');
  // The checked Prisma config normally calls process.loadEnvFile on the user's
  // checkout. Retain the same schema/migrations/explicit DSN, never read it here.
  const link = (path) => JSON.stringify(pathToFileURL(path).href);
  writeFileSync(
    prisma,
    'import api from ' +
      link(prismaModule) +
      ';\nexport default api.defineConfig({schema:' +
      JSON.stringify(join(root, 'apps/api/prisma/schema.prisma')) +
      ',migrations:{path:' +
      JSON.stringify(join(root, 'apps/api/prisma/migrations')) +
      '},datasource:{url:api.env("MIGRATION_DATABASE_URL")}});\n',
    { flag: 'wx', mode: 0o600 },
  );
  writeFileSync(
    vitest,
    'import base from ' +
      link(join(root, 'vitest.config.ts')) +
      ';\nexport default {...base,root:' +
      JSON.stringify(root) +
      ',envDir:false};\n',
    { flag: 'wx', mode: 0o600 },
  );
  return { prisma, vitest };
}

// The isolated stdlib supervisor needs real kernel custody APIs, not the
// application venv. Some standalone CPython builds omit Linux pidfd APIs.
// Select the host interpreter deterministically and prove capability before
// any Docker request. No fallback to a weaker ownership mechanism.
export function linuxSupervisorPython(
  script = fileURLToPath(new URL('./r1_002b_subreaper.py', import.meta.url)),
  execute = execFileSync,
) {
  const interpreter = '/usr/bin/python3';
  const env = isolatedEnvironment(process.env);
  try {
    const version = execute(interpreter, ['-I', '-B', script, '--check'], {
      timeout: 5000,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!/^R1_002B_SUBREAPER_READY \d+\.\d+\.\d+$/.test(version))
      fail('Missing Linux kernel custody capability receipt.');
    return { interpreter, version };
  } catch (e) {
    // Only fixed diagnostic categories emitted by our helper are printable:
    // never expose ambient config, stderr, process argv or environment values.
    const diagnostic = String(e.stderr ?? '');
    const category = diagnostic.includes('Kernel child proof unavailable')
      ? 'pidfd/waitid capability unavailable'
      : diagnostic.includes('Linux child subreaper unavailable')
        ? 'prctl unavailable'
        : 'interpreter missing, timed out or capability receipt invalid';
    fail(
      'Linux supervisor preflight failed: ' +
        category +
        '. System Python /usr/bin/python3 is required; no Docker resources created.',
    );
  }
}
