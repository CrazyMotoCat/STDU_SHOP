// Clusters are invented here. No existing instance, URI, archive path or key is accepted.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { child, put, LIMIT } from './storage.mjs';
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
export function run(path, args, env, { input, cwd, timeout = 90000 } = {}) {
  return new Promise((ok, no) => {
    const sub = execFile(
      path,
      args,
      { env, cwd, timeout, encoding: 'buffer', maxBuffer: LIMIT },
      (error, out, err) =>
        error
          ? no(
              new Error(
                path.split('/').pop() +
                  ' failed: ' +
                  err.toString().slice(-1100),
              ),
            )
          : ok(out),
    );
    sub.stdin.on('error', () => {});
    sub.stdin.end(input);
  });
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
    const p = spawn(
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
    this.sub = p;
    this.closed = once(p, 'exit');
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
        // Socket/instance may not be ready yet.
      }
      await delay(50);
    }
    assert(ready, 'private PG did not start: ' + log);
    this.id = await this.sql(
      'postgres',
      'SELECT system_identifier FROM pg_control_system()',
    );
    assert.match(this.id, /^[0-9]{12,21}$/);
    await this.sql('postgres', 'CREATE ROLE stdu_runtime ' + flags);
  }
  async stop() {
    if (!this.sub || this.sub.exitCode !== null || this.sub.signalCode) return;
    const p = this.sub;
    p.kill('SIGINT');
    let timer;
    try {
      await Promise.race([
        this.closed,
        new Promise((_, no) => {
          timer = setTimeout(() => no(Error('owned PG stop timeout')), 15000);
        }),
      ]);
    } catch {
      p.kill('SIGKILL');
      await this.closed;
      throw Error('unclean owned PG shutdown');
    } finally {
      clearTimeout(timer);
    }
  }
  args(db) {
    assert(['postgres', 'stdu_a', 'stdu_b', 'stdu_target'].includes(db));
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
