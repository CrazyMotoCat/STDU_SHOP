import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import { expect } from 'vitest';
import { createApiApp } from '../src/app.factory.js';
import { DATABASE } from '../src/database/database.module.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { IdentityCrypto } from '../src/identity/crypto.js';

export type Obj = Record<string, unknown>;
export type Result = { status: number; body: Obj; headers: Headers };
export type Kind = 'SERVICE' | 'PANEL' | 'ARTICLE' | 'CASE';
export type Receipt = {
  id: string;
  version: number;
  currentDraftRevisionId: string | null;
  publishedRevisionId: string | null;
  latestRevisionId: string;
  latestRevisionNo: number;
  state: string;
};

const origin = 'http://127.0.0.1:3000';
export const staffPages = '/v1/staff/content/pages';
export const publicContent = '/v1/public/content';
export const contentRead = 'content.pages.read';
export const contentWrite = 'content.pages.write';
export const contentPublish = 'content.pages.publish';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function obj(value: unknown): Obj {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected object in content runtime response');
  return value as Obj;
}
export function arr(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected response array');
  return value;
}
export function str(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected response string');
  return value;
}
export function data(result: Result): Obj {
  return obj(result.body.data);
}
export function exactKeys(value: unknown, keys: string[]) {
  expect(Object.keys(obj(value)).sort()).toEqual([...keys].sort());
}
export function http(result: Result, status: number, errorCode?: string) {
  expect(result.status, 'HTTP status; code=' + String(result.body.code)).toBe(
    status,
  );
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  expect(result.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  const requestId = result.headers.get('x-request-id');
  expect(requestId).toMatch(uuid);
  if (errorCode) {
    expect(result.body.code).toBe(errorCode);
    expect(result.body.requestId).toBe(requestId);
    expect(
      Object.keys(result.body).every((key) =>
        ['code', 'message', 'requestId', 'fields'].includes(key),
      ),
    ).toBe(true);
    expect(typeof result.body.message).toBe('string');
    if (result.body.fields !== undefined) {
      expect(arr(result.body.fields).length).toBeLessThanOrEqual(100);
      for (const field of arr(result.body.fields))
        exactKeys(field, ['field', 'code']);
    }
  } else {
    exactKeys(result.body, ['data', 'meta']);
    expect(obj(result.body.meta).requestId).toBe(requestId);
  }
  return result;
}
export function receipt(result: Result, status = 200): Receipt {
  http(result, status);
  const d = data(result);
  exactKeys(d, [
    'id',
    'version',
    'currentDraftRevisionId',
    'publishedRevisionId',
    'latestRevisionId',
    'latestRevisionNo',
    'state',
  ]);
  for (const key of ['id', 'latestRevisionId']) expect(d[key]).toMatch(uuid);
  for (const key of ['currentDraftRevisionId', 'publishedRevisionId'])
    if (d[key] !== null) expect(d[key]).toMatch(uuid);
  expect(Number.isInteger(d.version)).toBe(true);
  expect(Number.isInteger(d.latestRevisionNo)).toBe(true);
  return d as unknown as Receipt;
}
export function publicOnly(result: Result, markers: string[] = []) {
  const forbidden =
    /^(?:id|.*uuid.*|.*revision.*|.*version.*|.*sourceReference.*|.*approvalReference.*|.*actor.*|.*author.*|.*audit.*|.*fileId.*|.*storage.*|.*offer.*|.*cost.*|.*password.*)$/i;
  function visit(value: unknown) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object')
      for (const [k, child] of Object.entries(value)) {
        expect(k).not.toMatch(forbidden);
        visit(child);
      }
  }
  visit(result.body.data);
  const encoded = JSON.stringify(result.body.data);
  for (const marker of markers) expect(encoded).not.toContain(marker);
}
export function cursor(tuple: Obj): string {
  return Buffer.from(JSON.stringify(tuple), 'utf8').toString('base64url');
}
export function nextCursor(value: unknown): string | null {
  const c = obj(value).nextCursor;
  if (c === null) return null;
  expect(c).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
  return str(c);
}
export function parseCursor(value: string) {
  return obj(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
}
export function epochMicros(value: string): string {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match) throw new Error('Expected exact date-time with UTC/offset');
  const millis = Date.parse(match[1]! + match[3]!);
  if (!Number.isFinite(millis)) throw new Error('Invalid timestamp');
  return (
    BigInt(millis) * 1000n +
    BigInt((match[2] ?? '').padEnd(6, '0'))
  ).toString();
}

type RequestOptions = {
  csrf?: string | null;
  origin?: string | null;
  raw?: string | Uint8Array;
  contentType?: string;
  encoding?: string;
};
export class Agent {
  private readonly cookies = new Map<string, string>();
  constructor(readonly baseUrl: string) {}

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => k + '=' + v).join('; ');
  }
  importCookieHeader(header: string) {
    for (const pair of header.split('; ')) {
      const i = pair.indexOf('=');
      if (i > 0) this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
  }
  async request(
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<Result> {
    const url = new URL(path, this.baseUrl);
    if (!path.startsWith('/v1/') || url.origin !== this.baseUrl)
      throw new Error('Refusing non-local runtime test request');
    const headers = new Headers();
    if (options.origin !== null)
      headers.set('Origin', options.origin ?? origin);
    if (this.cookies.size) headers.set('Cookie', this.cookieHeader());
    if (body !== undefined || options.raw !== undefined || options.contentType)
      headers.set('Content-Type', options.contentType ?? 'application/json');
    if (options.encoding) headers.set('Content-Encoding', options.encoding);
    if (options.csrf) headers.set('X-CSRF-Token', options.csrf);
    const raw = options.raw;
    const outgoing =
      raw instanceof Uint8Array
        ? Uint8Array.from(raw).buffer
        : (raw ?? (body === undefined ? undefined : JSON.stringify(body)));
    const response = await fetch(url, {
      method,
      headers,
      body: outgoing,
      redirect: 'manual',
      signal: AbortSignal.timeout(45_000),
    });
    for (const item of response.headers.getSetCookie()) {
      const pair = item.split(';', 1)[0] ?? '';
      const i = pair.indexOf('=');
      if (i < 1) continue;
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (!value || /max-age=0/i.test(item)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Expected JSON HTTP response, status=' + response.status);
    }
    return {
      status: response.status,
      body: obj(parsed),
      headers: response.headers,
    };
  }
  async csrf() {
    const result = await this.request('GET', '/v1/staff/auth/csrf');
    expect(result.status).toBe(200);
    const token = str(data(result).token);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return token;
  }
  async write(method: string, path: string, body: unknown) {
    return this.request(method, path, body, { csrf: await this.csrf() });
  }
  async login(email: string, password: string) {
    const result = await this.write('POST', '/v1/staff/auth/login', {
      email,
      password,
    });
    expect(result.status).toBe(200);
    expect(this.cookieHeader()).toContain('stdu_staff_dev=');
  }
}
export type Actor = { id: string; roleId: string; agent: Agent };
export type SyntheticCredentials = { email: string; password: string };

export type Lab = {
  runId: string;
  zone: string;
  owner: Client;
  connect: (label: string) => Promise<Client>;
  guest: Agent;
  actor: (
    permissions: string[],
    label: string,
    forced?: boolean,
    capture?: (credentials: SyntheticCredentials) => void,
  ) => Promise<Actor>;
  close: () => Promise<void>;
};

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('Required isolated test setting: ' + name);
  return value;
}
function checkedUrl(name: string, protocols: string[]) {
  const raw = required(name);
  const url = new URL(raw);
  if (
    !protocols.includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.search ||
    url.hash
  )
    throw new Error(
      name + ' must be an explicit, direct, isolated loopback URL',
    );
  return { raw, url };
}

/**
 * Fail closed before any fixture writes or app/Redis startup. The operator must
 * provision fresh, isolated services, create the owner-only lab marker and
 * the Redis marker, then explicitly opt in. Never accepts arbitrary app URLs.
 */
export async function openLab(): Promise<Lab> {
  if (process.env.R1_018_RUNTIME_TEST !== '1')
    throw new Error('Explicit R1-018 disposable runtime opt-in required');
  const runId = required('R1_018_RUNTIME_ID');
  if (!/^[a-f0-9]{12,32}$/.test(runId))
    throw new Error('Invalid disposable runtime run ID');
  const zone = required('R1_018_RUNTIME_ZONE');
  if (!['UTC', 'Asia/Vladivostok'].includes(zone))
    throw new Error('Unsupported runtime timezone variant');
  const ownerUrl = checkedUrl('MIGRATION_DATABASE_URL', [
    'postgres:',
    'postgresql:',
  ]);
  const staffUrl = checkedUrl('STAFF_DATABASE_URL', [
    'postgres:',
    'postgresql:',
  ]);
  const redisUrl = checkedUrl('REDIS_URL', ['redis:']);
  const name = 'stdu_r1_018_test_' + runId;
  if (
    ownerUrl.url.pathname !== '/' + name ||
    staffUrl.url.pathname !== '/' + name ||
    ownerUrl.url.port !== staffUrl.url.port ||
    ownerUrl.url.username === 'stdu_runtime' ||
    staffUrl.url.username !== 'stdu_runtime' ||
    redisUrl.url.port === '6379' ||
    !['', '/0', '/'].includes(redisUrl.url.pathname)
  )
    throw new Error('Refusing non-disposable database/Redis identity');

  const owner = new Client({
    connectionString: ownerUrl.raw,
    application_name: 'r1-018-qa-owner',
  });
  let app: Awaited<ReturnType<typeof createApiApp>> | undefined;
  let storageRoot: string | undefined;
  const clients: Client[] = [];
  const previous = { ...process.env };
  const connect = async (label: string) => {
    const client = new Client({
      connectionString: ownerUrl.raw,
      application_name: 'r1-018-qa-' + label,
    });
    clients.push(client);
    await client.connect();
    return client;
  };
  const close = async () => {
    try {
      await app?.close();
    } finally {
      await Promise.allSettled(
        [...clients, owner].map((client) => client.end()),
      );
      // Inquiry startup has a bounded background cleanup. Never restore an
      // inherited file-storage path into this dedicated test worker after it
      // starts: a late cleanup must continue to point at our own temp root.
      if (storageRoot) await rm(storageRoot, { recursive: true, force: true });

      for (const key of [
        'APP_ENV',
        'PORT',
        'HOST',
        'COOKIE_PROFILE',
        'STAFF_ORIGINS',
        'TRUSTED_PROXY_ADDRESS',
        'SESSION_HMAC_KEY',
        'RATE_LIMIT_KEY',
        'INQUIRY_PUBLIC_ENABLED',
        'INQUIRY_UPLOAD_PROFILE',
        'SUPPLIER_INGESTION_WORKER_ENABLED',
        'SUPPLIER_INGESTION_CREATE_ENABLED',
        'SUPPLIER_INGESTION_CLEAR_ENABLED',
        'SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED',
        'SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED',
        'SEC_API_02_SYNTHETIC_SCAN_ENABLED',
        'INGESTION_INTERNAL_URL',
        'SUPPLIER_INGESTION_URL',
        'SUPPLIER_INGESTION_TOKEN',
      ])
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
    }
  };
  try {
    await owner.connect();
    const identity = (
      await owner.query(
        "SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS address, inet_server_port() AS port, current_setting('TimeZone') AS timezone",
      )
    ).rows[0];
    expect(identity).toMatchObject({
      database: name,
      role: decodeURIComponent(ownerUrl.url.username),
      address: '127.0.0.1',
      port: Number(ownerUrl.url.port),
      timezone: zone,
    });
    const marker = await owner.query(
      'SELECT run_id FROM r1_018_test_guard.lab_identity',
    );
    expect(marker.rows).toEqual([{ run_id: runId }]);
    // It must be a fresh disposable content database, not an already used lab.
    const empty = await owner.query(
      'SELECT count(*)::int AS n FROM content_page',
    );
    expect(empty.rows[0].n).toBe(0);
    const redis = new Redis(redisUrl.raw, {
      lazyConnect: true,
      connectTimeout: 2000,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    redis.on('error', () => undefined);
    try {
      await redis.connect();
      expect(await redis.get('r1-018-test:run-id')).toBe(runId);
    } finally {
      redis.disconnect();
    }

    process.env.APP_ENV = 'development';
    process.env.HOST = '127.0.0.1';
    process.env.PORT = '3001';
    process.env.COOKIE_PROFILE = 'loopback';
    process.env.STAFF_ORIGINS = origin;
    delete process.env.TRUSTED_PROXY_ADDRESS;
    process.env.SESSION_HMAC_KEY = randomBytes(32).toString('hex');
    process.env.RATE_LIMIT_KEY = randomBytes(32).toString('hex');
    process.env.INQUIRY_PUBLIC_ENABLED = 'false';
    process.env.INQUIRY_UPLOAD_PROFILE = 'MVP_SAFE';
    // No inherited worker, scanner, parser URL or actual files. Cleanup may
    // run on startup even with public inquiry disabled.
    process.env.SUPPLIER_INGESTION_WORKER_ENABLED = 'false';
    process.env.SUPPLIER_INGESTION_CREATE_ENABLED = 'false';
    process.env.SUPPLIER_INGESTION_CLEAR_ENABLED = 'false';
    process.env.SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED = 'false';
    process.env.SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED = 'false';
    process.env.SEC_API_02_SYNTHETIC_SCAN_ENABLED = 'false';
    process.env.INGESTION_INTERNAL_URL = 'http://127.0.0.1:1';
    process.env.SUPPLIER_INGESTION_URL = 'http://127.0.0.1:1';
    delete process.env.SUPPLIER_INGESTION_TOKEN;
    storageRoot = await mkdtemp(
      join(tmpdir(), 'stdu-r1-018-qa-' + runId + '-'),
    );
    process.env.FILE_STORAGE_ROOT = storageRoot;
    app = await createApiApp();
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    const base = 'http://127.0.0.1:' + port;
    const runtime = app.get<PrismaClient>(DATABASE);
    const pool = await Promise.all(
      Array.from({ length: 3 }, () =>
        runtime.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<
            {
              database: string;
              role: string;
              timezone: string;
              pid: number;
            }[]
          >`SELECT current_database()::text AS database, current_user::text AS role, current_setting('TimeZone') AS timezone, pg_backend_pid() AS pid`;
          await tx.$queryRaw`SELECT 1 FROM pg_sleep(0.05)`;
          const row = rows[0];
          if (!row) throw new Error('Missing actual runtime pool identity');
          return row;
        }),
      ),
    );
    for (const row of pool)
      expect(row).toMatchObject({
        database: name,
        role: 'stdu_runtime',
        timezone: zone,
      });
    expect(new Set(pool.map((row) => row.pid)).size).toBeGreaterThanOrEqual(2);
    console.info('R1-018 isolated runtime identity verified:', {
      zone,
      poolConnections: new Set(pool.map((row) => row.pid)).size,
    });

    const actor = async (
      permissions: string[],
      label: string,
      forced = false,
      capture?: (credentials: SyntheticCredentials) => void,
    ) => {
      const id = randomUUID();
      const roleId = randomUUID();
      const suffix = id.slice(0, 8);
      const email = 'qa-' + label + '-' + suffix + '@example.invalid';
      const password =
        'Synthetic QA password ' + randomBytes(9).toString('hex') + '!';
      const hash = await new IdentityCrypto().hashPassword(password, email);
      await owner.query('BEGIN');
      try {
        await owner.query(
          "INSERT INTO role(id,code,name,state) VALUES($1,$2,$3,'ACTIVE')",
          [roleId, 'qa-' + label + '-' + suffix, 'QA ' + label],
        );
        const grant = await owner.query(
          'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
          [roleId, permissions],
        );
        expect(grant.rowCount).toBe(new Set(permissions).size);
        await owner.query(
          "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,password_change_required,state) VALUES($1,$2,$2,$3,$4,$5,'ACTIVE')",
          [id, email, 'QA ' + label, hash, forced],
        );
        await owner.query(
          'INSERT INTO user_role(staff_user_id,role_id) VALUES($1,$2)',
          [id, roleId],
        );
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
      }
      const agent = new Agent(base);
      await agent.login(email, password);
      // Only a guarded, synthetic browser fixture may use this in-memory callback.
      capture?.({ email, password });
      return { id, roleId, agent };
    };
    return {
      runId,
      zone,
      owner,
      connect,
      guest: new Agent(base),
      actor,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
export function slug(label: string) {
  return 'qa-' + label + '-' + randomUUID().slice(0, 8);
}
export function payload(kind: Kind, label: string, sortOrder = 1): Obj {
  const common = {
    kind,
    title: 'Синтетический ' + label,
    description: 'Тестовое описание ' + label,
    sortOrder,
    seoTitle: null,
    seoDescription: null,
  };
  const direction = {
    inputs: ['Тестовые исходные данные'],
    items: [
      {
        title: 'Синтетический раздел',
        description: 'Тестовое описание раздела',
      },
    ],
    options: ['Тестовая опция'],
    documents: ['Ожидаемая документация'],
  };
  if (kind === 'SERVICE')
    return {
      ...common,
      ...direction,
      overviewIntro: 'Тестовый обзор',
      overviewBullets: ['Пункт обзора'],
    };
  if (kind === 'PANEL')
    return { ...common, ...direction, panelMode: 'DIRECTION', bom: [] };
  if (kind === 'ARTICLE')
    return {
      ...common,
      introduction: 'Синтетическое введение',
      explanation: 'Тестовое объяснение',
      conclusions: 'Тестовые выводы',
      recommendations: [],
    };
  return {
    ...common,
    objectDescription: 'Обезличенный синтетический объект',
    task: 'Тестовая задача',
    workPerformed: 'Тестовая работа',
    result: 'Тестовый результат',
  };
}
export function source(label: string) {
  return 'qa-source-' + label;
}
export function approval(label: string) {
  return 'qa-approval-' + label;
}
export function createBody(s: string, p: Obj, ref: string | null = source(s)) {
  return { slug: s, payload: p, sourceReference: ref };
}
export function publishBody(
  r: Receipt,
  ref = approval(r.id),
  engineering: string | null = null,
) {
  if (!r.currentDraftRevisionId) throw new Error('No current draft to publish');
  return {
    expectedVersion: r.version,
    draftRevisionId: r.currentDraftRevisionId,
    ownerApprovalReference: ref,
    confirmFactsAndRights: true,
    engineeringApprovalReference: engineering,
  };
}
export async function makeDraft(
  actor: Actor,
  s: string,
  p: Obj,
  ref: string | null = source(s),
) {
  const result = receipt(
    await actor.agent.write('POST', staffPages, createBody(s, p, ref)),
    201,
  );
  expect(result).toMatchObject({
    version: 1,
    latestRevisionNo: 1,
    state: 'DRAFT_ONLY',
    publishedRevisionId: null,
    currentDraftRevisionId: result.latestRevisionId,
  });
  return result;
}
export async function publish(
  actor: Actor,
  r: Receipt,
  ref = approval(r.id),
  engineering: string | null = null,
) {
  return receipt(
    await actor.agent.write(
      'POST',
      staffPages + '/' + r.id + '/publish',
      publishBody(r, ref, engineering),
    ),
  );
}
export async function save(
  actor: Actor,
  r: Receipt,
  p: Obj,
  ref = source(r.id),
) {
  return receipt(
    await actor.agent.write('PUT', staffPages + '/' + r.id + '/draft', {
      expectedVersion: r.version,
      payload: p,
      sourceReference: ref,
    }),
  );
}
export async function withdraw(actor: Actor, r: Receipt) {
  if (!r.publishedRevisionId)
    throw new Error('No published pointer to withdraw');
  return receipt(
    await actor.agent.write('POST', staffPages + '/' + r.id + '/withdraw', {
      expectedVersion: r.version,
      publishedRevisionId: r.publishedRevisionId,
      reason: 'OWNER_REQUESTED',
    }),
  );
}
export async function waitBlocked(
  observer: Client,
  blockerPid: number,
  queryPart: string,
) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const result = await observer.query(
      "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND usename='stdu_runtime' AND wait_event_type='Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int] AND query ILIKE $2 ORDER BY pid",
      [blockerPid, '%' + queryPart + '%'],
    );
    if (result.rowCount) return result.rows.map((row) => Number(row.pid));
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('No actual PostgreSQL lock wait observed for ' + queryPart);
}
