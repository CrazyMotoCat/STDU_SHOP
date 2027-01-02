import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { userInfo } from 'node:os';
import {
  composeArgs,
  project,
  requireFreePort,
  requireLocalDocker,
  root,
  run,
} from './lib.mjs';

export const SERVICES = ['postgres', 'redis', 'api', 'web', 'ingestion'];
const dependencyServices = ['postgres', 'redis'];
const volumeMounts = {
  postgres: ['postgres-data', '/var/lib/postgresql'],
  redis: ['redis-data', '/data'],
  api: ['private-files', '/data/files'],
};
const volumeKeys = Object.values(volumeMounts).map(([name]) => name);
const ID = /^[0-9a-f]{64}$/;
const IMAGE = /^sha256:[0-9a-f]{64}$/;
const ownLabel = 'com.docker.compose.project';
const currentProject = () => process.env.STDU_COMPOSE_PROJECT ?? project;
const canonicalRoot = () => realpathSync(root);
const stable = (value) => JSON.stringify(value);
const equal = (a, b) => stable(a) === stable(b);
const fail = (message) => {
  throw new Error(message);
};
const require = (condition, message) => {
  if (!condition) fail(message);
};
const pathPresent = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
};
const list = (output) => output.split(/\r?\n/).filter(Boolean);
const sortRecords = (records) =>
  records.sort((a, b) => a.name.localeCompare(b.name));
const atLeast = (created, intent) =>
  Number.isFinite(Date.parse(created)) &&
  Date.parse(created) >= Date.parse(intent) - 2000;

function projectName(value) {
  require(typeof value === 'string' &&
    /^[a-z0-9][a-z0-9_-]{0,127}$/.test(
      value,
    ), 'Invalid local Docker project name.');
  return value;
}
export function ordinaryMode() {
  require(process.env.STDU_ISOLATED_TEST !==
    '1', 'Ordinary operations cannot use the isolated smoke profile.');
  require(!/^stdu-shop-r1-002b-(?:host|compose)-/.test(
    currentProject(),
  ), 'Disposable smoke project namespace is reserved.');
  rejectComposeOverrides();
}
export function rejectComposeOverrides() {
  for (const key of [
    'COMPOSE_FILE',
    'COMPOSE_PROJECT_NAME',
    'COMPOSE_PROFILES',
    'COMPOSE_REMOVE_ORPHANS',
    'COMPOSE_COMPATIBILITY',
    'COMPOSE_ENV_FILES',
    'COMPOSE_PATH_SEPARATOR',
  ])
    require(!process.env[key], 'Conflicting Compose override: ' + key);
}
function pathEqual(left, right) {
  const normal = (p) =>
    process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
  return (
    typeof left === 'string' &&
    left.length > 0 &&
    isAbsolute(left) &&
    normal(left) === normal(right)
  );
}

export async function resolveDockerTarget(
  name = currentProject(),
  captureOptions = {},
) {
  const project = projectName(name);
  require(project ===
    projectName(
      currentProject(),
    ), 'Docker project changed during the operation.');
  const { context, endpoint } = await requireLocalDocker(captureOptions);
  // Pin the resolved local socket, not a mutable context-name lookup.
  const flags = ['--host', endpoint];
  const daemon = await dockerQuery(
    { flags },
    ['info', '--format', '{{.ID}}'],
    10000,
    captureOptions,
  );
  require(typeof context === 'string' &&
    context &&
    typeof endpoint === 'string' &&
    endpoint &&
    /^[A-Za-z0-9:-]+$/.test(
      daemon,
    ), 'Cannot identify the local Docker daemon.');
  return {
    context,
    endpoint,
    daemon,
    flags: [...flags],
    project,
    workdir: canonicalRoot(),
  };
}
export async function assertDockerTarget(target, captureOptions = {}) {
  const current = await resolveDockerTarget(target.project, captureOptions);
  require(equal(
    current,
    target,
  ), 'Docker daemon, context, endpoint, project or checkout changed; refusing mutation.');
}
export function dockerCommand(target, args, options = {}) {
  const env = { ...process.env };
  for (const key of [
    'DOCKER_CONTEXT',
    'DOCKER_HOST',
    'DOCKER_TLS',
    'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH',
  ])
    delete env[key];
  return run('docker', [...target.flags, ...args], { ...options, env });
}
export function dockerQuery(
  target,
  args,
  ms = 10000,
  { captureLimitBytes, signal = AbortSignal.timeout(ms) } = {},
) {
  return dockerCommand(target, args, {
    capture: true,
    signal,
    captureLimitBytes,
  });
}
export function pinnedCompose(target, args, options = {}, host = false) {
  const configured = composeArgs(host);
  require(configured[configured.indexOf('-p') + 1] ===
    target.project, 'Compose project changed during the operation.');
  return dockerCommand(target, [...configured, ...args], options);
}

const kinds = ['container', 'network', 'volume'];
function inventoryArgs(kind, filter) {
  const extra = filter ? ['--filter', `label=${filter}`] : [];
  if (kind === 'container')
    return [
      'ps',
      '-a',
      '--no-trunc',
      '--format',
      '{{.ID}}\t{{.Names}}',
      ...extra,
    ];
  if (kind === 'network')
    return [
      'network',
      'ls',
      '--no-trunc',
      '--format',
      '{{.ID}}\t{{.Name}}',
      ...extra,
    ];
  return ['volume', 'ls', '--format', '{{.Name}}\t{{.Name}}', ...extra];
}
async function readInventory(target, kind, filter) {
  const rows = list(await dockerQuery(target, inventoryArgs(kind, filter))).map(
    (line) => {
      const [id, name, ...other] = line.split('\t');
      require(id &&
        name &&
        !other.length &&
        (kind === 'volume' ||
          ID.test(id)), 'Unexpected Docker inventory response.');
      return { id, name };
    },
  );
  require(new Set(rows.map(({ id }) => id)).size ===
    rows.length, 'Ambiguous Docker resource inventory.');
  return sortRecords(rows);
}
async function inspect(target, kind, id) {
  let value;
  try {
    value = JSON.parse(await dockerQuery(target, [kind, 'inspect', id]));
  } catch {
    fail('Unable to verify exact Docker ' + kind + ' identity.');
  }
  require(Array.isArray(value) &&
    value.length === 1 &&
    value[0] &&
    typeof value[0] === 'object', 'Invalid Docker inspection result.');
  return value[0];
}
function expectedNames(project, kind, services = SERVICES) {
  if (kind === 'container')
    return new Set(services.map((service) => `${project}-${service}-1`));
  if (kind === 'network') return new Set([`${project}_backend`]);
  // Include known permanent names even for disposable runs: any collision is unsafe.
  return new Set(volumeKeys.map((key) => `${project}_${key}`));
}
function requiredLabels(detail, kind, target, smoke) {
  const labels = kind === 'container' ? detail.Config?.Labels : detail.Labels;
  require(labels &&
    labels[ownLabel] === target.project, 'Docker project label mismatch.');
  if (smoke)
    require(labels['com.stdu.task'] === 'R1-001' &&
      labels['com.stdu.run'] ===
        target.project, 'Disposable smoke ownership labels mismatch.');
  return labels;
}
function timestamp(value) {
  require(typeof value === 'string' &&
    Number.isFinite(
      Date.parse(value),
    ), 'Docker resource creation identity unavailable.');
  return value;
}
function volumeRecord(detail, row, target, smoke) {
  require(!smoke, 'Unexpected volume in disposable smoke project.');
  const labels = requiredLabels(detail, 'volume', target, smoke);
  const logical = labels['com.docker.compose.volume'];
  require(volumeKeys.includes(logical) &&
    row.name === `${target.project}_${logical}` &&
    detail.Name === row.name &&
    detail.Driver === 'local' &&
    detail.Scope === 'local' &&
    (!detail.Options || !Object.keys(detail.Options).length) &&
    typeof detail.Mountpoint === 'string' &&
    detail.Mountpoint, 'Unexpected permanent volume identity or driver.');
  return {
    name: row.name,
    logical,
    creation: timestamp(detail.CreatedAt),
    driver: detail.Driver,
    mountpoint: detail.Mountpoint,
    retention: 'PRESERVE_PERMANENT',
  };
}
function networkRecord(detail, row, target, smoke) {
  const labels = requiredLabels(detail, 'network', target, smoke);
  require(row.name === `${target.project}_backend` &&
    detail.Name === row.name &&
    detail.Id === row.id &&
    labels['com.docker.compose.network'] === 'backend' &&
    detail.Driver === 'bridge' &&
    detail.Scope === 'local', 'Unexpected Docker backend network.');
  return {
    name: row.name,
    id: row.id,
    creation: timestamp(detail.Created),
    driver: detail.Driver,
  };
}
function portRecords(detail, service) {
  const ports = [];
  const allowed = {
    postgres: '5432/tcp',
    redis: '6379/tcp',
    api: '3001/tcp',
    web: '3000/tcp',
  }[service];
  for (const [container, bindings] of Object.entries(
    detail.HostConfig?.PortBindings ?? {},
  )) {
    require(container === allowed &&
      Array.isArray(bindings) &&
      bindings.length === 1, 'Unexpected Docker published port.');
    for (const binding of bindings) {
      const port = Number(binding.HostPort);
      require(binding.HostIp === '127.0.0.1' &&
        Number.isSafeInteger(port) &&
        port >= 1 &&
        port <= 65535, 'Docker service is not bound to a known loopback port.');
      ports.push({ container, host: '127.0.0.1', port });
    }
  }
  return ports;
}
function containerRecord(detail, row, target, smoke, volumes, network) {
  const labels = requiredLabels(detail, 'container', target, smoke);
  const service = labels['com.docker.compose.service'];
  require(SERVICES.includes(service) &&
    row.name === `${target.project}-${service}-1` &&
    detail.Name === `/${row.name}` &&
    detail.Id === row.id &&
    IMAGE.test(detail.Image ?? ''), 'Unexpected Docker container identity.');
  require(pathEqual(
    labels['com.docker.compose.project.working_dir'],
    target.workdir,
  ) &&
    labels['com.docker.compose.container-number'] === '1' &&
    String(labels['com.docker.compose.oneoff']).toLowerCase() ===
      'false', 'Docker container is not the selected checkout/service.');
  const files = String(
    labels['com.docker.compose.project.config_files'] ?? '',
  ).split(',');
  const base = resolve(root, 'infra/compose/compose.yaml'),
    host = resolve(root, 'infra/compose/compose.host.yaml'),
    test = resolve(root, 'infra/compose/compose.test.yaml');
  const expectedFiles = smoke
    ? [base, test, host]
    : [base, ...(files.length === 2 ? [host] : [])];
  require(files.length === expectedFiles.length &&
    files.every((p, i) =>
      pathEqual(p, expectedFiles[i]),
    ), 'Docker container Compose files do not match the selected checkout.');
  const configHash = labels['com.docker.compose.config-hash'];
  require(typeof configHash === 'string' &&
    /^[0-9a-f]{64}$/.test(
      configHash,
    ), 'Docker container config identity unavailable.');
  require(detail.HostConfig?.Privileged === false &&
    detail.HostConfig.NetworkMode ===
      `${target.project}_backend`, 'Unexpected Docker container privilege/network.');
  const attached = detail.NetworkSettings?.Networks ?? {};
  require(Object.keys(attached).every((name) => name === network?.name) &&
    Object.values(attached).every(
      (info) => !info.NetworkID || info.NetworkID === network.id,
    ), 'Docker container attached to an unexpected network.');
  const expected = volumeMounts[service];
  const mounts = detail.Mounts ?? [];
  require(Array.isArray(mounts), 'Invalid Docker mount inventory.');
  let mountRecords = [];
  if (smoke) {
    require(!detail.HostConfig?.Binds
      ?.length, 'Disposable container has a bind declaration.');
    require(mounts.every(
      (m) => m.Type === 'tmpfs',
    ), 'Disposable container has a persistent or bind mount.');
    const declared = detail.HostConfig?.Mounts ?? [];
    require(Array.isArray(declared) &&
      declared.every(
        (m) => m.Type === 'tmpfs',
      ), 'Disposable container has a non-tmpfs mount declaration.');
    const destinations = new Set([
      ...mounts.map((m) => m.Destination),
      ...declared.map((m) => m.Target),
      ...Object.keys(detail.HostConfig?.Tmpfs ?? {}),
    ]);
    require(equal(
      [...destinations].sort(),
      expected ? [expected[1]] : [],
    ), 'Unexpected disposable tmpfs mount scope.');
    mountRecords = [...destinations].map((destination) => ({
      type: 'tmpfs',
      destination,
    }));
  } else {
    const declarations = detail.HostConfig?.Mounts ?? [];
    const binds = detail.HostConfig?.Binds ?? [];
    const volumeName = expected && `${target.project}_${expected[0]}`;
    require(Array.isArray(declarations) &&
      Array.isArray(binds) &&
      declarations.length + binds.length <= (expected ? 1 : 0) &&
      declarations.every(
        (m) =>
          m.Type === 'volume' &&
          m.Source === volumeName &&
          m.Target === expected[1] &&
          !m.ReadOnly &&
          !m.VolumeOptions?.DriverConfig &&
          !m.VolumeOptions?.Subpath,
      ) &&
      binds.every(
        (entry) =>
          entry === `${volumeName}:${expected[1]}:rw` ||
          entry === `${volumeName}:${expected[1]}`,
      ), 'Unexpected ordinary container mount declaration.');
    require(mounts.length === (expected ? 1 : 0) &&
      !Object.keys(detail.HostConfig?.Tmpfs ?? {})
        .length, 'Unexpected permanent container mount inventory.');
    if (expected) {
      const [logical, destination] = expected;
      const volume = volumes.find((v) => v.logical === logical),
        m = mounts[0];
      require(volume &&
        m.Type === 'volume' &&
        m.Name === volume.name &&
        m.Source === volume.mountpoint &&
        m.Destination === destination &&
        m.Driver === 'local' &&
        m.RW ===
          true, 'Docker container does not mount the recorded permanent volume.');
      mountRecords = [
        {
          type: 'volume',
          name: volume.name,
          source: volume.mountpoint,
          destination,
          driver: m.Driver,
          rw: true,
        },
      ];
    }
  }
  const state = detail.State;
  require(typeof state?.Running === 'boolean' &&
    typeof state?.Paused === 'boolean', 'Docker container state unavailable.');
  return {
    record: {
      name: row.name,
      id: row.id,
      service,
      creation: timestamp(detail.Created),
      imageId: detail.Image,
      workdir: target.workdir,
      configFiles: expectedFiles,
      configHash,
      mounts: mountRecords,
      ports: portRecords(detail, service),
    },
    state: { running: state.Running, paused: state.Paused },
  };
}

// Inspect only exact project labels and canonical expected names. Label/name
// disagreement (including unlabelled or foreign collisions) is a refusal.
// A stopped container can retain a volume or network reference even when it
// does not appear in the network's live endpoints. Query only these identity
// fields, not foreign Config.Env or application contents.
async function verifyForeignReferences(
  target,
  inventory,
  containers,
  volumes,
  network,
) {
  const foreign = inventory.filter(
    (row) => !containers.some((c) => c.id === row.id),
  );
  if (!volumes.length && !network) return;
  require(foreign.length <=
    512, 'Foreign container reference inventory exceeds safe inspection bound.');
  const format =
    '{{json .Id}}\t{{json .Mounts}}\t{{json .HostConfig.NetworkMode}}\t{{json .NetworkSettings.Networks}}';
  for (let offset = 0; offset < foreign.length; offset += 32) {
    const batch = foreign.slice(offset, offset + 32);
    const records = list(
      await dockerQuery(target, [
        'container',
        'inspect',
        '--format',
        format,
        ...batch.map((c) => c.id),
      ]),
    );
    require(records.length ===
      batch.length, 'Foreign Docker reference inspection incomplete.');
    const seen = new Set();
    for (const row of records) {
      let id, mounts, mode, attached;
      try {
        const parts = row.split('\t');
        require(parts.length === 4, 'Invalid Docker reference response.');
        [id, mounts, mode, attached] = parts.map((value) => JSON.parse(value));
      } catch {
        fail('Unable to verify foreign Docker volume/network references.');
      }
      require(batch.some((x) => x.id === id) &&
        !seen.has(id) &&
        (mounts === null || Array.isArray(mounts)) &&
        typeof mode === 'string' &&
        (attached === null ||
          (typeof attached === 'object' &&
            !Array.isArray(
              attached,
            ))), 'Invalid foreign Docker reference identity.');
      seen.add(id);
      require(!(mounts ?? []).some((mount) =>
        volumes.some(
          (volume) =>
            mount.Name === volume.name ||
            mount.Source === volume.mountpoint ||
            (typeof mount.Source === 'string' &&
              mount.Source.length > 0 &&
              (mount.Source.startsWith(`${volume.mountpoint}/`) ||
                (mount.Type === 'bind' &&
                  volume.mountpoint.startsWith(
                    `${mount.Source.replace(/\/$/, '')}/`,
                  )))),
        ),
      ), 'Foreign container references a recorded permanent Docker volume.');
      if (network) {
        require(mode !== network.name &&
          mode !== network.id &&
          !Object.entries(attached ?? {}).some(
            ([name, value]) =>
              name === network.name || value?.NetworkID === network.id,
          ) &&
          !containers.some(
            (c) =>
              mode === `container:${c.id}` ||
              mode === `container:${c.name}` ||
              (/^container:[0-9a-f]{12,64}$/.test(mode) &&
                c.id.startsWith(mode.slice(10))),
          ), 'Foreign container references the recorded Docker network.');
      }
    }
  }
}
export async function snapshotDockerTarget(
  target,
  { smoke = false, services = SERVICES } = {},
) {
  await assertDockerTarget(target);
  const inventory = {},
    candidates = {};
  for (const kind of kinds) {
    const all = await readInventory(target, kind);
    const tagged = await readInventory(
      target,
      kind,
      `${ownLabel}=${target.project}`,
    );
    const matching = all.filter((row) =>
      expectedNames(target.project, kind).has(row.name),
    );
    require(equal(tagged, matching) &&
      new Set(matching.map((row) => row.name)).size ===
        matching.length, 'Foreign, unlabelled or ambiguous Docker project resource; refusing mutation.');
    inventory[kind] = all;
    candidates[kind] = matching;
  }
  const volumes = [];
  for (const row of candidates.volume)
    volumes.push(
      volumeRecord(
        await inspect(target, 'volume', row.name),
        row,
        target,
        smoke,
      ),
    );
  require(candidates.network.length <= 1, 'Unexpected project network count.');
  const networkDetail = candidates.network.length
    ? await inspect(target, 'network', candidates.network[0].id)
    : null;
  const network = networkDetail
    ? networkRecord(networkDetail, candidates.network[0], target, smoke)
    : null;
  require(!candidates.container.length ||
    network, 'Project backend network missing.');
  const containers = [],
    states = {};
  for (const row of candidates.container) {
    const { record, state } = containerRecord(
      await inspect(target, 'container', row.id),
      row,
      target,
      smoke,
      volumes,
      network,
    );
    require(services.includes(
      record.service,
    ), 'Unexpected service in the selected Docker profile.');
    containers.push(record);
    states[record.service] = state;
  }
  if (networkDetail)
    require(Object.keys(networkDetail.Containers ?? {}).every((id) =>
      containers.some((record) => record.id === id),
    ), 'Foreign endpoint is attached to the project network.');
  await verifyForeignReferences(
    target,
    inventory.container,
    containers,
    volumes,
    network,
  );
  const expectedTags = new Set(
    ['api', 'web', 'ingestion'].map(
      (service) => `${target.project}-${service}:latest`,
    ),
  );
  const imageTags = list(
    await dockerQuery(target, [
      'image',
      'ls',
      '-a',
      '--no-trunc',
      '--format',
      '{{.ID}}\t{{.Repository}}:{{.Tag}}',
    ]),
  )
    .map((line) => line.split('\t'))
    .filter(([, name]) => expectedTags.has(name))
    .map(([id, name]) => ({ id, name }));
  require(imageTags.every((row) => IMAGE.test(row.id)) &&
    new Set(imageTags.map((x) => x.name)).size ===
      imageTags.length, 'Unexpected project image tag inventory.');
  await assertDockerTarget(target);
  return {
    target,
    resources: {
      containers: sortRecords(containers),
      volumes: sortRecords(volumes),
      networks: network ? [network] : [],
    },
    states,
    inventory,
    imageTags: sortRecords(imageTags),
  };
}
export const emptyResources = (resources) =>
  Object.values(resources).every((items) => items.length === 0);
// Only query the known local PostgreSQL container. The DB slice owns this
// read-only origin oracle; no DSN/password enters the receipt or Docker argv.
export async function inspectTargetPostgres(snapshot) {
  const postgres = snapshot.resources.containers.find(
    (c) => c.service === 'postgres',
  );
  if (
    !postgres ||
    !snapshot.states.postgres?.running ||
    snapshot.states.postgres.paused
  )
    return null;
  await assertDockerTarget(snapshot.target);
  const { inspectPostgresOrigin, stableIdentity } =
    await import('../apps/api/scripts/postgres-control.mjs');
  const facts = await inspectPostgresOrigin({
    target: snapshot.target,
    containerId: postgres.id,
    database: process.env.POSTGRES_DB,
    user: process.env.POSTGRES_USER,
  });
  await assertDockerTarget(snapshot.target);
  return stableIdentity(facts);
}
export function requireSamePostgres(expected, actual) {
  require(expected &&
    actual &&
    equal(
      expected,
      actual,
    ), 'The recorded PostgreSQL cluster/database/schema origin changed; no operation authorized.');
}
export function requireSameResources(before, after) {
  require(equal(
    before,
    after,
  ), 'Docker container, mount, volume or network identity differs from the confirmed receipt.');
}
export function requireForeignPreserved(baseline, after, owned) {
  for (const kind of kinds) {
    const key = kind + 's';
    const recorded = baseline[kind].filter(
      (row) => !owned[key]?.some((x) => (x.id ?? x.name) === row.id),
    );
    require(recorded.every((row) =>
      after[kind].some((x) => x.id === row.id && x.name === row.name),
    ), 'Pre-existing foreign Docker resource identity changed.');
  }
}

function checkedDirectory(path, create = false) {
  if (create) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  const info = lstatSync(path);
  require(info.isDirectory() &&
    !info.isSymbolicLink() &&
    pathEqual(realpathSync(path), path), 'Unsafe Docker receipt directory.');
}
export function existingReceiptDirectory(...parts) {
  let path = canonicalRoot();
  for (const part of ['.local', ...parts]) {
    require(/^[.a-zA-Z0-9_-]+$/.test(part) &&
      part !== '.' &&
      part !== '..', 'Invalid receipt path component.');
    path = resolve(path, part);
    checkedDirectory(path, false);
  }
  return path;
}
export function privateReceiptDirectory(...parts) {
  let path = canonicalRoot();
  for (const part of ['.local', ...parts]) {
    require(/^[.a-zA-Z0-9_-]+$/.test(part) &&
      part !== '.' &&
      part !== '..', 'Invalid receipt path component.');
    path = resolve(path, part);
    checkedDirectory(path, true);
  }
  return path;
}
export function durableReceipt(path, value) {
  if (pathPresent(path)) {
    const old = lstatSync(path);
    require(old.isFile() &&
      !old.isSymbolicLink(), 'Unsafe Docker receipt file.');
  }
  const pending = `${path}.pending-${randomUUID()}`;
  let fd;
  try {
    fd = openSync(pending, 'wx', 0o600);
    writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(pending, path);
    // POSIX directory sync commits the rename. Windows does not allow opening
    // a directory with Node's file handle; file sync+atomic rename still apply.
    if (process.platform !== 'win32') {
      const dir = openSync(resolve(path, '..'), 'r');
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (pathPresent(pending)) unlinkSync(pending);
  }
}
export function readPrivateReceipt(path) {
  const info = lstatSync(path);
  require(info.isFile() &&
    !info.isSymbolicLink() &&
    (process.platform === 'win32' || (info.mode & 0o077) === 0) &&
    info.size <= 2 * 1024 * 1024, 'Unsafe Docker receipt file.');
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd);
    require(opened.isFile() &&
      opened.dev === info.dev &&
      opened.ino === info.ino &&
      opened.size <= 2 * 1024 * 1024, 'Docker receipt was replaced.');
    const value = JSON.parse(readFileSync(fd, 'utf8'));
    const current = lstatSync(path);
    require(current.isFile() &&
      !current.isSymbolicLink() &&
      current.dev === info.dev &&
      current.ino === info.ino, 'Docker receipt was replaced.');
    return value;
  } catch {
    fail('Invalid Docker receipt; retain resources for reconciliation.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function receiptDir(target) {
  return privateReceiptDirectory('docker-targets', target.project);
}
function receiptPath(dir) {
  return resolve(dir, 'receipt.json');
}
const heldLocks = new Map();
function sameLock(actual, expected) {
  return (
    actual.isDirectory() &&
    !actual.isSymbolicLink() &&
    actual.dev === expected.dev &&
    actual.ino === expected.ino
  );
}
function assertNoForeignOperation(lock) {
  const own = heldLocks.get(lock);
  if (own)
    require(pathPresent(lock) &&
      sameLock(
        lstatSync(lock),
        own,
      ), 'Docker operation lock identity changed.');
  else
    require(!pathPresent(
      lock,
    ), 'Docker target operation is in progress or uncertain.');
}
// Resolve from the OS account, never the caller's HOME override. All ordinary
// checkouts for this account share one lock per actual daemon/project.
function globalLockPath(target, create) {
  const account = userInfo();
  const home = account.homedir;
  require(typeof home === 'string' &&
    isAbsolute(
      home,
    ), 'OS account home unavailable for the Docker target lock.');
  checkedDirectory(home, false);
  const base = resolve(home, '.stdu-shop-operator-locks');
  checkedDirectory(base, create);
  if (create) syncParent(base);
  const owner = lstatSync(base);
  require(process.platform === 'win32' ||
    (owner.uid === account.uid &&
      (owner.mode & 0o077) ===
        0), 'Shared Docker target lock directory is not private to this OS account.');
  const key = createHash('sha256')
    .update(stable({ daemon: target.daemon, project: target.project }))
    .digest('hex');
  return resolve(base, `${key}.lock`);
}
function syncParent(path) {
  if (process.platform === 'win32') return;
  const fd = openSync(resolve(path, '..'), 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
async function withOrdinaryLocks(target, dir, operation) {
  return withTargetLock(globalLockPath(target, true), () =>
    withTargetLock(resolve(dir, 'operation-lock'), operation),
  );
}
function uncertainLock(error, previous) {
  const code =
    previous?.code === 'M1_DB_CLEANUP_UNCONFIRMED'
      ? previous.code
      : 'M1_DOCKER_OPERATION_UNCERTAIN';
  return Object.assign(
    new Error(
      'Docker operation lock identity or finalization uncertain; retain all resources and reconcile.',
      { cause: error },
    ),
    { code },
  );
}
function finishLock(lock, identity, release, previous) {
  heldLocks.delete(lock);
  try {
    const actual = lstatSync(lock);
    require(sameLock(
      actual,
      identity,
    ), 'Docker operation lock identity changed.');
    if (release) {
      rmdirSync(lock);
      syncParent(lock);
    }
  } catch (error) {
    // Never delete a replacement or mask uncertainty with a generic error:
    // the outer global lock must remain held if this checkout lock is unclear.
    throw uncertainLock(error, previous);
  }
}
async function withTargetLock(lock, operation) {
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (e) {
    if (e.code === 'EEXIST')
      fail(
        'Docker operation lock exists; inspect retained intent, do not auto-recover.',
      );
    throw e;
  }
  let identity;
  try {
    identity = lstatSync(lock);
    syncParent(lock);
  } catch (error) {
    // mkdir already succeeded. Do not silently release any outer lock.
    throw uncertainLock(error);
  }
  heldLocks.set(lock, identity);
  let release = true,
    previous;
  try {
    return await operation();
  } catch (error) {
    previous = error;
    if (
      ['M1_DB_CLEANUP_UNCONFIRMED', 'M1_DOCKER_OPERATION_UNCERTAIN'].includes(
        error?.code,
      )
    )
      release = false;
    throw error;
  } finally {
    finishLock(lock, identity, release, previous);
  }
}
function confirmedReceipt(path, target, snapshot) {
  const receipt = readPrivateReceipt(path);
  require(receipt.version === 1 &&
    receipt.phase === 'CONFIRMED' &&
    equal(
      receipt.target,
      target,
    ), 'Docker target is unconfirmed or belongs to a different installation.');
  requireSameResources(receipt.resources, snapshot.resources);
  require(equal(
    receipt.imageTags,
    snapshot.imageTags,
  ), 'Docker project image tag differs from the confirmed receipt.');
  return receipt;
}
export async function verifyOrdinaryTarget() {
  ordinaryMode();
  const target = await resolveDockerTarget();
  const dir = existingReceiptDirectory('docker-targets', target.project);
  assertNoForeignOperation(globalLockPath(target, false));
  assertNoForeignOperation(resolve(dir, 'operation-lock'));
  const snapshot = await snapshotDockerTarget(target);
  require(pathPresent(
    receiptPath(dir),
  ), 'Ordinary Docker target has no confirmed receipt.');
  const receipt = confirmedReceipt(receiptPath(dir), target, snapshot);
  requireSamePostgres(
    receipt.postgresIdentity,
    await inspectTargetPostgres(snapshot),
  );
  const current = await snapshotDockerTarget(target);
  requireSameSnapshot(snapshot, current);
  require(equal(
    receipt,
    confirmedReceipt(receiptPath(dir), target, current),
  ), 'Docker target receipt changed during verification.');
  assertNoForeignOperation(globalLockPath(target, false));
  assertNoForeignOperation(resolve(dir, 'operation-lock'));
  return { ...current, postgresIdentity: receipt.postgresIdentity };
}
export async function withVerifiedOrdinaryTarget(operation) {
  ordinaryMode();
  const target = await resolveDockerTarget();
  const dir = existingReceiptDirectory('docker-targets', target.project);
  return withOrdinaryLocks(target, dir, async () => {
    const verified = await verifyOrdinaryTarget();
    require(equal(
      verified.target,
      target,
    ), 'Docker target changed before database operation.');
    return operation(verified);
  });
}
function requireSameSnapshot(before, after) {
  requireSameResources(before.resources, after.resources);
  require(equal(before.states, after.states) &&
    equal(
      before.imageTags,
      after.imageTags,
    ), 'Docker service state or image tag changed during verification.');
}
function fingerprint(snapshot) {
  return createHash('sha256')
    .update(
      stable({
        target: snapshot.target,
        resources: snapshot.resources,
        imageTags: snapshot.imageTags,
        postgresIdentity: snapshot.postgresIdentity ?? null,
      }),
    )
    .digest('hex');
}
export async function inspectOrdinaryTarget() {
  ordinaryMode();
  const target = await resolveDockerTarget();
  const snapshot = await snapshotDockerTarget(target);
  const postgresIdentity = await inspectTargetPostgres(snapshot);
  const current = await snapshotDockerTarget(target);
  requireSameSnapshot(snapshot, current);
  return {
    target,
    resources: snapshot.resources,
    imageTags: snapshot.imageTags,
    postgresIdentity,
    fingerprint: fingerprint({ ...snapshot, postgresIdentity }),
  };
}
export async function bindOrdinaryTarget(digest) {
  ordinaryMode();
  require(/^[0-9a-f]{64}$/.test(
    digest ?? '',
  ), 'Provide the exact target-inspect fingerprint.');
  const target = await resolveDockerTarget(),
    dir = receiptDir(target),
    path = receiptPath(dir);
  return withOrdinaryLocks(target, dir, async () => {
    require(!pathPresent(
      path,
    ), 'An ordinary receipt already exists; do not adopt an uncertain or replaced target.');
    const snapshot = await snapshotDockerTarget(target);
    require(snapshot.resources.containers.some(
      (c) => c.service === 'postgres',
    ) &&
      snapshot.resources.containers.some(
        (c) => c.service === 'redis',
      ), 'Existing local dependencies must have independently identifiable containers; name-only volume adoption is forbidden.');
    const postgresIdentity = await inspectTargetPostgres(snapshot);
    require(fingerprint({ ...snapshot, postgresIdentity }) ===
      digest, 'The inspected local Docker target changed; no binding created.');
    const current = await snapshotDockerTarget(target);
    requireSameSnapshot(snapshot, current);
    durableReceipt(path, {
      version: 1,
      phase: 'CONFIRMED',
      target,
      resources: snapshot.resources,
      imageTags: snapshot.imageTags,
      postgresIdentity,
      at: new Date().toISOString(),
      enrollment: 'EXPLICIT_PRESERVE_START_STOP_ONLY',
    });
  });
}
function configuredPort(name) {
  const value = Number(process.env[name]);
  require(Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535, 'Invalid local published port configuration.');
  return value;
}
function ownRunningPort(snapshot, service, port) {
  return (
    snapshot.states[service]?.running &&
    snapshot.resources.containers
      .find((c) => c.service === service)
      ?.ports.some((p) => p.port === port)
  );
}
export async function checkOrdinaryUpPorts(snapshot, host = false) {
  ordinaryMode();
  const ports = host
    ? [
        ['postgres', configuredPort('POSTGRES_HOST_PORT')],
        ['redis', configuredPort('REDIS_HOST_PORT')],
      ]
    : [
        ['web', 3000],
        ['api', 3001],
      ];
  for (const [service, port] of ports)
    if (!ownRunningPort(snapshot, service, port)) await requireFreePort(port);
}
function checkUpResult(before, after, selected, intent, host) {
  for (const prior of before.resources.volumes)
    require(after.resources.volumes.some((v) =>
      equal(v, prior),
    ), 'Permanent Docker volume identity changed; retain all resources.');
  for (const prior of before.resources.networks)
    require(after.resources.networks.some((v) =>
      equal(v, prior),
    ), 'Docker network identity changed.');
  for (const prior of before.resources.containers) {
    const next = after.resources.containers.find(
      (c) => c.service === prior.service,
    );
    require(next, 'Previously recorded Docker container disappeared.');
    if (!equal(prior, next))
      require(selected.includes(prior.service) &&
        prior.id !== next.id &&
        atLeast(next.creation, intent) &&
        !after.inventory.container.some(
          (x) => x.id === prior.id,
        ), 'Unexpected Docker container replacement.');
  }
  for (const next of after.resources.containers)
    if (!before.resources.containers.some((c) => c.service === next.service))
      require(selected.includes(next.service) &&
        atLeast(
          next.creation,
          intent,
        ), 'Unrecorded Docker container appeared outside successful operation.');
  for (const kind of ['volumes', 'networks'])
    for (const next of after.resources[kind])
      if (!before.resources[kind].some((x) => x.name === next.name))
        require(atLeast(
          next.creation,
          intent,
        ), 'Unrecorded Docker resource predates successful creation.');
  for (const service of selected) {
    const record = after.resources.containers.find(
      (c) => c.service === service,
    );
    require(record &&
      after.states[service]?.running &&
      !after.states[service]
        ?.paused, 'Requested Docker service did not start.');
    const expected = host
      ? service === 'postgres'
        ? configuredPort('POSTGRES_HOST_PORT')
        : configuredPort('REDIS_HOST_PORT')
      : ({ web: 3000, api: 3001 }[service] ?? null);
    require(equal(
      record.ports.map((p) => p.port),
      expected === null ? [] : [expected],
    ), 'Started service published ports differ from selected local profile.');
  }
}

export async function operateOrdinaryTarget(operation) {
  ordinaryMode();
  require(['infra-up', 'compose-up', 'infra-stop', 'compose-stop'].includes(
    operation,
  ), 'Unknown ordinary Docker operation.');
  const target = await resolveDockerTarget(),
    dir = receiptDir(target),
    path = receiptPath(dir);
  return withOrdinaryLocks(target, dir, async () => {
    const controller = new AbortController();
    const interrupt = () =>
      controller.abort(
        new Error(
          'Ordinary Docker operation interrupted; preserve uncertain receipt.',
        ),
      );
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      const before = await snapshotDockerTarget(target);
      const prior = pathPresent(path)
        ? confirmedReceipt(path, target, before)
        : null;
      require(prior ||
        (emptyResources(before.resources) &&
          before.imageTags.length ===
            0), 'Existing Docker project is not bound to a verified local receipt. Inspect then explicitly bind the intended installation.');
      const liveBefore = await inspectTargetPostgres(before);
      if (liveBefore && prior?.postgresIdentity)
        requireSamePostgres(prior.postgresIdentity, liveBefore);
      // Only explicit legacy enrollment may temporarily lack a baseline when
      // PostgreSQL was stopped during binding. Never fabricate it from a DSN.
      if (prior && !prior.postgresIdentity)
        require(prior.enrollment ===
          'EXPLICIT_PRESERVE_START_STOP_ONLY', 'Ordinary receipt lacks the recorded PostgreSQL origin.');
      const up = operation.endsWith('-up'),
        host = operation === 'infra-up';
      let postgresIdentity =
        prior?.postgresIdentity ?? (up ? liveBefore : null);
      const selected = operation.startsWith('infra-')
        ? dependencyServices
        : SERVICES;
      if (!up && emptyResources(before.resources)) return;
      if (host)
        require(!['web', 'api', 'ingestion'].some(
          (s) => before.states[s]?.running,
        ), 'Full Compose apps are running. Run pnpm compose:stop before host development.');
      if (up) await checkOrdinaryUpPorts(before, host);
      const at = new Date().toISOString();
      const pending = {
        version: 1,
        phase: 'PENDING',
        target,
        resources: before.resources,
        imageTags: before.imageTags,
        postgresIdentity,
        at,
        operation,
        retention: 'PRESERVE_ALL_PERMANENT_VOLUMES',
      };
      controller.signal.throwIfAborted();
      try {
        durableReceipt(path, pending);
        const immediate = await snapshotDockerTarget(target);
        requireSameResources(before.resources, immediate.resources);
        require(equal(before.states, immediate.states) &&
          equal(
            before.imageTags,
            immediate.imageTags,
          ), 'Docker service state or image tag changed during preflight.');
        if (
          postgresIdentity &&
          immediate.states.postgres?.running &&
          !immediate.states.postgres.paused
        )
          requireSamePostgres(
            postgresIdentity,
            await inspectTargetPostgres(immediate),
          );
        const dispatch = await snapshotDockerTarget(target);
        requireSameResources(immediate.resources, dispatch.resources);
        require(equal(immediate.states, dispatch.states) &&
          equal(
            immediate.imageTags,
            dispatch.imageTags,
          ), 'Docker service state or image tag changed during preflight.');
        controller.signal.throwIfAborted();
        if (up) {
          await pinnedCompose(
            target,
            host
              ? ['up', '-d', '--wait', '--wait-timeout', '90', ...selected]
              : ['up', '-d', '--build', '--wait', '--wait-timeout', '180'],
            {
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(host ? 180000 : 900000),
              ]),
            },
            host,
          );
        } else {
          const active = immediate.resources.containers.filter(
            (c) =>
              selected.includes(c.service) &&
              immediate.states[c.service]?.running,
          );
          if (active.length)
            await dockerCommand(
              target,
              ['stop', '--timeout', '10', ...active.map((c) => c.id)],
              {
                signal: AbortSignal.any([
                  controller.signal,
                  AbortSignal.timeout(90000),
                ]),
              },
            );
        }
        controller.signal.throwIfAborted();
        const after = await snapshotDockerTarget(target);
        if (!up || host)
          require(equal(
            before.imageTags,
            after.imageTags,
          ), 'Unexpected Docker project image tag change.');
        if (up) checkUpResult(before, after, selected, at, host);
        else {
          requireSameResources(before.resources, after.resources);
          require(!selected.some(
            (s) => after.states[s]?.running,
          ), 'Requested Docker service did not stop.');
        }
        const liveAfter = await inspectTargetPostgres(after);
        if (up) {
          require(liveAfter, 'Started PostgreSQL origin could not be verified.');
          if (postgresIdentity)
            requireSamePostgres(postgresIdentity, liveAfter);
          else postgresIdentity = liveAfter;
        } else if (liveAfter && postgresIdentity)
          requireSamePostgres(postgresIdentity, liveAfter);
        const final = await snapshotDockerTarget(target);
        requireSameSnapshot(after, final);
        controller.signal.throwIfAborted();
        durableReceipt(path, {
          version: 1,
          phase: 'CONFIRMED',
          target,
          resources: after.resources,
          imageTags: after.imageTags,
          postgresIdentity,
          at: new Date().toISOString(),
          lastOperation: operation,
          enrollment: prior?.enrollment ?? 'FRESH_OWNED_CREATION',
          retention: 'PRESERVE_ALL_PERMANENT_VOLUMES',
        });
      } catch (error) {
        let observed = 'UNAVAILABLE';
        try {
          observed = (await snapshotDockerTarget(target)).resources;
        } catch {
          /* No adoption after uncertainty. */
        }
        let detail =
          error instanceof Error ? error.message : 'Docker operation failed.';
        try {
          durableReceipt(path, { ...pending, phase: 'UNCERTAIN', observed });
        } catch {
          detail =
            'Docker operation receipt uncertain; retain all resources and locks.';
        }
        throw Object.assign(new Error(detail, { cause: error }), {
          code: 'M1_DOCKER_OPERATION_UNCERTAIN',
        });
      }
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  });
}
