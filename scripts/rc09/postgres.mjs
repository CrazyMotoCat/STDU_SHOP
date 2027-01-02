// Clusters are invented here. No existing instance, URI, archive path or key is accepted.
import assert from 'node:assert/strict';
import { startOwned } from '../m2-final/owned-process.mjs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { child, put, LIMIT } from './storage.mjs';
import { hash } from './bundle.mjs';
import { canonicalSchema } from './schema.mjs';
export const root = fileURLToPath(new URL('../../', import.meta.url));
export function environment(home) {
  return {
    PATH: process.env.PATH,
    HOME: home.path,
    LC_ALL: 'C',
    TZ: 'UTC',
    CI: '1',
    CHECKPOINT_DISABLE: '1',
    DO_NOT_TRACK: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    ...(process.env.LD_LIBRARY_PATH
      ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }
      : {}),
  };
}
let uncertainty = false;
const active = new Set();
const finish = async (owner) => {
  try {
    return await owner.stop();
  } catch (e) {
    uncertainty = true;
    throw e;
  }
};
export const stopCommands = () => {
  for (const owner of active) void finish(owner).catch(() => {});
};
export const processCleanupCertain = () => !uncertainty;
export async function run(
  path,
  args,
  env,
  { input, cwd, timeout = 90000 } = {},
) {
  // The existing Linux subreaper owns grandchildren as well as a command PID.
  // Never emit raw stdout (dump bytes); allow only a bounded synthetic error tail.
  const owner = startOwned(path, args, {
    env,
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  active.add(owner);
  let timer,
    overflow = false,
    total = 0,
    stderr = '',
    readOnly = false;
  const chunks = [];
  owner.p.stdout.on('data', (b) => {
    total += b.length;
    if (total <= LIMIT) chunks.push(b);
    else {
      overflow = true;
      void owner.stop().catch(() => {
        uncertainty = true;
      });
    }
  });
  owner.p.stderr.on('data', (b) => {
    const s = stderr + b;
    readOnly ||= /read-only transaction/i.test(s);
    stderr = s.slice(-2000);
  });
  owner.p.stdin.on('error', () => {});
  owner.p.stdin.end(input);
  try {
    const result = await Promise.race([
      owner.closed,
      new Promise((_, no) => {
        timer = setTimeout(() => no(Error('owned command deadline')), timeout);
      }),
    ]);
    if (result.error || result.signal || result.code === 125)
      uncertainty = true;
    if (result.code !== 0 || result.signal || result.error || overflow)
      throw Error(
        path.split('/').pop() +
          ' failed: ' +
          (readOnly ? 'read-only transaction' : stderr.slice(-1100)),
      );
    return Buffer.concat(chunks, total);
  } finally {
    clearTimeout(timer);
    active.delete(owner);
    await finish(owner);
  }
}
export async function version(bin, env) {
  for (const n of ['postgres', 'initdb', 'pg_dump', 'pg_restore', 'psql']) {
    assert.match(
      (await run(join(bin, n), ['--version'], env)).toString(),
      /\b18\.6(?:\s|$)/,
      'pinned PG18.6 required',
    );
  }
}
const flags =
  'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
export class Cluster {
  constructor(base, n, bin, env, tracked) {
    this.bin = resolve(bin);
    this.env = env;
    this.dir = child(base, n);
    tracked.push(this.dir);
    this.data = child(this.dir, 'data');
    tracked.push(this.data);
    this.socket = child(this.dir, 'socket');
    tracked.push(this.socket);
  }
  async start() {
    this.data.check();
    this.socket.check();
    await run(
      join(this.bin, 'initdb'),
      [
        '-D',
        this.data.path,
        '-U',
        'rc09_admin',
        '--auth-local=trust',
        '--auth-host=reject',
        '--encoding=UTF8',
        '--locale=C',
      ],
      this.env,
    );
    const server = startOwned(
      join(this.bin, 'postgres'),
      [
        '-D',
        this.data.path,
        '-k',
        this.socket.path,
        '-p',
        '5432',
        '-c',
        'listen_addresses=',
        '-c',
        'unix_socket_permissions=0700',
        '-c',
        'logging_collector=off',
      ],
      { env: this.env, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    this.owner = server;
    const p = server.p;
    let log = '';
    p.stderr.on('data', (d) => {
      log = (log + d).slice(-1200);
    });
    let ready = false;
    for (let i = 0; i < 150; i++) {
      if (p.exitCode !== null || p.signalCode) break;
      try {
        if ((await this.sql('postgres', 'SELECT 1')) === '1') {
          ready = true;
          break;
        }
      } catch {
        /* The socket may not be ready yet. */
      }
      await delay(50);
    }
    assert(ready, 'private PG did not start: ' + log);
    this.id = await this.sql(
      'postgres',
      'SELECT system_identifier FROM pg_control_system()',
    );
    assert.match(this.id, /^[0-9]{12,21}$/);
    this.ready = true;
    await this.sql('postgres', 'CREATE ROLE stdu_runtime ' + flags);
  }
  async stop() {
    if (!this.owner) return;
    const owner = this.owner,
      p = owner.p;
    const unexpectedlyExited = p.exitCode !== null || p.signalCode !== null;
    const r = await owner.stop();
    this.owner = null;
    // 143 is the verified subreaper acknowledgment of the requested SIGTERM:
    // it has reaped *all* descendants. A spontaneous exit after readiness never passes.
    if (this.ready)
      assert(
        !unexpectedlyExited && r.code === 143 && !r.signal && !r.error,
        'unconfirmed PostgreSQL lifecycle',
      );
    assert(
      !r.error && !r.signal && r.code !== 125,
      'unconfirmed process containment',
    );
  }
  async schemaReplayReference(db, archive, original) {
    // pg_get_indexdef's emitted array cast may reparse to an equivalent, differently
    // spelled expression. Do not edit SQL or omit the index. The caller only passes
    // a fully authenticated, receipt-matched test archive. Before creating a DB,
    // verify its entire original DDL and TOC against the independent source witness.
    assert(db === 'stdu_a' || db === 'stdu_b');
    const renderer = (args, input) =>
      run(join(this.bin, 'pg_restore'), args, this.env, { input });
    const { shape } = await canonicalSchema(
      archive,
      renderer,
      processCleanupCertain,
    );
    assert.deepEqual(
      shape,
      original,
      'authenticated full archive schema differs from source schema',
    );
    // Use native dependency order, NOT alphabetical inspection order, for execution.
    // The full archive is read-only here: render schema only; no rows or caller SQL.
    const sourceDDL = await renderer(
      ['--schema-only', '--file=-', '--restrict-key=RC09REFERENCESQL'],
      archive,
    );
    const reference = db === 'stdu_a' ? 'stdu_schema_a' : 'stdu_schema_b';
    await this.sql(
      'postgres',
      'CREATE DATABASE ' + reference + ' TEMPLATE template0',
    );
    await run(
      join(this.bin, 'psql'),
      [
        ...this.args(reference),
        '-X',
        '-q',
        '--single-transaction',
        '-v',
        'ON_ERROR_STOP=1',
        '--file=-',
      ],
      this.env,
      { input: sourceDDL },
    );
    assert.equal(
      await this.sql(reference, 'SELECT count(*) FROM file_version'),
      '0',
      'reference must contain schema only',
    );
    const parsed = await this.schemaShape(reference);
    assert.equal(
      parsed.toc,
      original.toc,
      'reference changed object inventory',
    );
    assert.equal(
      parsed.entries,
      original.entries,
      'reference changed object count',
    );
    return parsed;
  }
  async schemaShape(db) {
    const archive = await run(
      join(this.bin, 'pg_dump'),
      [...this.args(db), '--schema-only', '--format=custom', '--compress=none'],
      this.env,
    );
    const { shape, sql } = await canonicalSchema(
      archive,
      (args, input) =>
        run(join(this.bin, 'pg_restore'), args, this.env, { input }),
      processCleanupCertain,
    );
    this.schemaTexts ??= new Map();
    this.schemaTexts.set(db, sql);
    return shape;
  }
  async schema(db) {
    // Identical pinned pg_dump, no random psql framing token. This SQL is only
    // hashed, never executed. The custom-format archive remains the restore source.
    return hash(
      await run(
        join(this.bin, 'pg_dump'),
        [...this.args(db), '--schema-only', '--restrict-key=RC09TESTSCHEMA'],
        this.env,
      ),
    );
  }
  args(db) {
    assert(
      [
        'postgres',
        'stdu_a',
        'stdu_b',
        'stdu_target',
        'stdu_control',
        'stdu_schema_a',
        'stdu_schema_b',
      ].includes(db),
    );
    this.socket.check();
    return [
      '-h',
      this.socket.path,
      '-p',
      '5432',
      '-U',
      'rc09_admin',
      '-d',
      db,
      '-w',
    ];
  }
  async sql(db, text) {
    return (
      await run(
        join(this.bin, 'psql'),
        [...this.args(db), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
        this.env,
        { input: text + '\n' },
      )
    )
      .toString()
      .trim();
  }
  async prepareSource(home) {
    await this.sql('postgres', 'CREATE DATABASE stdu_a TEMPLATE template0');
    // A standalone config avoids importing operator .env or a live DSN.
    const prisma = join(root, 'apps/api/prisma');
    put(
      home,
      'prisma.config.mjs',
      Buffer.from(
        'export default {schema:' +
          JSON.stringify(join(prisma, 'schema.prisma')) +
          ',migrations:{path:' +
          JSON.stringify(join(prisma, 'migrations')) +
          '},datasource:{url:process.env.RC09_SYNTHETIC_DSN}};',
      ),
    );
    await run(
      process.execPath,
      [
        join(root, 'apps/api/node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        join(home.path, 'prisma.config.mjs'),
      ],
      {
        ...this.env,
        RC09_SYNTHETIC_DSN:
          'postgresql://rc09_admin@localhost:5432/stdu_a?host=' +
          encodeURIComponent(this.socket.path) +
          '&schema=public',
      },
      { cwd: home.path, timeout: 140000 },
    );
    await this.sql('postgres', 'CREATE DATABASE stdu_b TEMPLATE stdu_a');
  }
  async prepareTarget() {
    await this.sql(
      'postgres',
      'CREATE ROLE stdu_catalog_document_scanner ' +
        flags +
        '; CREATE DATABASE stdu_target TEMPLATE template0',
    );
    this.emptySchema = await this.schema('stdu_target');
  }
  async targetState() {
    return this.sql(
      'stdu_target',
      "SELECT json_build_array((SELECT system_identifier::text FROM pg_control_system()),current_database(),(SELECT count(*) FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('information_schema','public')),(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'),(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()))",
    );
  }
  async dump(db) {
    return run(
      join(this.bin, 'pg_dump'),
      [...this.args(db), '--format=custom', '--compress=none'],
      this.env,
    );
  }
  async restore(dump) {
    await run(
      join(this.bin, 'pg_restore'),
      [...this.args('stdu_target'), '--single-transaction', '--exit-on-error'],
      this.env,
      { input: dump },
    );
  }
}
