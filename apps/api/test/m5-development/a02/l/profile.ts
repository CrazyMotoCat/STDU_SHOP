import type { Redis } from 'ioredis';
import { readConfig } from '../../../../src/config.js';
import type { A02LReceipt } from './install/ownership.js';
export const A02_L_DEV_RECEIPT = Symbol('A02_L_DEV_RECEIPT');
export type RedisProof = { port: number; key: string; nonce: string };
function deny(): never {
  throw new Error('M5_A02_L_ISOLATED_TARGET_REQUIRED');
}
export function assertA02LProfile(
  upgradeReceipt: A02LReceipt,
  redis: RedisProof,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    !upgradeReceipt ||
    typeof upgradeReceipt !== 'object' ||
    Reflect.ownKeys(upgradeReceipt).length !== 2 ||
    !Object.hasOwn(upgradeReceipt, 'c') ||
    !Object.hasOwn(upgradeReceipt, 'lNonce') ||
    !upgradeReceipt.c ||
    typeof upgradeReceipt.c !== 'object' ||
    Reflect.ownKeys(upgradeReceipt.c).length !== 2 ||
    !Object.hasOwn(upgradeReceipt.c, 'a02') ||
    !Object.hasOwn(upgradeReceipt.c, 'cNonce') ||
    !upgradeReceipt.c.a02 ||
    typeof upgradeReceipt.c.a02 !== 'object' ||
    Reflect.ownKeys(upgradeReceipt.c.a02).length !== 2 ||
    !Object.hasOwn(upgradeReceipt.c.a02, 'a01') ||
    !Object.hasOwn(upgradeReceipt.c.a02, 'a02Nonce') ||
    !upgradeReceipt.c.a02.a01 ||
    typeof upgradeReceipt.c.a02.a01 !== 'object' ||
    !redis ||
    typeof redis !== 'object'
  )
    return deny();
  const receipt = upgradeReceipt.c.a02.a01;
  const nonces = [
    receipt.markerNonce,
    upgradeReceipt.c.a02.a02Nonce,
    upgradeReceipt.c.cNonce,
    upgradeReceipt.lNonce,
  ];
  if (
    nonces.some((n) => typeof n !== 'string' || !/^[a-f0-9]{64}$/.test(n)) ||
    new Set(nonces).size !== 4
  )
    return deny();
  if (
    env.APP_ENV !== 'development' ||
    env.NODE_ENV !== 'test' ||
    env.M5_DEVELOPMENT_ISOLATED !== 'a02-l-v1' ||
    Object.keys(env).some(
      (k) =>
        /^M46_|^M4_ISOLATED|^SEC_API_|^PG[A-Z0-9_]+$|^MIGRATION_DATABASE_URL$|^(?:OWNER|FIXTURE)_DATABASE_URL$|^M5_A0[12](?:_[CL])?_RECEIPT_FILE$/.test(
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
        reject(new Error('M5_A02_L_ISOLATED_TARGET_REQUIRED'));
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
