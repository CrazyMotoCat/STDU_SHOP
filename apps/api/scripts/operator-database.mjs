import { completeGuarded } from './operator-finalization.mjs';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { isIPv4 } from 'node:net';
import { Client } from 'pg';
import {
  check,
  identitySQL,
  inspectPostgresOrigin,
  sameIdentity,
  validateIdentity,
  validIdentityInput,
} from './postgres-control.mjs';
import { verifyLineage } from './operator-lineage.mjs';
import { prepareRuntimeRole } from './runtime-role-transaction.mjs';
import { deployOnContainer } from './operator-prisma.mjs';

const envFile = new URL('../../../.env.local', import.meta.url);
const keys = [
  'APP_ENV',
  'POSTGRES_USER',
  'POSTGRES_DB',
  'POSTGRES_HOST_PORT',
  'POSTGRES_PASSWORD',
  'MIGRATION_DATABASE_URL',
  'STDU_RUNTIME_PASSWORD',
];

export function operatorConfig(config) {
  check(config.APP_ENV === 'development');
  const db = config.POSTGRES_DB,
    user = config.POSTGRES_USER,
    password = config.POSTGRES_PASSWORD,
    port = Number(config.POSTGRES_HOST_PORT);
  validIdentityInput(db, user);
  check(
    db !== 'postgres' &&
      user !== 'stdu_runtime' &&
      password?.length >= 16 &&
      config.STDU_RUNTIME_PASSWORD?.length >= 32 &&
      config.STDU_RUNTIME_PASSWORD !== password &&
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      String(port) === config.POSTGRES_HOST_PORT,
  );
  const u = new URL(config.MIGRATION_DATABASE_URL);
  // Never let URL options, authority aliases, socket paths, PG* overrides or
  // separate shadow-database URLs select a different connection for Prisma.
  check(
    ['postgresql:', 'postgres:'].includes(u.protocol) &&
      u.hostname === '127.0.0.1' &&
      u.host === '127.0.0.1:' + port &&
      !u.search &&
      !u.hash &&
      u.pathname === '/' + db &&
      decodeURIComponent(u.username) === user &&
      decodeURIComponent(u.password) === password &&
      !/[?#\s\\]/.test(config.MIGRATION_DATABASE_URL),
  );
  return {
    db,
    user,
    password,
    port,
    runtimePassword: config.STDU_RUNTIME_PASSWORD,
  };
}

export async function inspectOperator({
  snapshot,
  config,
  observe = inspectPostgresOrigin,
}) {
  const { db, user, password, port } = config;
  const authority = await snapshot();
  const container = (authority.resources?.containers ?? []).filter(
    (c) => c.service === 'postgres',
  );
  check(
    container.length === 1 &&
      /^[a-f0-9]{64}$/.test(container[0].id) &&
      authority.states?.postgres?.running &&
      !authority.states.postgres.paused &&
      container[0].ports?.length === 1 &&
      container[0].ports[0].container === '5432/tcp' &&
      container[0].ports[0].host === '127.0.0.1' &&
      Number(container[0].ports[0].port) === port &&
      authority.postgresIdentity,
  );
  const origin = {
    target: authority.target,
    containerId: container[0].id,
    database: db,
    user,
  };
  const verified = await observe(origin);
  sameIdentity(authority.postgresIdentity, verified);
  const client = new Client({
    host: '127.0.0.1',
    port,
    user,
    password,
    database: db,
    ssl: false,
    application_name: 'stdu-local-db-preflight',
    connectionTimeoutMillis: 3500,
    statement_timeout: 5000,
    query_timeout: 6000,
  });
  client.on('error', () => {});
  try {
    await client.connect();
    const verify = async (session) => {
      const row = (await session.query(identitySQL)).rows[0].identity;
      sameIdentity(verified, validateIdentity(row, db, user), true);
    };
    await verify(client);
    const recheck = async () => {
      const next = await snapshot();
      check(
        next.target.daemon === authority.target.daemon &&
          next.target.endpoint === authority.target.endpoint &&
          next.resources.containers.some(
            (c) => c.id === origin.containerId && c.service === 'postgres',
          ) &&
          next.states.postgres.running &&
          !next.states.postgres.paused,
      );
      sameIdentity(verified, next.postgresIdentity);
      sameIdentity(verified, await observe(origin), true);
      await verify(client);
    };
    return { client, verify, recheck, origin, verified };
  } catch (e) {
    await client.end().catch(() => {});
    throw e;
  }
}

export function verifyOperatorArgs(mode, args) {
  check(['dev', 'deploy', 'role'].includes(mode) && Array.isArray(args));
  if (mode !== 'dev') {
    check(args.length === 0);
    return;
  }
  const options = [...args];
  const createOnly = options.indexOf('--create-only');
  if (createOnly !== -1) options.splice(createOnly, 1);
  check(
    options.length === 0 ||
      (options.length === 2 &&
        options[0] === '--name' &&
        typeof options[1] === 'string' &&
        /^[a-z][a-z0-9_]{0,55}$/.test(options[1])),
  );
}
export async function executeOperator(mode, args = [], { signal } = {}) {
  verifyOperatorArgs(mode, args);
  check(!Object.keys(process.env).some((k) => /^PG[A-Z_]/.test(k)));
  const smoke = process.env.STDU_ISOLATED_TEST === '1';
  const local = parseEnv(await readFile(envFile, 'utf8'));
  if (!smoke)
    check(
      keys.every(
        (k) => !Object.hasOwn(process.env, k) || process.env[k] === local[k],
      ),
    );
  const config = operatorConfig(smoke ? process.env : local);
  if (!smoke) for (const key of keys) process.env[key] = local[key];
  const ordinary = smoke
    ? null
    : await import('../../../scripts/docker-target.mjs');
  const snapshot = smoke
    ? (await import('../../../scripts/smoke-project.mjs')).verifySmokeTarget
    : ordinary.verifyOrdinaryTarget;
  const perform = async (initial) => {
    let first = initial;
    const attestation = await inspectOperator({
      snapshot: async () => {
        if (first) {
          const prior = first;
          first = undefined;
          return prior;
        }
        return snapshot();
      },
      config,
    });
    const { client } = attestation;
    await completeGuarded(
      async () => {
        const verify = async (c) => {
          check(c === client);
          signal?.throwIfAborted();
          await attestation.recheck();
          await verifyLineage(client, mode);
          signal?.throwIfAborted();
        };
        if (mode === 'role')
          await prepareRuntimeRole(client, config.runtimePassword, verify);
        else {
          await verify(client);
          const addr = (
            await client.query(
              'SELECT pg_catalog.host(pg_catalog.inet_server_addr()) AS addr',
            )
          ).rows[0].addr;
          check(isIPv4(addr) && !addr.startsWith('127.'));
          await deployOnContainer({
            attestation,
            config,
            addr,
            mode,
            args,
            signal,
          });
          await verify(client);
        }
      },
      () => client.end(),
      signal,
    );
  };
  signal?.throwIfAborted();
  if (smoke) await perform();
  else await ordinary.withVerifiedOrdinaryTarget(perform);
  signal?.throwIfAborted();
}
export async function runOperator(mode, args = process.argv.slice(2)) {
  try {
    await executeOperator(mode, args);
    console.log(
      mode === 'role'
        ? 'PASS stdu_runtime role prepared on verified local PostgreSQL.'
        : 'PASS Prisma ' + mode + ' on verified local PostgreSQL.',
    );
  } catch (error) {
    if (error?.code === 'M1_DB_CLEANUP_UNCONFIRMED')
      console.error(
        'Local database command stopped; transport cleanup unconfirmed. Verify the owned stand before retrying.',
      );
    console.error(
      'Local database operation refused or failed. Check the owned target receipt, database identity and migration history. No alternate target was used.',
    );
    process.exitCode = 1;
  }
}
