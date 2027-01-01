import { createHash } from 'node:crypto';
import { Client } from 'pg';
import { Redis } from 'ioredis';

const database = 'stdu_r1_008b_test';
const deny = () => {
  throw new Error(
    'Fresh, single-use M23 disposable stand ownership was not established.',
  );
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
export const markTtlSeconds = 600;
export function m23Markers(nonce) {
  if (typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) deny();
  return {
    database: 'stdu:m23:pg:' + hash('pg:' + nonce),
    redisKey: 'stdu:m23:proof:' + hash('key:' + nonce),
    redisValue: hash('redis:' + nonce),
  };
}
function targets(env) {
  if (
    env.SUPPLIER_INGESTION_WORKER_ENABLED !== 'false' ||
    env.APP_ENV !== 'production' ||
    env.COOKIE_PROFILE !== 'https' ||
    env.M23_TEST_ENABLED !== 'true' ||
    env.R1_009A_TEST_ENABLED !== 'true' ||
    env.R1_008B_TEST_ENABLED !== 'true'
  )
    deny();
  let owner, runtime, redis, python, web;
  try {
    [owner, runtime, redis, python, web] = [
      env.MIGRATION_DATABASE_URL,
      env.STAFF_DATABASE_URL,
      env.REDIS_URL,
      env.SUPPLIER_INGESTION_URL,
      env.R1_009A_WEB_ORIGIN,
    ].map((s) => new URL(s));
  } catch {
    deny();
  }
  // Five identities, four distinct OS-assigned nondefault loopback ports. No
  // URL option may reroute libpq or select an unexpected Redis database.
  const blocked = [3000, 3001, 5432, 6379, 8000];
  if (
    [owner, runtime, redis, python, web].some(
      (u) =>
        u.hostname !== '127.0.0.1' ||
        Number(u.port) < 1025 ||
        blocked.includes(Number(u.port)) ||
        u.search ||
        u.hash,
    )
  )
    deny();
  if (
    owner.protocol !== 'postgresql:' ||
    runtime.protocol !== owner.protocol ||
    owner.port !== runtime.port ||
    owner.username !== 'postgres' ||
    runtime.username !== 'stdu_runtime' ||
    owner.pathname !== '/' + database ||
    runtime.pathname !== owner.pathname ||
    [owner, runtime, redis].some((u) => u.password.length < 32)
  )
    deny();
  if (
    redis.protocol !== 'redis:' ||
    redis.username !== 'default' ||
    redis.pathname !== '/0' ||
    python.protocol !== 'http:' ||
    web.protocol !== 'https:' ||
    [python, web].some((u) => u.username || u.password || u.pathname !== '/')
  )
    deny();
  if (
    new Set([owner.port, redis.port, python.port, web.port]).size !== 4 ||
    owner.port !== env.R1_008B_TEST_PG_PORT ||
    redis.port !== env.R1_008B_TEST_REDIS_PORT ||
    web.origin !== env.STAFF_ORIGINS ||
    web.origin !== env.PUBLIC_WEB_ORIGIN ||
    env.TRUSTED_PROXY_ADDRESS !== '127.0.0.1'
  )
    deny();
  return { owner, runtime, redis };
}

// Read both actual connection targets, including the restricted runtime role,
// before starting Nest or creating any account/business record. The DB marker
// is read-only to the application; no ACLs are added. Consume only this run's
// exact Redis marker after all read-only checks have succeeded.
export async function assertM23RuntimeOwned(env = process.env) {
  const { owner, runtime, redis } = targets(env),
    mark = m23Markers(env.M23_TEST_RUN_PROOF);
  async function check(url, role) {
    const c = new Client({
      connectionString: url.href,
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
      statement_timeout: 3000,
      options: '-c default_transaction_read_only=on',
    });
    c.on('error', () => {});
    try {
      await c.connect();
      const { rows } = await c.query(
        `SELECT current_database() AS name,current_user::text AS role,shobj_description(oid,'pg_database') AS marker,pg_postmaster_start_time()::text AS boot FROM pg_database WHERE datname=current_database()`,
      );
      const r = rows[0];
      if (
        rows.length !== 1 ||
        r.name !== database ||
        r.role !== role ||
        r.marker !== mark.database
      )
        deny();
      if (role === 'postgres') {
        const proof = await c.query(
          "SELECT value FROM r1_008b_runtime_sentinel.marker WHERE key='preserved'",
        );
        if (
          proof.rows.length !== 1 ||
          proof.rows[0].value !== 'disposable test database only'
        )
          deny();
      }
      return r.boot;
    } finally {
      await c.end().catch(() => {});
    }
  }
  try {
    const pgBoot = await check(owner, 'postgres');
    if (pgBoot !== (await check(runtime, 'stdu_runtime'))) deny();
    const r = new Redis(redis.href, {
      lazyConnect: true,
      connectTimeout: 3000,
      commandTimeout: 3000,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
    });
    r.on('error', () => {});
    try {
      await r.connect();
      const value = await r.get(mark.redisKey);
      const ttl = await r.pttl(mark.redisKey);
      if (value !== mark.redisValue || ttl <= 0 || ttl > markTtlSeconds * 1000)
        deny();
      const claimed = await r.eval(
        "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",
        1,
        mark.redisKey,
        mark.redisValue,
      );
      if (claimed !== 1) deny();
    } finally {
      r.disconnect();
    }
  } catch {
    deny();
  }
}
