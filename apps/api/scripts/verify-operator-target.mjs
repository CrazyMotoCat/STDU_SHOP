// Two genuinely independent synthetic PostgreSQL systems; no Docker receipt
// claim. The production resolver is replaced ONLY in this in-process test; all
// read-only SQL, chosen TCP endpoint, transaction and Prisma SQL are genuine.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  readlink,
  lstat,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';
import { Client } from 'pg';
import { inspectOperator, operatorConfig } from './operator-database.mjs';
import {
  identitySQL,
  sameIdentity,
  stableIdentity,
  validateIdentity,
} from './postgres-control.mjs';
import { prepareRuntimeRole } from './runtime-role-transaction.mjs';
import { verifyLineage } from './operator-lineage.mjs';
import { deployOnContainer } from './operator-prisma.mjs';

const exec = promisify(execFile),
  root = fileURLToPath(new URL('../../../', import.meta.url));
const sha = process.argv[5],
  pgBin = process.argv[3];
assert.equal(process.platform, 'linux');
assert.deepEqual(process.argv.slice(2), ['--pg-bin', pgBin, '--commit', sha]);
assert.match(sha, /^[a-f0-9]{40}$/);
assert.equal(
  (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim(),
  sha,
);
assert.equal(
  (
    await exec('git', ['status', '--porcelain', '--untracked-files=no'], {
      cwd: root,
    })
  ).stdout.trim(),
  '',
);
const tree = (
  await exec('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root })
).stdout.trim();
assert.match(tree, /^[a-f0-9]{40}$/);
const base = await mkdtemp(join(tmpdir(), 'stdu-m1-target-proof-')),
  run = randomUUID();
const clusters = [],
  clients = new Set(),
  sockets = new Set();
let server,
  selected,
  positive = false,
  clean = false,
  phase = 'setup',
  interrupted = false;
const passed = [];
const ownPass = () => randomBytes(32).toString('hex'),
  password = ownPass(),
  runtimePassword = ownPass();
const signal = () => {
  interrupted = true;
};
process.on('SIGINT', signal);
process.on('SIGTERM', signal);
const pgEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      ['PATH', 'HOME', 'LD_LIBRARY_PATH', 'LANG', 'LC_ALL'].includes(k),
    ),
  ),
  LC_ALL: 'C',
};
const pg = (name, args) =>
  exec(join(pgBin, name), args, {
    env: pgEnv,
    timeout: 40000,
    maxBuffer: 65536,
  });
async function freePort() {
  const n = createServer();
  n.listen(0, '127.0.0.1');
  await once(n, 'listening');
  const p = n.address().port;
  await new Promise((r) => n.close(r));
  return p;
}
const direct = async (cluster, database = 'stdu') => {
  const c = new Client({
    host: '127.0.0.1',
    port: cluster.port,
    user: 'stdu',
    password,
    database,
    ssl: false,
    connectionTimeoutMillis: 3000,
    query_timeout: 6000,
  });
  c.on('error', () => {});
  await c.connect();
  clients.add(c);
  return c;
};
async function use(cluster, database, fn) {
  const c = await direct(cluster, database);
  try {
    return await fn(c);
  } finally {
    clients.delete(c);
    await c.end();
  }
}
const facts = (cluster, db = 'stdu') =>
  use(cluster, db, async (c) => {
    assert.equal(
      (await c.query('SHOW data_directory')).rows[0].data_directory,
      cluster.data,
    );
    assert.equal(await readlink('/proc/' + cluster.pid + '/cwd'), cluster.data);
    return validateIdentity(
      (await c.query(identitySQL)).rows[0].identity,
      db,
      'stdu',
    );
  });
async function snapshot(db) {
  return use(db, 'stdu', async (c) => {
    const basics = (
      await c.query(`SELECT (SELECT pg_catalog.json_agg(pg_catalog.json_build_array(rolname,rolsuper,rolcanlogin,rolpassword) ORDER BY rolname)
      FROM pg_catalog.pg_authid WHERE rolname !~ '^pg_') AS roles,
      (SELECT pg_catalog.json_agg(pg_catalog.json_build_array(n.nspname,c.relname,c.relkind) ORDER BY n.nspname,c.relname)
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') AS objects,
      pg_catalog.shobj_description(d.oid,'pg_database') AS witness,
      pg_catalog.to_regclass('public._prisma_migrations') IS NOT NULL AS ledger
      FROM pg_catalog.pg_database d WHERE d.datname=pg_catalog.current_database()`)
    ).rows[0];
    const ledger = basics.ledger
      ? (
          await c.query(
            'SELECT id,migration_name,checksum,finished_at::text,rolled_back_at::text FROM public._prisma_migrations ORDER BY migration_name',
          )
        ).rows
      : [];
    return JSON.stringify([basics, ledger]); // compare strictly in memory, never print role/password rows.
  });
}
async function start(name) {
  const dir = join(base, name),
    data = join(dir, 'pg'),
    socket = join(dir, 'socket'),
    port = await freePort();
  await mkdir(dir, { mode: 0o700 });
  await mkdir(socket, { mode: 0o700 });
  const cluster = { dir, data, socket, port, started: false };
  clusters.push(cluster);
  const pw = join(dir, 'pw');
  await writeFile(pw, password, { mode: 0o600, flag: 'wx' });
  phase = name + '-initdb';
  await pg('initdb', [
    '-D',
    data,
    '-U',
    'stdu',
    '--pwfile=' + pw,
    '--auth-host=scram-sha-256',
    '--auth-local=scram-sha-256',
    '--encoding=UTF8',
    '--no-locale',
  ]);
  await rm(pw);
  phase = name + '-start';
  await pg('pg_ctl', [
    '-D',
    data,
    '-l',
    join(dir, 'pg.log'),
    '-o',
    `-c listen_addresses=127.0.0.1 -c unix_socket_directories='' -p ${port} -c shared_buffers=16MB -c max_connections=20`,
    '-w',
    '-t',
    '25',
    'start',
  ]);
  cluster.started = true;
  const pidfile = (await readFile(join(data, 'postmaster.pid'), 'utf8')).split(
    '\n',
  );
  cluster.pid = pidfile[0];
  assert.match(cluster.pid, /^[1-9][0-9]*$/);
  assert.equal(pidfile[1], data);
  assert.equal(pidfile[4], '');
  assert.equal(await readlink('/proc/' + cluster.pid + '/cwd'), data);
  phase = name + '-create-db';
  await use(cluster, 'postgres', async (c) => {
    await c.query('CREATE DATABASE stdu OWNER stdu');
  });
  await use(cluster, 'stdu', async (c) => {
    await c.query("COMMENT ON DATABASE stdu IS 'owned synthetic " + name + "'");
  });
  return cluster;
}
let op;
try {
  assert.match((await pg('postgres', ['--version'])).stdout, /18\.6(?:\s|$)/);
  const a = await start('intended'),
    b = await start('comparison');
  selected = a;
  phase = 'initial-identities';
  const expected = await facts(a);
  const second = await facts(b);
  assert.notEqual(expected.systemId, second.systemId);
  for (const key of [
    'database',
    'databaseOid',
    'owner',
    'user',
    'sessionUser',
    'publicOid',
    'publicOwner',
  ])
    assert.equal(expected[key], second[key]);
  const compareBefore = await snapshot(b);
  server = createServer((incoming) => {
    const upstream = createConnection({
      host: '127.0.0.1',
      port: selected.port,
    });
    for (const s of [incoming, upstream]) {
      sockets.add(s);
      s.on('error', () => {
        incoming.destroy();
        upstream.destroy();
      });
      s.once('close', () => sockets.delete(s));
    }
    incoming.pipe(upstream);
    upstream.pipe(incoming);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port,
    uri = 'postgresql://stdu:' + password + '@127.0.0.1:' + port + '/stdu';
  const env = {
    APP_ENV: 'development',
    POSTGRES_USER: 'stdu',
    POSTGRES_DB: 'stdu',
    POSTGRES_HOST_PORT: String(port),
    POSTGRES_PASSWORD: password,
    MIGRATION_DATABASE_URL: uri,
    STDU_RUNTIME_PASSWORD: runtimePassword,
  };
  const config = operatorConfig(env);
  const authority = {
    target: {
      daemon: 'isolated-native-fixture',
      endpoint: 'unix:///synthetic',
      project: 'synthetic',
    },
    resources: {
      containers: [
        {
          id: 'a'.repeat(64),
          service: 'postgres',
          ports: [{ container: '5432/tcp', host: '127.0.0.1', port }],
        },
      ],
    },
    states: { postgres: { running: true, paused: false } },
    postgresIdentity: stableIdentity(expected),
  };
  let source = a;
  const inspect = (cfg = config) =>
    inspectOperator({
      config: cfg,
      snapshot: async () => authority,
      observe: ({ database }) => facts(source, database),
    });
  async function refuse(name, action) {
    phase = name;
    const before = [await snapshot(a), await snapshot(b)];
    await assert.rejects(action);
    assert.deepEqual([await snapshot(a), await snapshot(b)], before);
    assert.equal(interrupted, false);
    passed.push(name);
  }
  async function withOperation(mode, fn, cfg = config) {
    const target = await inspect(cfg);
    try {
      const verify = async (c) => {
        await target.verify(c);
        await verifyLineage(c, mode);
      };
      await target.recheck();
      await verify(target.client);
      return await fn(target, verify);
    } finally {
      await target.client.end();
    }
  }
  let reached = false;
  selected = b;
  await refuse('wrong-cluster-role', () =>
    withOperation('role', async (target, verify) =>
      prepareRuntimeRole(target.client, runtimePassword, verify),
    ),
  );
  await refuse('wrong-cluster-deploy', () =>
    withOperation('deploy', async () => {
      reached = true;
    }),
  );
  // A failure thrown by a sentinel action would be a false-positive. Explicit
  // reachability control proves rejection precedes the mutation callback.
  assert.equal(reached, false);
  await assert.rejects(
    withOperation('deploy', async () => {
      reached = true;
    }),
  );
  assert.equal(reached, false);
  selected = a;
  await use(a, 'postgres', (c) =>
    c.query('CREATE DATABASE alternate OWNER stdu'),
  );
  await refuse('wrong-db-same-cluster', () =>
    inspect({ ...config, db: 'alternate' }),
  );
  await use(a, 'postgres', (c) => c.query('DROP DATABASE alternate'));
  await use(a, 'postgres', async (c) => {
    await c.query('CREATE ROLE m1_other NOLOGIN');
    await c.query('ALTER DATABASE stdu OWNER TO m1_other');
  });
  await refuse('wrong-owner', () => inspect());
  await use(a, 'postgres', (c) => c.query('ALTER DATABASE stdu OWNER TO stdu'));
  await use(a, 'postgres', (c) =>
    c.query('ALTER ROLE stdu IN DATABASE stdu SET search_path TO pg_catalog'),
  );
  await refuse('wrong-schema', () => inspect());
  await use(a, 'postgres', (c) =>
    c.query('ALTER ROLE stdu IN DATABASE stdu RESET search_path'),
  );
  await use(a, 'stdu', (c) =>
    c.query('CREATE TABLE public.unrecognized_synthetic_object (id int)'),
  );
  await refuse('nonempty-unknown-lineage', () =>
    withOperation('deploy', async () => {
      reached = true;
    }),
  );
  assert.equal(reached, false);
  await use(a, 'stdu', (c) =>
    c.query('DROP TABLE public.unrecognized_synthetic_object'),
  );
  op = await inspect();
  await refuse('ownership-changed-in-transaction', async () => {
    let calls = 0;
    try {
      await prepareRuntimeRole(op.client, runtimePassword, async (c) => {
        if (++calls === 2) source = b;
        await op.recheck();
        await op.verify(c);
      });
    } finally {
      source = a;
    }
  });
  await op.client.end();
  op = undefined;
  phase = 'positive-role';
  await withOperation('role', async (target, verify) =>
    prepareRuntimeRole(target.client, runtimePassword, verify),
  );
  passed.push(phase);
  // Native transport diagnostic only: substitute the absent Docker daemon /
  // namespace boundary, NOT the Prisma executable, PostgreSQL, proof SQL, fd
  // ordering, nonce gate, copy processes, supervisor or cleanup assertions.
  // The actual Docker topology and ordinary CLI are mandatory separate hosted trials.
  const adapter = join(base, 'adapter');
  await mkdir(adapter, { mode: 0o700 });
  const selector = join(adapter, 'selected');
  await writeFile(selector, String(a.port), { mode: 0o600 });
  const passwd = join(adapter, 'owner-pass');
  await writeFile(passwd, password, { mode: 0o600 });
  const psql = process.env.M1_NATIVE_PSQL ?? join(pgBin, 'psql');
  assert.match(
    (await exec(psql, ['--version'], { env: pgEnv })).stdout,
    /18\.6(?:\s|$)/,
  );
  const fault = join(adapter, 'fault');
  await writeFile(fault, 'none', { mode: 0o600 });
  const shim = `#!/usr/bin/env python3
import os,sys,pathlib
args=sys.argv[1:]
if args==['--host','unix:///synthetic','info','--format','{{.ID}}']:
 print('isolated-native-fixture');sys.exit(0)
if args[:11]!=['--host','unix:///synthetic','exec','-i','a'*64,'timeout','--kill-after=3s','160s','bash','-c',args[10]] or args[11]!='stdu-pg' or args[12]!='127.0.0.1': sys.exit(34)
script=args[10]
port=pathlib.Path(${JSON.stringify(selector)}).read_text()
if port not in ${JSON.stringify([String(a.port), String(b.port)])}: sys.exit(35)
for before,after in [("$(hostname -i)","127.0.0.1"),("/dev/tcp/$1/5432","/dev/tcp/$1/"+port),("psql -XAtw",${JSON.stringify(psql)}+" -XAtw"),("/var/run/postgresql -p 5432","127.0.0.1 -p "+port)]:
 if script.count(before)!=1: sys.exit(36)
 script=script.replace(before,after)
if pathlib.Path(${JSON.stringify(fault)}).read_text()=='missing-close':
 script=script.replace('M1_PIPE_CLOSED','MISSING_RECEIPT')
env=dict(os.environ,LD_LIBRARY_PATH=${JSON.stringify(process.env.LD_LIBRARY_PATH ?? '')},PGPASSWORD=pathlib.Path(${JSON.stringify(passwd)}).read_text())
os.execvpe('timeout',['timeout','--kill-after=3s','160s','bash','-c',script,*args[11:]],env)
`;
  await writeFile(join(adapter, 'docker'), shim, { mode: 0o700, flag: 'wx' });
  const oldPath = process.env.PATH;
  process.env.PATH = adapter + ':' + oldPath;
  async function deploy({ interruptAfterCommands = false } = {}) {
    await withOperation('deploy', async (target) => {
      await target.recheck();
      const ctr = new AbortController();
      let catalogs = 0;
      const wrapped = interruptAfterCommands
        ? {
            ...target,
            client: {
              query: async (...args) => {
                const value = await target.client.query(...args);
                if (
                  String(args[0]).includes('ORDER BY datname') &&
                  ++catalogs === 2
                )
                  ctr.abort();
                return value;
              },
            },
          }
        : target;
      await deployOnContainer({
        attestation: wrapped,
        config,
        addr: '127.0.0.1',
        mode: 'deploy',
        args: [],
        signal: ctr.signal,
      });
      await target.recheck();
    });
  }
  try {
    phase = 'pinned-transport-switch-before-first-write';
    await writeFile(selector, String(b.port));
    await refuse(phase, deploy);
    await writeFile(selector, String(a.port));
    phase = 'positive-deploy-repeat';
    await deploy();
    const snap = await snapshot(a);
    await deploy();
    assert.equal(await snapshot(a), snap);
    passed.push(phase);
    await refuse('interruption-during-final-quiescence', () =>
      deploy({ interruptAfterCommands: true }),
    );
    phase = 'missing-remote-cleanup-receipt';
    await writeFile(fault, 'missing-close');
    await assert.rejects(deploy(), { code: 'M1_DB_CLEANUP_UNCONFIRMED' });
    assert.equal(await snapshot(a), snap);
    assert.equal(await snapshot(b), compareBefore);
    await writeFile(fault, 'none');
    passed.push(phase);
  } finally {
    process.env.PATH = oldPath;
  }
  const after = await snapshot(a);
  const first = await use(
    a,
    'stdu',
    async (c) =>
      (
        await c.query(
          'SELECT id,checksum FROM public._prisma_migrations ORDER BY migration_name LIMIT 1',
        )
      ).rows[0],
  );
  await use(a, 'stdu', (c) =>
    c.query(
      "UPDATE public._prisma_migrations SET checksum=repeat('0',64) WHERE id=$1",
      [first.id],
    ),
  );
  await refuse('checksum-drift', () =>
    withOperation('deploy', async () => {
      reached = true;
    }),
  );
  assert.equal(reached, false);
  await use(a, 'stdu', (c) =>
    c.query('UPDATE public._prisma_migrations SET checksum=$1 WHERE id=$2', [
      first.checksum,
      first.id,
    ]),
  );
  await refuse('role-on-migrated-db', () =>
    withOperation('role', async () => {
      reached = true;
    }),
  );
  assert.equal(reached, false);
  phase = 'retained-both';
  assert.equal(await snapshot(a), after);
  assert.equal(await snapshot(b), compareBefore);
  sameIdentity(expected, await facts(a), true);
  sameIdentity(second, await facts(b), true);
  passed.push(phase);
  positive = true;
} catch (error) {
  const where = error?.stack
    ?.split('\n')
    .filter((l) => l.trim().startsWith('at '))
    .slice(0, 4)
    .map(
      (l) => l.match(/(?:[a-z-]+\.mjs|[a-z-]+\.js):\d+:\d+/)?.[0] ?? 'runtime',
    );
  console.error(
    'M1 operator native proof failed at ' + phase,
    where,
    error?.code ?? error?.name,
  );
  process.exitCode = 1;
} finally {
  if (op) await op.client.end().catch(() => {});
  for (const s of sockets) s.destroy();
  if (server?.listening) await new Promise((r) => server.close(r));
  await Promise.all([...clients].map((c) => c.end().catch(() => {})));
  try {
    for (const c of clusters.reverse()) {
      const exists = await lstat(join(c.data, 'postmaster.pid')).then(
        () => true,
        (e) => {
          if (e.code === 'ENOENT') return false;
          throw e;
        },
      );
      if (!exists) {
        assert.equal(c.started, false);
        continue;
      }
      const p = (await readFile(join(c.data, 'postmaster.pid'), 'utf8')).split(
        '\n',
      );
      assert.equal(p[0], c.pid);
      assert.equal(p[1], c.data);
      assert.equal(p[3], String(c.port));
      assert.equal(p[4], '');
      assert.equal(await readlink('/proc/' + c.pid + '/cwd'), c.data);
      await pg('pg_ctl', [
        '-D',
        c.data,
        '-m',
        'fast',
        '-w',
        '-t',
        '20',
        'stop',
      ]);
      await assert.rejects(lstat(join(c.data, 'postmaster.pid')), {
        code: 'ENOENT',
      });
      await assert.rejects(lstat(join(c.socket, '.s.PGSQL.' + c.port)), {
        code: 'ENOENT',
      });
    }
    assert.equal(await realpath(base), base);
    await rm(base, { recursive: true });
    await assert.rejects(lstat(base), { code: 'ENOENT' });
    clean = true;
  } catch {
    console.error(
      'M1 operator native cleanup unconfirmed; preserve owned directory.',
    );
    process.exitCode = 1;
  }
  process.removeListener('SIGINT', signal);
  process.removeListener('SIGTERM', signal);
}
if (positive && clean && !interrupted) {
  console.log(
    'M1_OPERATOR_NATIVE_RECEIPT ' +
      JSON.stringify({
        sha,
        tree,
        run,
        engine: 'PostgreSQL 18.6',
        sameNamesCredentials: true,
        distinctSystems: true,
        proof: 'NATIVE_DB_WITH_SUBSTITUTED_DOCKER_TRANSPORT_BOUNDARY',
        cases: passed,
        cleanup: 'CONFIRMED',
        foreignData: 'UNTOUCHED',
      }),
  );
  console.log('M1_OPERATOR_NATIVE_PASS:' + sha + ':' + tree);
} else process.exitCode = 1;
