import type { Redis } from 'ioredis';
import { readConfig } from '../../src/config.js';
import type { M5DevInstanceReceipt } from './install/ownership.js';
export const M5_DEV_RECEIPT = Symbol('M5_DEV_RECEIPT');
export type RedisProof = { port: number; key: string; nonce: string };
function deny(): never {
  throw new Error('M5_A01_ISOLATED_TARGET_REQUIRED');
}
export function assertM5Profile(
  receipt: M5DevInstanceReceipt,
  redis: RedisProof,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    env.APP_ENV !== 'development' ||
    env.NODE_ENV !== 'test' ||
    env.M5_DEVELOPMENT_ISOLATED !== 'a01-v1' ||
    Object.keys(env).some(
      (k) =>
        /^M46_|^M4_ISOLATED|^SEC_API_|^PG[A-Z0-9_]+$|^MIGRATION_DATABASE_URL$|^(?:OWNER|FIXTURE)_DATABASE_URL$/.test(
          k,
        ) && env[k] !== undefined,
    ) ||
    env.TRUSTED_PROXY_ADDRESS ||
    env.INQUIRY_PUBLIC_ENABLED === 'true' ||
    env.STAFF_CONTAINER_BIND ||
    (env.DATABASE_URL &&
      env.STAFF_DATABASE_URL &&
      env.DATABASE_URL !== env.STAFF_DATABASE_URL)
  )
    return deny();
  if (
    receipt.host !== '127.0.0.1' ||
    receipt.databaseName !== 'stdu_m5_a01_test' ||
    receipt.runtimeRole !== 'stdu_runtime' ||
    receipt.ownerRole !== 'postgres' ||
    receipt.fixtureRole !== 'm5dev_fixture' ||
    !Number.isInteger(receipt.port) ||
    receipt.port < 1 ||
    receipt.port > 65535 ||
    !Number.isInteger(redis.port) ||
    redis.port < 1 ||
    redis.port > 65535 ||
    redis.key !== 'stdu:m5dev:' + receipt.runId + ':owner' ||
    !/^[a-f0-9]{64}$/.test(redis.nonce)
  )
    return deny();
  let db: URL, cache: URL;
  try {
    const c = readConfig(env);
    if (
      c.cookieProfile !== 'loopback' ||
      c.host !== '127.0.0.1' ||
      c.port !== 3001 ||
      c.inquiryPublicEnabled
    )
      return deny();
    db = new URL(c.databaseUrl);
    cache = new URL(c.redisUrl);
  } catch {
    return deny();
  }
  if (
    !['postgresql:', 'postgres:'].includes(db.protocol) ||
    db.hostname !== receipt.host ||
    Number(db.port) !== receipt.port ||
    db.username !== receipt.runtimeRole ||
    db.pathname !== '/' + receipt.databaseName ||
    db.password.length < 32 ||
    db.search ||
    db.hash ||
    cache.protocol !== 'redis:' ||
    !['', 'default'].includes(cache.username) ||
    cache.password.length < 32 ||
    cache.hostname !== '127.0.0.1' ||
    Number(cache.port) !== redis.port ||
    !['', '/', '/0'].includes(cache.pathname) ||
    cache.search ||
    cache.hash
  )
    return deny();
}
export async function assertRedisProof(redis: Redis, proof: RedisProof) {
  if (redis.status !== 'ready') {
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        redis.off('ready', ready);
        redis.off('error', error);
      };
      const ready = () => {
        finish();
        resolve();
      };
      const error = () => {
        finish();
        reject(new Error('M5_A01_ISOLATED_TARGET_REQUIRED'));
      };
      const timer = setTimeout(error, 4000);
      redis.once('ready', ready);
      redis.once('error', error);
      if (redis.status === 'ready') ready();
    });
  }
  const reply = await redis.multi().get(proof.key).pttl(proof.key).exec();
  if (
    !reply ||
    reply.length !== 2 ||
    reply[0]?.[0] ||
    reply[0]?.[1] !== proof.nonce ||
    reply[1]?.[0] ||
    typeof reply[1]?.[1] !== 'number' ||
    reply[1][1] <= 0
  )
    return deny();
}
