// Test-harness adapters only: no CLI, no generic environment override, no
// operator DSN fallback. Each adapter validates its creator's independent route.
import { readFile, realpath, lstat, readlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import {
  check,
  identitySQL,
  inspectPostgresOrigin,
  sameIdentity,
  validateIdentity,
} from './postgres-control.mjs';
import { prepareRuntimeRole } from './runtime-role-transaction.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
function fixtureUrl(uri) {
  const u = new URL(uri);
  check(
    ['postgres:', 'postgresql:'].includes(u.protocol) &&
      !u.search &&
      !u.hash &&
      /^[a-z_][a-z0-9_]{0,62}$/.test(u.pathname.slice(1)) &&
      /^[a-z_][a-z0-9_]{0,62}$/.test(u.username) &&
      u.password.length >= 32,
  );
  return u;
}
async function ownedSession(uri, password, prove) {
  const u = fixtureUrl(uri);
  const c = new Client({
    connectionString: uri,
    ssl: false,
    application_name: 'stdu-owned-fixture',
    connectionTimeoutMillis: 3000,
    query_timeout: 6000,
    statement_timeout: 5000,
  });
  c.on('error', () => {});
  try {
    await c.connect();
    await prepareRuntimeRole(c, password, async (s) => {
      const f = validateIdentity(
        (await s.query(identitySQL)).rows[0].identity,
        u.pathname.slice(1),
        u.username,
      );
      await prove(s, f, u);
    });
  } finally {
    await c.end().catch(() => {});
  }
}

export async function prepareComposeFixtureRole(compose, env, uri, password) {
  const u = fixtureUrl(uri),
    db = u.pathname.slice(1);
  check(
    u.hostname === '127.0.0.1' &&
      u.username === 'postgres' &&
      /^(?:stdu_r1_00[678]b_test|stdu_r1_010b_test|stdu_sec_api_02_test)$/.test(
        db,
      ),
  );
  // These callers have just started their own one-time project using freshly
  // generated credentials. Obtain identity through its independent Unix socket.
  const oracle = () =>
    compose(
      [
        'exec',
        '-T',
        'postgres',
        'psql',
        '-XAtw',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        '/var/run/postgresql',
        '-p',
        '5432',
        '-U',
        'postgres',
        '-d',
        db,
        '-c',
        identitySQL,
      ],
      env,
    );
  const expected = validateIdentity(JSON.parse(await oracle()), db, 'postgres');
  await ownedSession(uri, password, async (_s, f) =>
    sameIdentity(expected, f, true),
  );
}
export async function prepareLeasedFixtureRole(lease, uri, password) {
  const { workerLease } = await import('./r1-002b-owned-containers.mjs');
  const actual = await workerLease(root, basename(lease.dir));
  const l = JSON.parse(await readFile(join(actual.dir, 'ledger.json'), 'utf8'));
  const r = l.resources.find((x) => x.role === 'pg');
  const u = fixtureUrl(uri);
  check(
    actual.dir === lease.dir &&
      u.hostname === '127.0.0.1' &&
      Number(u.port) === r.port &&
      u.username === 'postgres' &&
      u.pathname === '/postgres',
  );
  const expected = await inspectPostgresOrigin({
    target: l.target,
    containerId: r.id,
    database: 'postgres',
    user: 'postgres',
  });
  await ownedSession(uri, password, async (_s, f) =>
    sameIdentity(expected, f, true),
  );
}
export async function prepareNativeFixtureRole(pgData, uri, password) {
  const u = fixtureUrl(uri);
  check(
    u.hostname === '127.0.0.1' &&
      Number(u.port) > 1024 &&
      pgData &&
      (await realpath(pgData)) === pgData &&
      !(await lstat(pgData)).isSymbolicLink(),
  );
  const record = async () => {
    const p = (await readFile(join(pgData, 'postmaster.pid'), 'utf8')).split(
      /\r?\n/,
    );
    check(
      /^[1-9][0-9]*$/.test(p[0]) &&
        p[1] === pgData &&
        Number(p[3]) === Number(u.port) &&
        p[7]?.trim() === 'ready',
    );
    return [p[0], p[1], p[2], p[3]];
  };
  const expected = JSON.stringify(await record());
  await ownedSession(uri, password, async (s, f) => {
    const {
      rows: [row],
    } = await s.query(
      "SELECT pg_catalog.current_setting('data_directory') AS dir, pg_catalog.host(pg_catalog.inet_server_addr()) AS host",
    );
    check(
      row.dir === pgData &&
        row.host === '127.0.0.1' &&
        JSON.stringify(await record()) === expected,
    );
    const [postmaster, , start] = JSON.parse(expected);
    check(Math.abs(Math.trunc(Number(f.started)) - Number(start)) <= 1);
    if (process.platform === 'linux') {
      const backend = (
        await s.query('SELECT pg_catalog.pg_backend_pid() AS pid')
      ).rows[0].pid;
      check(
        (await readlink('/proc/' + postmaster + '/cwd')) === pgData &&
          new RegExp('^PPid:\\s+' + postmaster + '$', 'm').test(
            await readFile('/proc/' + backend + '/status', 'utf8'),
          ),
      );
    }
  });
}
export async function prepareNetworkFixtureRole(uri, password) {
  const u = fixtureUrl(uri),
    db = u.pathname.slice(1);
  const service = {
    stdu_r1_010c_e2e: 'postgres',
    stdu_m46_isolated: 'm46-postgres',
  }[db];
  // The sealed initializer runs inside its creator's private compose network;
  // the route and one-time owner credential are fixed by that creator, not
  // independently configurable connection targets on the operator CLI.
  check(
    service &&
      u.hostname === service &&
      u.username === 'postgres' &&
      (!u.port || u.port === '5432'),
  );
  const boundary = await lstat('/.dockerenv');
  check(
    process.platform === 'linux' &&
      boundary.isFile() &&
      !boundary.isSymbolicLink() &&
      boundary.uid === 0,
  );
  const local = new Set(
    Object.values(networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => i.address),
  );
  const addrs = await lookup(service, { all: true });
  await ownedSession(uri, password, async (s) => {
    const {
      rows: [r],
    } =
      await s.query(`SELECT pg_catalog.host(pg_catalog.inet_server_addr()) AS addr, pg_catalog.host(pg_catalog.inet_client_addr()) AS peer,
      NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname NOT IN ('information_schema','public') AND nspname !~ '^pg_')
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relnamespace='public'::pg_catalog.regnamespace) AS fresh`);
    check(
      addrs.length === 1 &&
        r.addr === addrs[0].address &&
        local.has(r.peer) &&
        r.fresh,
    );
  });
}
