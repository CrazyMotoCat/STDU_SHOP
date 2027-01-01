// Deterministic CLI double for the local operator/smoke tests. This process
// never invokes Docker or any network service; it only edits a synthetic JSON
// inventory supplied by its test parent.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const file = fileURLToPath(
  new URL('../synthetic-docker.json', import.meta.url),
);
const state = JSON.parse(readFileSync(file, 'utf8'));
let args = process.argv.slice(2);
const write = () => writeFileSync(file, JSON.stringify(state));
const exit = (output = '', code = 0) => {
  write();
  if (output) console.log(output);
  process.exit(code);
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
const id = () => hash(`synthetic-identity-${++state.counter}`);
const image = (name) => 'sha256:' + hash('image-' + name);
const now = () => new Date().toISOString();
const emit = (event) => state.events.push(event);
if (args[0] === '--context' || args[0] === '--host') {
  const [flag, value] = args;
  args = args.slice(2);
  if (
    (flag === '--context' && value !== state.context) ||
    (flag === '--host' && value !== state.endpoint)
  )
    exit('', 1);
}
const [command, sub] = args;
if (command === 'context')
  exit(sub === 'show' ? state.context : state.endpoint);
if (command === 'info') exit(state.daemon);
const labelFilter = args.includes('--filter')
  ? args[args.indexOf('--filter') + 1].slice(6).split('=')
  : null;
const filt = (rows, labels) =>
  !labelFilter
    ? rows
    : rows.filter((row) => labels(row)?.[labelFilter[0]] === labelFilter[1]);
if (command === 'ps')
  exit(
    filt(state.containers, (row) => row.Config.Labels)
      .map((row) => `${row.Id}\t${row.Name.slice(1)}`)
      .join('\n'),
  );
if (command === 'network' && sub === 'ls')
  exit(
    filt(state.networks, (row) => row.Labels)
      .map((row) => `${row.Id}\t${row.Name}`)
      .join('\n'),
  );
if (command === 'volume' && sub === 'ls')
  exit(
    filt(state.volumes, (row) => row.Labels)
      .map((row) => `${row.Name}\t${row.Name}`)
      .join('\n'),
  );
if (command === 'image' && sub === 'ls') {
  const rows = filt(state.images, (row) => row.Labels);
  exit(
    rows
      .map(
        (row) =>
          `${row.Id}${args.includes('{{.ID}} {{.Repository}}:{{.Tag}}') ? ' ' : '\t'}${row.Name}`,
      )
      .join('\n'),
  );
}
if (command === 'container' && sub === 'inspect' && args[2] === '--format') {
  const rows = args
    .slice(4)
    .map((id) => state.containers.find((row) => row.Id === id));
  if (rows.some((row) => !row)) exit('', 1);
  exit(
    rows
      .map((row) =>
        [
          row.Id,
          row.Mounts ?? null,
          row.HostConfig?.NetworkMode ?? '',
          row.NetworkSettings?.Networks ?? null,
        ]
          .map((value) => JSON.stringify(value))
          .join('\t'),
      )
      .join('\n'),
  );
}
if (['container', 'network', 'volume'].includes(command) && sub === 'inspect') {
  const row = state[command + 's'].find(
    (row) => (row.Id ?? row.Name) === args[2],
  );
  exit(row ? JSON.stringify([row]) : '', row ? 0 : 1);
}
if (command === 'inspect' && sub === '--format') {
  const rows = args
    .slice(3)
    .map((identity) => state.containers.find((row) => row.Id === identity));
  if (rows.some((row) => !row)) exit('', 1);
  exit(
    rows
      .map(
        (row) =>
          `${row.Config.Labels['com.docker.compose.service']} ${row.State.Running ? 'healthy' : 'created'}`,
      )
      .join('\n'),
  );
}
const projectLabel = 'com.docker.compose.project';
const mounts = {
  postgres: ['postgres-data', '/var/lib/postgresql'],
  redis: ['redis-data', '/data'],
  api: ['private-files', '/data/files'],
};
const servicePorts = {
  postgres: ['5432/tcp', 'POSTGRES_HOST_PORT'],
  redis: ['6379/tcp', 'REDIS_HOST_PORT'],
  api: ['3001/tcp', 'STDU_SMOKE_API_PORT'],
  web: ['3000/tcp', 'STDU_SMOKE_WEB_PORT'],
};
function refreshNetwork() {
  for (const net of state.networks)
    net.Containers = Object.fromEntries(
      state.containers
        .filter((c) => c.HostConfig.NetworkMode === net.Name)
        .map((c) => [c.Id, { Name: c.Name.slice(1) }]),
    );
}
function create(project, services, files, workdir, smoke, running) {
  const labels = {
    [projectLabel]: project,
    ...(smoke ? { 'com.stdu.task': 'R1-001', 'com.stdu.run': project } : {}),
  };
  let net = state.networks.find((x) => x.Name === project + '_backend');
  if (!net) {
    net = {
      Name: project + '_backend',
      Id: id(),
      Created: now(),
      Driver: 'bridge',
      Scope: 'local',
      Labels: { ...labels, 'com.docker.compose.network': 'backend' },
      Containers: {},
    };
    state.networks.push(net);
  }
  for (const service of services) {
    const logical = mounts[service],
      name = `${project}-${service}-1`,
      host = files.some((x) => x.endsWith('compose.host.yaml'));
    const old = state.containers.find((x) => x.Name === '/' + name);
    if (
      old &&
      old.Config.Labels['com.docker.compose.project.config_files'] ===
        files.join(',')
    ) {
      old.State.Running = running;
      continue;
    }
    if (old) state.containers = state.containers.filter((x) => x.Id !== old.Id);
    let mounted = [],
      declared = [];
    if (logical && !smoke) {
      const [key, dest] = logical,
        volumeName = `${project}_${key}`;
      let volume = state.volumes.find((x) => x.Name === volumeName);
      if (!volume) {
        volume = {
          Name: volumeName,
          CreatedAt: now(),
          Driver: 'local',
          Scope: 'local',
          Mountpoint: `/synthetic/volumes/${volumeName}`,
          Options: null,
          Labels: { ...labels, 'com.docker.compose.volume': key },
        };
        state.volumes.push(volume);
      }
      mounted = [
        {
          Type: 'volume',
          Name: volumeName,
          Source: volume.Mountpoint,
          Destination: dest,
          Driver: 'local',
          RW: true,
        },
      ];
      declared = [{ Type: 'volume', Source: volumeName, Target: dest }];
    } else if (logical) {
      declared = [{ Type: 'tmpfs', Target: logical[1] }];
    }
    const port = servicePorts[service],
      bindings = {};
    if (port && (!['postgres', 'redis'].includes(service) || host)) {
      const value =
        process.env[port[1]] ??
        (service === 'web' ? '3000' : service === 'api' ? '3001' : '');
      bindings[port[0]] = [{ HostIp: '127.0.0.1', HostPort: String(value) }];
    }
    const built = ['api', 'web', 'ingestion'].includes(service),
      imageName = built ? `${project}-${service}:latest` : service + ':fixture';
    if (built && !state.images.some((x) => x.Name === imageName))
      state.images.push({
        Name: imageName,
        Id: image(imageName),
        Labels: smoke ? labels : {},
      });
    state.containers.push({
      Name: '/' + name,
      Id: id(),
      Created: now(),
      Image: image(imageName),
      Config: {
        Labels: {
          ...labels,
          'com.docker.compose.service': service,
          'com.docker.compose.project.working_dir': workdir,
          'com.docker.compose.project.config_files': files.join(','),
          'com.docker.compose.container-number': '1',
          'com.docker.compose.oneoff': 'False',
          'com.docker.compose.config-hash': hash(service + files.join(',')),
        },
        Env: ['SECRET=synthetic-fixture-never-log'],
      },
      HostConfig: {
        Privileged: false,
        NetworkMode: net.Name,
        Mounts: declared,
        PortBindings: bindings,
        Tmpfs: {},
      },
      NetworkSettings: { Networks: { [net.Name]: { NetworkID: net.Id } } },
      Mounts: mounted,
      State: { Running: running, Paused: false },
    });
  }
  refreshNetwork();
}
if (command === 'compose') {
  const ix = args.indexOf('-p'),
    project = args[ix + 1],
    workdir = args[args.indexOf('--project-directory') + 1],
    files = args.flatMap((v, i) => (v === '-f' ? [args[i + 1]] : []));
  const smoke = files.some((path) => path.endsWith('compose.test.yaml'));
  if (args.includes('ps')) exit('');
  const verb = args.includes('up')
    ? 'up'
    : args.includes('create')
      ? 'create'
      : null;
  if (!verb) exit('', 1);
  const services = ['postgres', 'redis', 'api', 'web', 'ingestion'].filter(
    (s) => args.slice(args.indexOf(verb) + 1).includes(s),
  );
  if (state.holdCreate) {
    const marker = `${file}.hold-entered`,
      release = `${file}.hold-release`;
    writeFileSync(marker, 'held');
    const deadline = Date.now() + 20000;
    while (!existsSync(release) && Date.now() < deadline) await delay(25);
    if (!existsSync(release)) exit('', 1);
  }
  emit({ command: 'compose-' + verb, project });
  create(
    project,
    services.length
      ? services
      : ['postgres', 'redis', 'api', 'web', 'ingestion'],
    files,
    workdir,
    smoke,
    verb === 'up',
  );
  if (state.failCreation) exit('', 1);
  exit();
}
if (command === 'exec') {
  const identity = args[1];
  if (!state.containers.some((c) => c.Id === identity)) exit('', 1);
  if (args.includes('psql')) exit(JSON.stringify(state.postgresIdentity));
  exit(JSON.stringify({ code: 200, body: { status: 'ready' } }));
}
if (['start', 'pause', 'unpause', 'stop', 'rm'].includes(command)) {
  const targets = args.slice(
    command === 'stop' && args[1] === '--timeout' ? 3 : 1,
  );
  if (targets.some((id) => !state.containers.some((c) => c.Id === id)))
    exit('', 1);
  emit({ command, targets });
  if (state.failStop && command === 'stop') exit('', 1);
  for (const identity of targets) {
    const c = state.containers.find((row) => row.Id === identity);
    if (command === 'rm') {
      state.containers = state.containers.filter((row) => row !== c);
    } else if (command === 'stop') {
      c.State.Running = false;
      c.State.Paused = false;
    } else if (command === 'start') c.State.Running = true;
    else c.State.Paused = command === 'pause';
  }
  refreshNetwork();
  exit();
}
if (command === 'network' && sub === 'rm') {
  const net = state.networks.find((n) => n.Id === args[2]);
  if (!net || Object.keys(net.Containers).length) exit('', 1);
  emit({ command: 'network-rm', targets: [net.Id] });
  state.networks = state.networks.filter((n) => n !== net);
  exit();
}
// Deliberately no volume/image deletion or fallback to an actual CLI.
exit('', 2);
