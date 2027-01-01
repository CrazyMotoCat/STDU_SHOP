import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
  rmSync,
  chmodSync,
  existsSync,
  lstatSync,
  rmdirSync,
  realpathSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID, createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../', import.meta.url));
const fixtures = [];
const ownedLockPaths = new Set();
let preserveSynthetic = false;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const pgOrigin = {
  systemId: '1234567890123456789',
  databaseOid: '16384',
  database: 'stdu',
  owner: 'stdu',
  user: 'stdu',
  sessionUser: 'stdu',
  publicOid: '2200',
  publicOwner: 'pg_database_owner',
  schemas: ['public'],
  started: '1800000000.000000',
  primary: true,
  major: 18,
};
function fixture(smoke = false) {
  const root = mkdtempSync(join(tmpdir(), 'stdu-docker-cli-fixture-'));
  fixtures.push(root);
  const project = smoke
    ? `stdu-shop-r1-002b-host-${randomUUID()}`
    : `stdu-shop-fixture-${randomUUID()}`;
  for (const name of [
    'scripts/ops.mjs',
    'scripts/docker-target.mjs',
    'scripts/smoke-project.mjs',
    'scripts/lib.mjs',
    'scripts/host-apps.mjs',
    'scripts/process-lifecycle.mjs',
    'apps/api/scripts/postgres-control.mjs',
    'toolchain.json',
    'infra/compose/compose.yaml',
    'infra/compose/compose.host.yaml',
    'infra/compose/compose.test.yaml',
  ]) {
    const dest = join(root, name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(repo, name), dest);
  }
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  const dir = join(root, 'fake-bin');
  mkdirSync(dir);
  const cli = join(dir, 'docker');
  writeFileSync(
    cli,
    '#!/usr/bin/env node\n' +
      readFileSync(
        join(repo, 'scripts/fixtures/docker-target-cli.mjs'),
        'utf8',
      ),
  );
  chmodSync(cli, 0o700);
  const envFile = `APP_ENV=development\nPOSTGRES_USER=stdu\nPOSTGRES_DB=stdu\nPOSTGRES_HOST_PORT=15432\nREDIS_HOST_PORT=16379\nPOSTGRES_PASSWORD=fixture-pg\nREDIS_PASSWORD=fixture-redis\nDATABASE_URL=fixture\nMIGRATION_DATABASE_URL=fixture\nSTAFF_DATABASE_URL=fixture\nSTAFF_COMPOSE_DATABASE_URL=fixture\nREDIS_URL=fixture\nSTDU_RUNTIME_PASSWORD=fixture\nSESSION_HMAC_KEY=fixture\nRATE_LIMIT_KEY=fixture\nSTAFF_ORIGINS=http://127.0.0.1:3000\nCOOKIE_PROFILE=loopback\nAPI_INTERNAL_URL=http://127.0.0.1:3001\n`;
  writeFileSync(join(root, '.env.local'), envFile);
  const statePath = join(root, 'synthetic-docker.json');
  const foreign = {
    containers: [
      {
        Id: hash('foreign-container'),
        Name: '/foreign-db',
        Config: { Labels: { 'com.docker.compose.project': 'foreign' } },
        HostConfig: { NetworkMode: 'foreign_backend' },
        State: { Running: true, Paused: false },
      },
    ],
    volumes: [
      {
        Name: 'foreign-volume',
        Labels: { 'com.docker.compose.project': 'foreign' },
      },
    ],
    networks: [
      {
        Id: hash('foreign-network'),
        Name: 'foreign_backend',
        Labels: { 'com.docker.compose.project': 'foreign' },
        Containers: {},
      },
    ],
    images: [
      {
        Id: 'sha256:' + hash('foreign-image'),
        Name: 'shared-base:latest',
        Labels: {},
      },
    ],
  };
  const initial = {
    daemon: 'daemon-one',
    context: 'fixture-context',
    endpoint: 'unix:///synthetic-docker.sock',
    counter: 0,
    events: [],
    ...structuredClone(foreign),
    postgresIdentity: { ...pgOrigin },
  };
  writeFileSync(statePath, JSON.stringify(initial));
  if (!smoke) {
    const lockPath = join(
      realpathSync(userInfo().homedir),
      '.stdu-shop-operator-locks',
      hash(JSON.stringify({ daemon: initial.daemon, project })) + '.lock',
    );
    if (existsSync(lockPath))
      throw Error('Synthetic global lock already exists');
    ownedLockPaths.add(lockPath);
  }
  const read = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const change = (fn) => {
    const s = read();
    fn(s);
    writeFileSync(statePath, JSON.stringify(s));
  };
  const env = {
    PATH: `${dir}:${process.env.PATH}`,
    HOME: root,
    STDU_DOCKER_FIXTURE_PATH: statePath,
    STDU_COMPOSE_PROJECT: project,
    ...(smoke ? { STDU_ISOLATED_TEST: '1' } : {}),
  };
  const invoke = (script, args = []) =>
    spawnSync(process.execPath, [join(root, script), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 45000,
    });
  const ops = (...args) => invoke('scripts/ops.mjs', args);
  const receiptPath = join(
    root,
    '.local',
    smoke ? 'smoke' : 'docker-targets',
    project,
    smoke ? 'ledger.json' : 'receipt.json',
  );
  const receipt = () => JSON.parse(readFileSync(receiptPath, 'utf8'));
  const checkForeign = () => {
    const s = read();
    for (const kind of Object.keys(foreign))
      for (const entry of foreign[kind])
        expect(
          s[kind].some(
            (row) => (row.Id ?? row.Name) === (entry.Id ?? entry.Name),
          ),
        ).toBe(true);
  };
  return {
    root,
    project,
    read,
    change,
    ops,
    invoke,
    receipt,
    receiptPath,
    checkForeign,
    env,
    statePath,
  };
}
function ok(result) {
  expect(result.status, result.stderr || result.error?.message).toBe(0);
  return result.stdout;
}
function denied(result, pattern) {
  expect(result.status, result.stdout).not.toBe(0);
  expect(result.stderr).toMatch(pattern);
}
afterEach(() => {
  if (preserveSynthetic) {
    fixtures.splice(0);
    ownedLockPaths.clear();
    preserveSynthetic = false;
    return;
  }
  for (const root of fixtures.splice(0))
    rmSync(root, { recursive: true, force: true });
  // Only test-created cryptographically distinct lock paths, which were
  // confirmed absent before the fixture started. Never touch the shared parent.
  for (const path of ownedLockPaths)
    if (existsSync(path)) {
      const info = lstatSync(path);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw Error('Unexpected synthetic lock identity');
      rmdirSync(path);
    }
  ownedLockPaths.clear();
});

describe.skipIf(process.platform === 'win32')(
  'actual ops CLI through an isolated deterministic Docker command surface',
  () => {
    it('empty stop does not mutate, then genuine ordinary command sequence records immutable volumes and exact stop IDs', () => {
      const f = fixture();
      ok(f.ops('compose-stop'));
      expect(f.read().events).toEqual([]);
      expect(existsSync(f.receiptPath)).toBe(false);
      ok(f.ops('infra-up'));
      const initial = f.receipt();
      expect(initial.phase).toBe('CONFIRMED');
      expect(initial.resources.containers.map((c) => c.service).sort()).toEqual(
        ['postgres', 'redis'],
      );
      expect(initial.postgresIdentity.systemId).toBe(pgOrigin.systemId);
      expect(JSON.stringify(initial)).not.toContain(
        'synthetic-fixture-never-log',
      );
      writeFileSync(
        join(f.root, 'lock-probe.mjs'),
        `import {strict as assert} from 'node:assert';import {spawnSync} from 'node:child_process';import {loadLocalEnv} from './scripts/lib.mjs';import {withVerifiedOrdinaryTarget,verifyOrdinaryTarget} from './scripts/docker-target.mjs';loadLocalEnv();await withVerifiedOrdinaryTarget(async(snapshot)=>{assert.deepEqual((await verifyOrdinaryTarget()).postgresIdentity,snapshot.postgresIdentity);const child=spawnSync(process.execPath,['scripts/ops.mjs','infra-stop'],{encoding:'utf8'});assert.notEqual(child.status,0);assert.match(child.stderr,/lock exists/);});`,
      );
      const eventsBeforeLockProof = f.read().events.length;
      ok(f.invoke('lock-probe.mjs'));
      expect(f.read().events).toHaveLength(eventsBeforeLockProof);
      ok(f.ops('compose-up'));
      const full = f.receipt();
      expect(full.resources.volumes).toHaveLength(3);
      for (const volume of initial.resources.volumes)
        expect(full.resources.volumes).toContainEqual(volume);
      ok(f.ops('compose-stop'));
      const last = f.read().events.at(-1);
      expect(last.command).toBe('stop');
      expect(last.targets.sort()).toEqual(
        full.resources.containers.map((c) => c.id).sort(),
      );
      expect(f.receipt().resources.volumes).toEqual(full.resources.volumes);
      expect(
        f.read().events.every((e) => !['rm', 'network-rm'].includes(e.command)),
      ).toBe(true);
      f.checkForeign();
    }, 120000);
    it('wrong daemon, replaced container, changed mount/volume, PostgreSQL identity and stale lock all refuse before mutation', () => {
      const f = fixture();
      ok(f.ops('infra-up'));
      const saved = f.read(),
        events = saved.events.length;
      const changes = [
        [
          (s) => {
            s.daemon = 'daemon-two';
          },
          /different installation|changed/,
        ],
        [
          (s) => {
            const c = s.containers.find((x) => x.Name.includes(f.project));
            c.Id = hash('replacement');
            s.networks.find(
              (x) => x.Name === f.project + '_backend',
            ).Containers = {};
          },
          /identity differs/,
        ],
        [
          (s) => {
            s.containers.find((x) =>
              x.Name.includes(f.project),
            ).Mounts[0].Source = '/wrong';
          },
          /recorded permanent volume/,
        ],
        [
          (s) => {
            s.volumes.find((x) => x.Name.startsWith(f.project)).CreatedAt =
              '2000-01-01T00:00:00Z';
          },
          /identity differs/,
        ],
        [
          (s) => {
            s.postgresIdentity.systemId = '1234567890123456790';
          },
          /PostgreSQL cluster/,
        ],
        [
          (s) => {
            s.networks.find(
              (x) => x.Name === f.project + '_backend',
            ).Containers[hash('foreign-endpoint')] = { Name: 'foreign' };
          },
          /Foreign endpoint/,
        ],
        [
          (s) => {
            const foreign = s.containers.find((x) => x.Name === '/foreign-db');
            foreign.State.Running = false;
            foreign.Mounts = [
              {
                Name: f.project + '_postgres-data',
                Source: '/foreign-reference',
              },
            ];
          },
          /Foreign container references a recorded permanent Docker volume/,
        ],
        [
          (s) => {
            const foreign = s.containers.find((x) => x.Name === '/foreign-db');
            foreign.State.Running = false;
            foreign.HostConfig.NetworkMode = f.project + '_backend';
          },
          /Foreign container references the recorded Docker network/,
        ],
      ];
      for (const [mutate, pattern] of changes) {
        f.change((s) => {
          Object.assign(s, structuredClone(saved));
          mutate(s);
        });
        denied(f.ops('compose-stop'), pattern);
        expect(f.read().events).toHaveLength(events);
      }
      f.change((s) => Object.assign(s, structuredClone(saved)));
      mkdirSync(join(dirname(f.receiptPath), 'operation-lock'));
      denied(f.ops('compose-stop'), /lock exists/);
      expect(f.read().events).toHaveLength(events);
      f.checkForeign();
    }, 120000);
    it('rejects unknown existing resources, then only explicit exact read-only fingerprint locally enrolls', () => {
      const f = fixture();
      ok(f.ops('infra-up'));
      const events = f.read().events.length;
      rmSync(f.receiptPath);
      denied(f.ops('infra-stop'), /not bound/);
      expect(f.read().events).toHaveLength(events);
      const inspected = JSON.parse(ok(f.ops('target-inspect')));
      expect(inspected.postgresIdentity.systemId).toBe(pgOrigin.systemId);
      denied(f.ops('target-bind', '--confirm', '0'.repeat(64)), /changed/);
      expect(existsSync(f.receiptPath)).toBe(false);
      ok(f.ops('target-bind', '--confirm', inspected.fingerprint));
      expect(f.receipt().enrollment).toBe('EXPLICIT_PRESERVE_START_STOP_ONLY');
      expect(f.read().events).toHaveLength(events);
      denied(
        f.ops('target-bind', '--confirm', inspected.fingerprint),
        /already exists/,
      );
      ok(f.ops('infra-stop'));
      expect(f.read().events.at(-1).command).toBe('stop');
      f.checkForeign();
    }, 120000);
    it('rejects unlabeled canonical collisions and unknown project image tags before up', () => {
      const f = fixture();
      f.change((s) =>
        s.containers.push({
          Id: hash('collision'),
          Name: `/${f.project}-postgres-1`,
          Config: { Labels: {} },
        }),
      );
      denied(f.ops('infra-up'), /Foreign, unlabelled/);
      expect(f.read().events).toEqual([]);
      f.change((s) => {
        s.containers = s.containers.filter((c) => c.Id !== hash('collision'));
        s.images.push({
          Id: 'sha256:' + hash('collision-image'),
          Name: f.project + '-api:latest',
          Labels: {},
        });
      });
      denied(f.ops('compose-up'), /not bound/);
      expect(f.read().events).toEqual([]);
      f.checkForeign();
    }, 60000);
    it('two independent checkouts on the same daemon and OS account cannot concurrently create the initially empty project', async () => {
      const first = fixture(),
        second = fixture();
      first.change((state) => {
        state.holdCreate = true;
      });
      const marker = first.statePath + '.hold-entered',
        release = first.statePath + '.hold-release';
      const child = spawn(
        process.execPath,
        [join(first.root, 'scripts/ops.mjs'), 'infra-up'],
        {
          cwd: first.root,
          env: first.env,
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      );
      let errors = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        errors += chunk;
      });
      const closed = once(child, 'close');
      const deadline = Date.now() + 15000;
      try {
        while (
          !existsSync(marker) &&
          child.exitCode === null &&
          Date.now() < deadline
        )
          await delay(25);
        expect(existsSync(marker), errors).toBe(true);
        expect(first.read().events).toEqual([]);
        const result = spawnSync(
          process.execPath,
          [join(second.root, 'scripts/ops.mjs'), 'infra-up'],
          {
            cwd: second.root,
            env: { ...first.env, HOME: second.root },
            encoding: 'utf8',
            timeout: 15000,
          },
        );
        denied(result, /lock exists/);
        expect(first.read().events).toEqual([]);
        expect(
          first.read().containers.filter((x) => x.Name.includes(first.project)),
        ).toEqual([]);
        writeFileSync(release, 'continue');
        const [code] = await Promise.race([
          closed,
          delay(30000, [-1], { ref: false }),
        ]);
        expect(code, errors).toBe(0);
        expect(first.receipt().phase).toBe('CONFIRMED');
        expect(first.read().events.map((x) => x.command)).toEqual([
          'compose-up',
        ]);
        first.checkForeign();
      } finally {
        if (!existsSync(release)) writeFileSync(release, 'continue');
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          await Promise.race([closed, delay(10000, undefined, { ref: false })]);
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
            await Promise.race([
              closed,
              delay(5000, undefined, { ref: false }),
            ]);
          }
          if (child.exitCode === null && child.signalCode === null)
            preserveSynthetic = true;
          expect(
            child.exitCode !== null || child.signalCode !== null,
            'Owned synthetic CLI did not terminate.',
          ).toBe(true);
        }
      }
    }, 90000);
    it('a replaced checkout lock cannot mask uncertain DB cleanup or release the shared daemon/project lock', () => {
      const first = fixture(),
        second = fixture();
      ok(first.ops('infra-up'));
      const events = first.read().events.length;
      writeFileSync(
        join(first.root, 'lock-finalizer-fault.mjs'),
        `import {loadLocalEnv} from './scripts/lib.mjs';import {withVerifiedOrdinaryTarget} from './scripts/docker-target.mjs';import {renameSync,mkdirSync} from 'node:fs';import {join} from 'node:path';loadLocalEnv();await withVerifiedOrdinaryTarget(async()=>{const lock=join('.local','docker-targets',process.env.STDU_COMPOSE_PROJECT,'operation-lock');renameSync(lock,lock+'.held');mkdirSync(lock,{mode:0o700});throw Object.assign(Error('Synthetic unconfirmed DB transport'),{code:'M1_DB_CLEANUP_UNCONFIRMED'});});`,
      );
      denied(
        first.invoke('lock-finalizer-fault.mjs'),
        /lock identity or finalization uncertain/,
      );
      expect(
        existsSync(join(dirname(first.receiptPath), 'operation-lock.held')),
      ).toBe(true);
      expect(
        existsSync(join(dirname(first.receiptPath), 'operation-lock')),
      ).toBe(true);
      denied(
        spawnSync(
          process.execPath,
          [join(second.root, 'scripts/ops.mjs'), 'infra-up'],
          {
            cwd: second.root,
            env: { ...first.env, HOME: second.root },
            encoding: 'utf8',
            timeout: 15000,
          },
        ),
        /lock exists/,
      );
      expect(first.read().events).toHaveLength(events);
      first.checkForeign();
    }, 90000);
    it('lost creation response retains uncertain receipt and refuses later cleanup or implicit adoption', () => {
      const f = fixture();
      f.change((s) => {
        s.failCreation = true;
      });
      denied(f.ops('infra-up'), /docker failed/);
      const receipt = f.receipt();
      expect(receipt.phase).toBe('UNCERTAIN');
      expect(receipt.resources.containers).toEqual([]);
      expect(receipt.observed.containers).toHaveLength(2);
      const events = f.read().events.length;
      denied(f.ops('compose-stop'), /unconfirmed|lock exists/);
      const second = fixture();
      denied(
        spawnSync(
          process.execPath,
          [join(second.root, 'scripts/ops.mjs'), 'infra-up'],
          {
            cwd: second.root,
            env: { ...f.env, HOME: second.root },
            encoding: 'utf8',
            timeout: 15000,
          },
        ),
        /lock exists/,
      );
      expect(f.read().events).toHaveLength(events);
      expect(f.read().volumes.some((v) => v.Name.startsWith(f.project))).toBe(
        true,
      );
      f.checkForeign();
    }, 90000);
  },
);

function runSmoke(f, mutate = '') {
  const script = join(f.root, 'run-smoke.mjs');
  writeFileSync(
    script,
    `import {withSmokeProject,verifySmokeTarget} from './scripts/smoke-project.mjs';import {loadLocalEnv} from './scripts/lib.mjs';import {readFileSync,writeFileSync} from 'node:fs';loadLocalEnv();await withSmokeProject(process.env.STDU_COMPOSE_PROJECT,['postgres','redis'],async(signal,dir,compose,startHealthy)=>{await startHealthy(['postgres','redis'],90000);const target=await verifySmokeTarget();if(!target.postgresIdentity)throw Error('missing DB baseline');${mutate}await compose(['pause','postgres']);await compose(['unpause','postgres']);});`,
  );
  return f.invoke('run-smoke.mjs');
}
describe.skipIf(process.platform === 'win32')(
  'isolated smoke CLI ownership and cleanup',
  () => {
    it('confirmed tmpfs-only creation, exact pause/stop/remove and foreign sentinel retention', () => {
      const f = fixture(true);
      ok(runSmoke(f));
      writeFileSync(
        join(f.root, 'stale-smoke.mjs'),
        `import {verifySmokeTarget} from './scripts/smoke-project.mjs';import {loadLocalEnv} from './scripts/lib.mjs';loadLocalEnv();await verifySmokeTarget();`,
      );
      denied(f.invoke('stale-smoke.mjs'), /No active owned smoke scope/);
      const receipt = f.receipt();
      expect(receipt.cleanup).toBe('CONFIRMED');
      expect(receipt.resources.volumes).toEqual([]);
      expect(receipt.remaining).toEqual({
        containers: [],
        volumes: [],
        networks: [],
      });
      expect(receipt.postgresIdentity.systemId).toBe(pgOrigin.systemId);
      expect(f.read().events.some((e) => e.command === 'network-rm')).toBe(
        true,
      );
      expect(
        f
          .read()
          .events.every((e) => !['volume-rm', 'image-rm'].includes(e.command)),
      ).toBe(true);
      f.checkForeign();
    }, 120000);
    it('failed create never adopts or removes partially created resources', () => {
      const f = fixture(true);
      f.change((s) => {
        s.failCreation = true;
      });
      denied(runSmoke(f), /cleanup blocked/);
      expect(f.receipt().cleanup).toBe('BLOCKED');
      expect(f.receipt().creation.status).toBe('INTENT');
      expect(f.read().events.map((e) => e.command)).toEqual(['compose-create']);
      f.checkForeign();
    }, 90000);
    it('normal SIGTERM interrupts the owned synthetic callback while exact cleanup still runs', () => {
      const f = fixture(true);
      denied(
        runSmoke(
          f,
          `const aborted=new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Expected owned SIGTERM was not observed')),5000);signal.addEventListener('abort',()=>{clearTimeout(timeout);resolve();},{once:true});});process.kill(process.pid,'SIGTERM');await aborted;signal.throwIfAborted();`,
        ),
        /Smoke interrupted \(SIGTERM\)/,
      );
      expect(f.receipt().cleanup).toBe('CONFIRMED');
      expect(f.receipt().remaining).toEqual({
        containers: [],
        volumes: [],
        networks: [],
      });
      f.checkForeign();
    }, 120000);
    it('late foreign endpoint and changed mounts block cleanup before any removal', () => {
      for (const mutation of [
        `state.networks.find(x=>x.Name===process.env.STDU_COMPOSE_PROJECT+'_backend').Containers['${hash('foreign-new')}']={Name:'foreign'};`,
        `state.containers.find(x=>x.Name.includes(process.env.STDU_COMPOSE_PROJECT)).Mounts=[{Type:'bind',Destination:'/var/lib/postgresql'}];`,
      ]) {
        const f = fixture(true);
        denied(
          runSmoke(
            f,
            `const file=process.env.STDU_DOCKER_FIXTURE_PATH;const state=JSON.parse(readFileSync(file,'utf8'));${mutation}writeFileSync(file,JSON.stringify(state));`,
          ),
          /cleanup blocked/,
        );
        expect(f.receipt().cleanup).toBe('BLOCKED');
        expect(
          f
            .read()
            .events.every(
              (e) => !['rm', 'network-rm', 'stop'].includes(e.command),
            ),
        ).toBe(true);
        f.checkForeign();
      }
    }, 120000);
  },
);
