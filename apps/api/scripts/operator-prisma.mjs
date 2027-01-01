import { cleanupError, completeGuarded } from './operator-finalization.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { startOwned } from '../../../scripts/m2-final/owned-process.mjs';
import { startProcesses } from '../../../scripts/process-lifecycle.mjs';
import { fileURLToPath } from 'node:url';
import {
  assertLocalDaemon,
  check,
  identitySQL,
  localCommandEnvironment,
} from './postgres-control.mjs';

// Each Prisma backend is physically opened *in the same immutable container*,
// never by reconnecting to a host port/DSN after a successful SQL preflight.
// Open fd 3 FIRST, then independently check the live Unix-socket postmaster.
// A restart between those events invalidates the fd or the observed boot.
// Use the bridge address, not loopback/Unix trust, for the Prisma bytes.
const tunnel = `set -eu
deny() { printf 'M1_PIPE_REFUSED\n' >&2; exit 20; }
case " $(hostname -i) " in *" $1 "*) ;; *) deny;; esac
exec 3<>"/dev/tcp/$1/5432" || deny
check=$(PGOPTIONS='-c default_transaction_read_only=on' psql -XAtw -v ON_ERROR_STOP=1 -h /var/run/postgresql -p 5432 -U "$2" -d "$3" -c "$4") || deny
test "$check" = "$5" || deny
exec 4<&0
cat <&3 & reader=$!
cat <&4 >&3 & writer=$!
clean() {
  trap - EXIT INT TERM
  kill %1 %2 2>/dev/null || true
  wait "$reader" 2>/dev/null || true
  wait "$writer" 2>/dev/null || true
  printf 'M1_PIPE_CLOSED\n' >&2
}
trap clean EXIT
trap 'exit 1' INT TERM
printf 'M1_PIPE_OPEN\n' >&2
wait -n "$reader" "$writer" || true`;

const proofFields = [
  'systemId',
  'databaseOid',
  'database',
  'owner',
  'user',
  'sessionUser',
  'publicOid',
  'publicOwner',
  'started',
];
const probeSQL = `WITH a AS (${identitySQL}) SELECT pg_catalog.concat_ws('|',${proofFields.map((key) => "identity->>'" + key + "'").join(',')})
  FROM a WHERE identity->>'primary'='true' AND (identity->'schemas')::pg_catalog.text='["public"]'
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_hba_file_rules WHERE error IS NOT NULL OR
     (type <> 'local' AND auth_method NOT IN ('scram-sha-256','reject') AND NOT COALESCE(
       (auth_method='trust' AND ((address='127.0.0.1' AND netmask='255.255.255.255') OR
        (address='::1' AND netmask='ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'))), false)))`;

// Accept only this invocation's Prisma startup packet. Do not expose a general
// TCP or trust-authenticated relay to other local processes.
async function startup(socket, token, config, mode) {
  const controller = AbortSignal.timeout(6000);
  async function take(size) {
    for (;;) {
      const buf = socket.read(size);
      if (buf !== null) return buf;
      check(!socket.destroyed && !socket.readableEnded);
      await once(socket, 'readable', { signal: controller });
    }
  }
  const header = await take(4);
  const length = header.readUInt32BE();
  check(length >= 16 && length <= 4096);
  const body = await take(length - 4);
  check(body.readUInt32BE() === 196608 && body.at(-1) === 0);
  const kv = new TextDecoder('utf-8', { fatal: true })
    .decode(body.subarray(4, -1))
    .split('\0');
  check(kv.pop() === '' && kv.length % 2 === 0);
  const settings = new Map();
  for (let i = 0; i < kv.length; i += 2) {
    check(
      ['user', 'database', 'client_encoding', 'application_name'].includes(
        kv[i],
      ) && !settings.has(kv[i]),
    );
    settings.set(kv[i], kv[i + 1]);
  }
  const db = settings.get('database');
  check(
    settings.size === 4 &&
      settings.get('client_encoding') === 'UTF8' &&
      settings.get('user') === config.user &&
      settings.get('application_name') === token &&
      (db === config.db ||
        (mode === 'dev' &&
          (db === 'postgres' ||
            /^prisma_migrate_shadow_db_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              db,
            )))),
  );
  return { packet: Buffer.concat([header, body]), database: db };
}

const api = fileURLToPath(new URL('../', import.meta.url));
const cleanLimit = 12000;
function limit(promise, ms) {
  return Promise.race([
    promise,
    delay(ms, undefined, { ref: false }).then(() => {
      throw cleanupError();
    }),
  ]);
}

async function runPrisma(args, env, signal) {
  check(!signal.aborted);
  const interrupted = once(signal, 'abort').then(() => {
    throw new Error('Operator command interrupted.');
  });
  interrupted.catch(() => {});
  if (process.platform === 'linux') {
    const boundary = startOwned(process.execPath, args, {
      cwd: api,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    boundary.p.stdout.resume();
    boundary.p.stderr.resume();
    try {
      const r = await Promise.race([boundary.closed, interrupted]);
      check(r.code === 0 && !r.signal && !r.error);
    } finally {
      await boundary.stop().catch(() => {
        throw cleanupError();
      });
    }
  } else if (process.platform === 'win32') {
    // startProcesses normally overlays the parent env. Explicitly remove
    // inherited keys; Windows Job child inherits only this scrubbed environment.
    const scrub = Object.fromEntries(
      Object.keys(process.env).map((k) => [k, undefined]),
    );
    const b = startProcesses([
      {
        name: 'verified-prisma',
        command: process.execPath,
        args,
        cwd: api,
        env: { ...scrub, ...env },
        capture: true,
        quiet: true,
      },
    ]);
    try {
      await Promise.race([b.failure.catch(() => {}), interrupted]);
      check(b.entries[0].appExitCode === 0 && !b.entries[0].boundaryError);
    } finally {
      await b.stop().catch(() => {
        throw cleanupError();
      });
    }
  } else throw new Error('Unsupported operator process boundary.');
}

export async function deployOnContainer({
  attestation,
  config,
  addr,
  mode,
  args,
  signal,
}) {
  signal?.throwIfAborted();
  const token = 'stdu_' + randomBytes(20).toString('hex');
  const { origin, verified, client } = attestation;
  const proof = proofFields.map((key) => verified[key]).join('|');
  const children = new Set(),
    sockets = new Set(),
    tasks = new Set();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 165000);
  const signals = ['SIGINT', 'SIGTERM'];
  for (const s of signals) process.on(s, abort);
  let attempts = 0,
    opened = 0,
    refused = 0,
    confirmed = 0,
    bytes = 0,
    closing = false,
    rejected = false,
    port;
  const meter = (chunk) => {
    bytes += chunk.length;
    if (bytes > 64 * 1024 * 1024) abort();
  };
  const getDatabases = async () =>
    (
      await client.query(
        `SELECT datname,oid::text AS oid,pg_catalog.pg_get_userbyid(datdba) AS owner FROM pg_catalog.pg_database ORDER BY datname COLLATE "C"`,
      )
    ).rows;
  let original;
  const shadows = new Map();
  async function serve(sock) {
    let authorized = false;
    try {
      const { packet, database } = await startup(sock, token, config, mode);
      authorized = true;
      check(!closing && !controller.signal.aborted && ++attempts <= 64);
      await assertLocalDaemon(origin.target);
      check(!sock.destroyed && !closing && !controller.signal.aborted);
      if (database !== config.db && database !== 'postgres') {
        // Prisma generates/deletes its own dev shadow, never accept an
        // existing database as a shadow or automatically remove a residual.
        const row = (await getDatabases()).find((r) => r.datname === database);
        check(
          mode === 'dev' &&
            !original.some((r) => r.datname === database) &&
            row?.owner === config.user &&
            (!shadows.has(database) || shadows.get(database) === row.oid),
        );
        shadows.set(database, row.oid);
      }
      const child = spawn(
        'docker',
        [
          '--host',
          origin.target.endpoint,
          'exec',
          '-i',
          origin.containerId,
          'timeout',
          '--kill-after=3s',
          '160s',
          'bash',
          '-c',
          tunnel,
          'stdu-pg',
          addr,
          config.user,
          config.db,
          probeSQL,
          proof,
        ],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: localCommandEnvironment(),
        },
      );
      children.add(child);
      opened++;
      // A fulfilled remote receipt means both exact copy processes have been
      // waited for and docker exec itself has terminated. Never log stderr.
      let receipt = '';
      let childError = false;
      child.once('error', () => {
        childError = true;
        sock.destroy();
      });
      const done = new Promise((res) =>
        child.once('close', (code, signal) => res({ code, signal })),
      );
      child.stderr.on('data', (d) => {
        receipt = (receipt + d.toString()).slice(-1024);
      });
      child.stdin.on('error', () => sock.destroy());
      sock.once('close', () => child.stdin.end());
      sock.on('data', meter);
      child.stdout.on('data', meter);
      child.stdout.pipe(sock);
      child.stdin.write(packet);
      sock.pipe(child.stdin);
      const ended = await done;
      children.delete(child);
      sock.destroy();
      if (
        !childError &&
        ended.code === 20 &&
        !ended.signal &&
        receipt === 'M1_PIPE_REFUSED\n'
      ) {
        refused++;
        rejected = true;
        return;
      }
      check(
        !childError &&
          ended.code === 0 &&
          !ended.signal &&
          receipt === 'M1_PIPE_OPEN\nM1_PIPE_CLOSED\n',
      );
      confirmed++;
    } catch {
      if (authorized) rejected = true;
      sock.destroy();
    }
  }
  const server = createServer((sock) => {
    sockets.add(sock);
    sock.once('error', () => sock.destroy());
    sock.once('close', () => sockets.delete(sock));
    const task = serve(sock);
    tasks.add(task);
    task.finally(() => tasks.delete(task));
  });
  server.maxConnections = 8;
  const stopSockets = () => {
    closing = true;
    for (const s of sockets) s.destroy();
    for (const c of children) c.stdin.end();
  };
  controller.signal.addEventListener('abort', stopSockets, { once: true });
  try {
    await completeGuarded(
      async () => {
        original = await getDatabases();
        controller.signal.throwIfAborted();
        server.listen(0, '127.0.0.1');
        await once(server, 'listening', { signal: controller.signal });
        port = server.address().port;
        const url = new URL('postgresql://127.0.0.1');
        url.username = config.user;
        url.password = encodeURIComponent(config.password);
        url.port = String(port);
        url.pathname = '/' + config.db;
        url.searchParams.set('sslmode', 'disable');
        url.searchParams.set('application_name', token);
        const env = localCommandEnvironment();
        Object.assign(env, {
          MIGRATION_DATABASE_URL: url.href,
          PRISMA_HIDE_UPDATE_MESSAGE: '1',
          CHECKPOINT_DISABLE: '1',
          DO_NOT_TRACK: '1',
        });
        await runPrisma(
          [
            'node_modules/prisma/build/index.js',
            'migrate',
            mode,
            '--config',
            'prisma.operator.config.ts',
            ...args,
          ],
          env,
          controller.signal,
        );
      },
      confirmQuiescence,
      controller.signal,
    );
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timer);
    for (const s of signals) process.removeListener(s, abort);
    controller.abort();
  }
  check(confirmed > 0 && !rejected);
  async function confirmQuiescence() {
    closing = true;
    const closed = server.listening
      ? new Promise((res, rej) => server.close((e) => (e ? rej(e) : res())))
      : Promise.resolve();
    stopSockets();
    // End stdin first so the remote shell quiesces; killing the local CLI
    // prematurely is not a positive observation about in-container children.
    try {
      await limit(Promise.all([closed, ...tasks]), cleanLimit);
    } catch {
      for (const child of children) {
        child.stdin.destroy();
        child.kill();
        child.unref();
      }
      throw cleanupError();
    }
    if (port) {
      const probe = createServer();
      probe.listen(port, '127.0.0.1');
      await limit(once(probe, 'listening'), 3000).catch(() => {
        throw cleanupError();
      });
      await new Promise((res, rej) => probe.close((e) => (e ? rej(e) : res())));
    }
    if (original)
      check(JSON.stringify(await getDatabases()) === JSON.stringify(original));
    if (confirmed + refused !== opened) throw cleanupError();
  }
}
