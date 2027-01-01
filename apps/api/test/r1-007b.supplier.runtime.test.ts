import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type Server as HttpServer,
} from 'node:http';
import https from 'node:https';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { generate as generateCertificate } from 'selfsigned';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../src/app.factory.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
import type { StaffRequest } from '../src/identity/request.js';
import { SuppliersService } from '../src/suppliers/suppliers.service.js';
import {
  offerFreshnessAtReferenceSql,
  offerFreshnessSql,
} from '../src/suppliers/offer-read-projection.js';

type JsonRecord = Record<string, unknown>;
type ApiResult = { status: number; body: JsonRecord; headers: Headers };
type Actor = { id: string; email: string; password: string; agent: StaffAgent };
type Supplier = {
  id: string;
  version: number;
  revisionId: string;
};
type Offer = {
  id: string;
  version: number;
  currentRevisionId: string;
  currentMatchProposalId: string | null;
};
type Product = { id: string; version: number };

const runtimeEnabled = Boolean(
  process.env.MIGRATION_DATABASE_URL &&
  process.env.STAFF_DATABASE_URL &&
  process.env.REDIS_URL,
);
const repoRoot = resolve(process.cwd());
const webRoot = resolve(repoRoot, 'apps/web');
const require = createRequire(resolve(repoRoot, 'package.json'));
const nextBin = require.resolve('next/dist/bin/next', { paths: [webRoot] });
let origin = '';
const supplierPermissions = [
  'suppliers.read',
  'suppliers.write',
  'suppliers.offers.read',
  'suppliers.offers.write',
  'suppliers.matches.decide',
  'catalog.references.read',
  'catalog.products.read',
  'catalog.products.write',
  'catalog.products.submit',
  'catalog.products.publish',
  'catalog.products.archive',
  'catalog.categories.write',
  'catalog.brands.write',
  'catalog.attributes.write',
  'catalog.products.relations.write',
  'catalog.products.media.write',
  'catalog.products.documents.write',
  'audit.read',
];

class StaffAgent {
  readonly cookies = new Map<string, string>();
  baseUrl = '';

  remember(response: Response) {
    for (const cookie of response.headers.getSetCookie?.() ?? []) {
      const pair = cookie.split(';', 1)[0] ?? '';
      const separator = pair.indexOf('=');
      if (separator < 1) continue;
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!value || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    options: { csrf?: string; idempotencyKey?: string } = {},
  ): Promise<ApiResult> {
    const headers = new Headers({ Origin: origin, Accept: 'application/json' });
    if (this.cookies.size)
      headers.set(
        'Cookie',
        [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      );
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.csrf) headers.set('X-CSRF-Token', options.csrf);
    if (options.idempotencyKey)
      headers.set('Idempotency-Key', options.idempotencyKey);
    const response = await fetch(new URL(path, this.baseUrl), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    this.remember(response);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    return {
      status: response.status,
      body:
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as JsonRecord)
          : {},
      headers: response.headers,
    };
  }

  async csrf() {
    const result = await this.request('GET', '/v1/staff/auth/csrf');
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const token = (result.body.data as JsonRecord | undefined)?.token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return token as string;
  }

  async write(
    method: string,
    path: string,
    body: unknown,
    idempotencyKey = `supplier-test-${randomUUID()}`,
  ) {
    return this.request(method, path, body, {
      csrf: await this.csrf(),
      idempotencyKey,
    });
  }

  async writeAndDropHttp201(
    method: string,
    path: string,
    body: unknown,
    idempotencyKey: string,
  ) {
    const csrf = await this.csrf();
    const api = new URL(this.baseUrl);
    let droppedHttp201 = false;
    const proxy = createHttpServer((incoming, outgoing) => {
      const upstream = httpRequest(
        {
          hostname: api.hostname,
          port: Number(api.port),
          path: incoming.url,
          method: incoming.method,
          headers: { ...incoming.headers, host: api.host },
        },
        (response) => {
          if (response.statusCode === 201) {
            response.once('end', () => {
              droppedHttp201 = true;
              outgoing.destroy();
            });
            response.resume();
            return;
          }
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(outgoing);
        },
      );
      upstream.once('error', () => outgoing.destroy());
      incoming.pipe(upstream);
    });
    await new Promise<void>((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', resolve);
    });
    const address = proxy.address();
    if (!address || typeof address === 'string')
      throw new Error('Could not start the lost-response test proxy.');

    const originalBaseUrl = this.baseUrl;
    this.baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      try {
        await this.request(method, path, body, { csrf, idempotencyKey });
      } catch (error) {
        if (droppedHttp201 && error instanceof TypeError) return;
        throw error;
      }
      throw new Error('The test proxy did not drop the HTTP 201 response.');
    } finally {
      this.baseUrl = originalBaseUrl;
      proxy.closeAllConnections();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  }
  async login(email: string, password: string) {
    return this.request(
      'POST',
      '/v1/staff/auth/login',
      { email, password },
      { csrf: await this.csrf() },
    );
  }
}

let app: Awaited<ReturnType<typeof createApiApp>> | undefined;
let db: PrismaClient | undefined;
let migrationDb: PrismaClient | undefined;
let apiUrl = '';
let webPort = 0;
let proxyPort = 0;
let browser: Browser | undefined;
let nextProcess: ChildProcess | undefined;
let proxy: HttpServer | undefined;
let nextLogs = '';
let actor: Actor;
let readerWithoutSupplierRead: Actor;

function requiredUrl(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required for R1-007B runtime tests.`);
  return value;
}

function record(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object.');
  return value as JsonRecord;
}

function payload(result: ApiResult) {
  return record(result.body.data);
}

async function listenPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Unable to allocate an API test port.');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function startStaffWeb() {
  nextProcess = spawn(
    process.execPath,
    [nextBin, 'dev', '--hostname', '127.0.0.1', '--port', String(webPort)],
    {
      cwd: webRoot,
      env: {
        ...process.env,
        NEXT_PUBLIC_API_BASE_URL: '/staff-api',
        NEXT_TELEMETRY_DISABLED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    },
  );
  nextProcess.stdout?.on('data', (chunk) => {
    nextLogs = `${nextLogs}${chunk}`.slice(-12_000);
  });
  nextProcess.stderr?.on('data', (chunk) => {
    nextLogs = `${nextLogs}${chunk}`.slice(-12_000);
  });
}

async function waitForStaffWeb() {
  const deadline = Date.now() + 90_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (nextProcess?.exitCode !== null && nextProcess?.exitCode !== undefined)
      throw new Error(`Owned Next dev server exited early: ${nextLogs}`);
    try {
      if ((await httpsGet(`${origin}/staff/suppliers`)) === 200) return;
      lastError = new Error('The HTTPS test proxy did not return HTTP 200.');
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(
    `Owned Next dev UI did not become ready: ${String(lastError)}\n${nextLogs}`,
  );
}

function startProxy(key: string, cert: string) {
  proxy = https.createServer({ key, cert }, (incoming, outgoing) => {
    const isApi = incoming.url?.startsWith('/staff-api/') ?? false;
    const targetPort = isApi ? Number(new URL(apiUrl).port) : webPort;
    const targetPath = isApi
      ? incoming.url!.slice('/staff-api'.length)
      : (incoming.url ?? '/');
    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        method: incoming.method,
        path: targetPath,
        headers: {
          ...incoming.headers,
          host: `127.0.0.1:${targetPort}`,
          'x-forwarded-host': `127.0.0.1:${proxyPort}`,
          'x-forwarded-proto': 'https',
        },
      },
      (upstreamResponse) => {
        outgoing.writeHead(
          upstreamResponse.statusCode ?? 502,
          upstreamResponse.headers,
        );
        upstreamResponse.pipe(outgoing);
      },
    );
    upstream.once('error', () => {
      if (!outgoing.headersSent)
        outgoing.writeHead(502, { 'content-type': 'text/plain' });
      outgoing.end('Disposable test proxy could not reach its owned service.');
    });
    incoming.pipe(upstream);
  });
  proxy.on('upgrade', (incoming, socket, head) => {
    const upstream = httpRequest({
      hostname: '127.0.0.1',
      port: webPort,
      method: 'GET',
      path: incoming.url,
      headers: incoming.headers,
    });
    upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      for (const [name, value] of Object.entries(response.headers)) {
        const values = Array.isArray(value) ? value.join(', ') : value;
        if (values) socket.write(`${name}: ${values}\r\n`);
      }
      socket.write('\r\n');
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
    });
    upstream.once('error', () => socket.destroy());
    upstream.end();
  });
}

function httpsGet(url: string): Promise<number> {
  return new Promise((accept, reject) => {
    const request = https.get(
      url,
      { rejectUnauthorized: false, timeout: 2_000 },
      (response) => {
        response.resume();
        accept(response.statusCode ?? 500);
      },
    );
    request.on('timeout', () =>
      request.destroy(new Error('HTTPS test server timeout')),
    );
    request.on('error', reject);
  });
}

async function stopStaffWeb() {
  const child = nextProcess;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<boolean>((accept) =>
    child.once('close', () => accept(true)),
  );
  const killTree = async (force: boolean) => {
    if (!child.pid) throw new Error('Owned Next process has no PID.');
    if (process.platform === 'win32') {
      const killer = spawn(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { stdio: 'ignore', windowsHide: true },
      );
      await new Promise<void>((accept, reject) => {
        killer.once('error', reject);
        killer.once('close', () => accept());
      });
      return;
    }
    try {
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };

  await killTree(false);
  if (await Promise.race([closed, delay(8_000).then(() => false)])) return;
  await killTree(true);
  if (!(await Promise.race([closed, delay(5_000).then(() => false)])))
    throw new Error(`Owned Next process tree did not stop.\n${nextLogs}`);
}

type BrowserCreateAttempt = {
  idempotencyKey: string | undefined;
  requestBody: string;
  origin: string;
  cookieNames: string[];
  hasCsrfHeader: boolean;
};
type BrowserDroppedCreate = BrowserCreateAttempt & {
  status: number;
  responseBody: JsonRecord;
};
type BrowserCreateObserver = {
  attempts: BrowserCreateAttempt[];
  dropNextCreate: boolean;
  resolveDropped(value: BrowserDroppedCreate): void;
  dropped: Promise<BrowserDroppedCreate>;
};

async function observeSupplierCreates(page: Page) {
  let resolveDropped!: (value: BrowserDroppedCreate) => void;
  const dropped = new Promise<BrowserDroppedCreate>((accept) => {
    resolveDropped = accept;
  });
  const observer: BrowserCreateObserver = {
    attempts: [],
    dropNextCreate: true,
    resolveDropped,
    dropped,
  };
  const supplierCreateUrl = /\/staff-api\/v1\/staff\/suppliers(?:\?.*)?$/;
  const handler = async (route: Route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.continue();
      return;
    }
    const headers = await request.allHeaders();
    const cookieHeader = headers.cookie ?? '';
    const attempt: BrowserCreateAttempt = {
      idempotencyKey: headers['idempotency-key'],
      requestBody: request.postData() ?? '',
      origin: headers.origin ?? '',
      cookieNames: cookieHeader
        .split(';')
        .map((cookie) => cookie.trim().split('=', 1)[0] ?? '')
        .filter(Boolean),
      hasCsrfHeader: typeof headers['x-csrf-token'] === 'string',
    };
    observer.attempts.push(attempt);
    if (!observer.dropNextCreate) {
      await route.continue();
      return;
    }

    const upstreamResponse = await route.fetch({ headers });
    const responseText = await upstreamResponse.text();
    let responseBody: JsonRecord;
    try {
      responseBody = record(responseText ? JSON.parse(responseText) : {});
    } catch {
      responseBody = {};
    }
    observer.dropNextCreate = false;
    await route.abort('connectionreset');
    observer.resolveDropped({
      ...attempt,
      status: upstreamResponse.status(),
      responseBody,
    });
  };
  await page.route(supplierCreateUrl, handler);
  return {
    get attempts() {
      return observer.attempts;
    },
    dropped,
    dispose: () => page.unroute(supplierCreateUrl, handler),
  };
}

async function browserLogin(page: Page, email: string, password: string) {
  const diagnostics: string[] = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.includes('/staff-api/'))
      diagnostics.push(`HTTP ${response.status()} ${path}`);
  });
  page.on('requestfailed', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/staff-api/'))
      diagnostics.push(
        `FAILED ${path}: ${request.failure()?.errorText ?? 'unknown'}`,
      );
  });
  page.on('pageerror', (error) =>
    diagnostics.push(`PAGE ${error.name}: ${error.message}`),
  );
  page.on('console', (message) => {
    if (message.type() === 'error')
      diagnostics.push(`CONSOLE ${message.text()}`);
  });
  const profile = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/staff-api/v1/staff/auth/me',
    { timeout: 20_000 },
  );
  await page.goto(`${origin}/staff/suppliers`, {
    waitUntil: 'domcontentloaded',
  });
  const profileResponse = await profile;
  expect([200, 401]).toContain(profileResponse.status());
  await page
    .getByRole('heading', { name: 'Рабочее пространство поставщиков' })
    .waitFor();
  await page.getByLabel('Рабочая почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  const login = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/staff-api/v1/staff/auth/login',
    { timeout: 20_000 },
  );
  await page.getByRole('button', { name: 'Войти' }).click();
  let response;
  try {
    response = await login;
  } catch (error) {
    throw new Error(
      `Staff login did not reach its POST. URL: ${page.url()}; alert: ${(await page.getByRole('alert').allTextContents()).join(' | ') || 'none'}; browser: ${diagnostics.join(' || ')}; next: ${nextLogs}`,
      { cause: error },
    );
  }
  expect(response.status()).toBe(200);
  await page.getByRole('heading', { name: 'Поставщики' }).waitFor();
  return diagnostics;
}

async function openStaffBrowserPage() {
  if (!nextProcess) {
    const certificate = await generateCertificate(
      [{ name: 'commonName', value: '127.0.0.1' }],
      {
        algorithm: 'sha256',
        extensions: [
          { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
        ],
      },
    );
    startProxy(certificate.private, certificate.cert);
    await new Promise<void>((accept, reject) => {
      proxy!.once('error', reject);
      proxy!.listen(proxyPort, '127.0.0.1', accept);
    });
    startStaffWeb();
    await waitForStaffWeb();
  }
  browser ??= await chromium.launch({ headless: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  return { context, page: await context.newPage() };
}

async function browserStorage(page: Page) {
  return page.evaluate(() => {
    const snapshot = (storage: Storage) =>
      Object.fromEntries(
        Array.from({ length: storage.length }, (_, index) => {
          const key = storage.key(index);
          return key ? [key, storage.getItem(key)] : ['', null];
        }).filter(([key]) => key),
      );
    return {
      local: snapshot(window.localStorage),
      session: snapshot(window.sessionStorage),
    };
  });
}

async function startApi() {
  app = await createApiApp();
  app.useLogger(false);
  await app.listen(await listenPort(), '127.0.0.1');
  const address = app.getHttpServer().address();
  if (!address || typeof address === 'string')
    throw new Error('Supplier API listener did not bind a TCP port.');
  apiUrl = `http://127.0.0.1:${address.port}`;
}

async function restartApi() {
  await app?.close();
  await startApi();
}

async function makeActor(permissions: string[], label: string): Promise<Actor> {
  const id = randomUUID();
  const roleId = randomUUID();
  const email = `r1-007b-${label}-${randomUUID().slice(0, 8)}@example.invalid`;
  const password = `R1-007B disposable ${randomBytes(24).toString('base64url')}!`;
  const passwordHash = await new IdentityCrypto().hashPassword(password, email);
  await db!.$transaction(async (tx) => {
    const role = await tx.role.create({
      data: {
        id: roleId,
        code: `r1-007b-${label}-${randomUUID().slice(0, 8)}`,
        name: `R1-007B ${label}`,
        state: 'ACTIVE',
      },
    });
    const registered = await tx.permission.findMany({
      where: { code: { in: permissions } },
      select: { id: true, code: true },
    });
    expect(registered.map(({ code }) => code).sort()).toEqual(
      [...permissions].sort(),
    );
    await tx.rolePermission.createMany({
      data: registered.map(({ id: permissionId }) => ({
        roleId: role.id,
        permissionId,
      })),
    });
    await tx.staffUser.create({
      data: {
        id,
        email,
        emailNormalized: email.toLowerCase(),
        displayName: `R1-007B ${label}`,
        passwordHash,
        passwordChangeRequired: false,
        state: 'ACTIVE',
      },
    });
    await tx.userRole.create({ data: { staffUserId: id, roleId: role.id } });
  });
  const agent = new StaffAgent();
  agent.baseUrl = apiUrl;
  const login = await agent.login(email, password);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { id, email, password, agent };
}

async function makeCategoryAndBrand() {
  const slug = `supplier-${randomUUID().slice(0, 8)}`.toLowerCase();
  const categoryResult = await actor.agent.write(
    'POST',
    '/v1/staff/catalog/categories',
    { slug, name: `Supplier runtime ${slug}` },
  );
  expect(categoryResult.status, JSON.stringify(categoryResult.body)).toBe(201);
  const brandResult = await actor.agent.write(
    'POST',
    '/v1/staff/catalog/brands',
    { slug: `${slug}-brand`, name: `Supplier runtime ${slug} brand` },
  );
  expect(brandResult.status, JSON.stringify(brandResult.body)).toBe(201);
  return {
    categoryId: String(payload(categoryResult).id),
    brandId: String(payload(brandResult).id),
  };
}

async function makeProduct(
  categoryId: string,
  brandId: string,
  suffix: string,
) {
  const productResult = await actor.agent.write(
    'POST',
    '/v1/staff/catalog/products',
    {
      slug: `supplier-${suffix}-${randomUUID().slice(0, 8)}`.toLowerCase(),
      categoryId,
      brandId,
      displayName: `Supplier runtime ${suffix}`,
      manufacturerName: 'Northwind Devices',
      originalPartNumber: `NW-${suffix}`,
      modification: null,
    },
  );
  expect(productResult.status, JSON.stringify(productResult.body)).toBe(201);
  const product = payload(productResult);
  return { id: String(product.id), version: Number(product.version) };
}

async function makeSupplier(name: string, taxIdentifier?: string) {
  const response = await actor.agent.write('POST', '/v1/staff/suppliers', {
    legalName: name,
    ...(taxIdentifier ? { taxIdentifier, taxJurisdiction: 'RU' } : {}),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return payload(response) as unknown as Supplier;
}

function validRussianInn10() {
  const first = String(randomInt(1, 10));
  const base = first + String(randomInt(0, 100_000_000)).padStart(8, '0');
  const weights = [2, 4, 10, 3, 5, 9, 4, 6, 8];
  const checksum =
    ([...base].reduce(
      (sum, digit, index) => sum + Number(digit) * weights[index]!,
      0,
    ) %
      11) %
    10;
  return `${base}${checksum}`;
}

async function makeOffer(
  supplierId: string,
  brandId: string,
  partNumber: string,
  purchaseCost = '123.45',
  currency = 'RUB',
) {
  const response = await actor.agent.write(
    'POST',
    '/v1/staff/supplier-offers',
    {
      supplierId,
      brandId,
      manufacturerName: 'Northwind Devices',
      originalPartNumber: partNumber,
      modification: null,
      modificationEvidence: 'CONFIRMED_NONE',
      purchaseCost,
      currency,
      sourceObservedAt: new Date().toISOString(),
    },
  );
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const created = payload(response);
  return {
    ...(created as unknown as Offer),
    currentRevisionId: String(created.revisionId),
  };
}

async function propose(offer: Offer, product: Product, key?: string) {
  return actor.agent.write(
    'POST',
    `/v1/staff/supplier-offers/${offer.id}/match-proposals`,
    {
      productId: product.id,
      expectedOfferVersion: offer.version,
      expectedProductVersion: product.version,
    },
    key,
  );
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function holdRowLock(table: 'brand' | 'supplier', id: string) {
  const acquired = deferred<number>();
  const release = deferred<void>();
  const done = migrationDb!.$transaction(async (tx) => {
    const sessions = await tx.$queryRaw<{ pid: number }[]>`
      SELECT pg_backend_pid()::int AS pid
    `;
    const pid = sessions[0]?.pid;
    if (!pid) throw new Error('Unable to identify the PostgreSQL lock holder.');
    if (table === 'brand')
      await tx.$queryRaw`SELECT id FROM brand WHERE id = ${id}::uuid FOR UPDATE`;
    else
      await tx.$queryRaw`SELECT id FROM supplier WHERE id = ${id}::uuid FOR UPDATE`;
    acquired.resolve(pid);
    await release.promise;
  });
  const pid = await acquired.promise;
  return { pid, done, release: () => release.resolve() };
}

async function waitForBlockedQueries(
  sqlFragment: string,
  blockerPid: number,
  expectedCount = 1,
) {
  let blockingSessions: { pid: number; query: string; blockers: number[] }[] =
    [];
  for (let attempt = 0; attempt < 120; attempt += 1) {
    blockingSessions = await migrationDb!.$queryRaw<
      { pid: number; query: string; blockers: number[] }[]
    >`
      SELECT pid::int, query, pg_blocking_pids(pid)::int[] AS blockers
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND state = 'active'
        AND wait_event_type = 'Lock'
    `;
    const blocked = blockingSessions.filter(({ query }) =>
      query.toLowerCase().includes(sqlFragment.toLowerCase()),
    );
    if (blocked.length >= expectedCount) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for ${expectedCount} PostgreSQL statements matching ${sqlFragment} to block on backend ${blockerPid}. Blocking sessions: ${JSON.stringify(blockingSessions)}`,
  );
}

describe.skipIf(!runtimeEnabled)('R1-007B disposable PostgreSQL + HTTP', () => {
  beforeAll(async () => {
    webPort = await listenPort();
    proxyPort = await listenPort();
    origin = `https://127.0.0.1:${proxyPort}`;
    process.env.APP_ENV = 'production';
    process.env.HOST = '127.0.0.1';
    process.env.PORT = '3001';
    process.env.COOKIE_PROFILE = 'https';
    process.env.STAFF_ORIGINS = origin;
    process.env.PUBLIC_WEB_ORIGIN = origin;
    process.env.TRUSTED_PROXY_ADDRESS = '127.0.0.1';
    process.env.STAFF_DATABASE_URL = requiredUrl('STAFF_DATABASE_URL');
    process.env.REDIS_URL = requiredUrl('REDIS_URL');
    process.env.SESSION_HMAC_KEY = randomBytes(32).toString('hex');
    process.env.RATE_LIMIT_KEY = randomBytes(32).toString('hex');

    db = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: requiredUrl('STAFF_DATABASE_URL'),
      }),
    });
    migrationDb = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: requiredUrl('MIGRATION_DATABASE_URL'),
      }),
    });
    await db.$connect();
    await migrationDb.$connect();
    await startApi();
    actor = await makeActor(supplierPermissions, 'full');
    readerWithoutSupplierRead = await makeActor(
      ['suppliers.offers.read'],
      'missing-supplier-read',
    );
  }, 120_000);

  afterAll(async () => {
    await browser?.close().catch(() => undefined);
    await stopStaffWeb();
    if (proxy?.listening)
      await new Promise<void>((accept, reject) =>
        proxy!.close((error) => (error ? reject(error) : accept())),
      );
    await app?.close();
    await db?.$disconnect();
    await migrationDb?.$disconnect();
  });

  it('SUP-01/02/03: lost create response replays one durable supplier operation', async () => {
    const key = `tax-retry-${randomUUID()}`;
    const createBody = {
      legalName: '  Northwind Trading  ',
      taxIdentifier: '7707083893',
      taxJurisdiction: 'RU',
    };
    await expect(
      actor.agent.writeAndDropHttp201(
        'POST',
        '/v1/staff/suppliers',
        createBody,
        key,
      ),
    ).resolves.toBeUndefined();

    const committed = await db!.supplier.findFirstOrThrow({
      where: {
        taxIdentifier: createBody.taxIdentifier,
        taxJurisdiction: createBody.taxJurisdiction,
      },
      select: { id: true },
    });
    expect(
      await db!.supplier.count({
        where: {
          taxIdentifier: createBody.taxIdentifier,
          taxJurisdiction: createBody.taxJurisdiction,
        },
      }),
    ).toBe(1);

    await restartApi();
    actor.agent.baseUrl = apiUrl;
    readerWithoutSupplierRead.agent.baseUrl = apiUrl;

    const offerBeforeSupplierArchive = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: committed.id,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
      },
    );
    expect(offerBeforeSupplierArchive.status).toBe(201);

    const replay = await actor.agent.write(
      'POST',
      '/v1/staff/suppliers',
      createBody,
      key,
    );
    expect(replay.status).toBe(201);
    const supplier = payload(replay) as unknown as Supplier;
    expect(supplier.id).toBe(committed.id);
    const profile = await actor.agent.request(
      'GET',
      `/v1/staff/suppliers/${supplier.id}`,
    );
    expect(profile.status).toBe(200);
    expect(payload(profile).legalName).toBe('Northwind Trading');
    expect(await db!.supplier.count({ where: { id: supplier.id } })).toBe(1);
    expect(
      await db!.supplierRevision.count({ where: { supplierId: supplier.id } }),
    ).toBe(1);
    expect(
      await db!.supplierCommandIdempotency.count({
        where: {
          actorStaffUserId: actor.id,
          scope: 'R1-007',
          idempotencyKey: key,
        },
      }),
    ).toBe(1);
    expect(
      await db!.auditEvent.count({
        where: { action: 'supplier.created', entityId: supplier.id },
      }),
    ).toBe(1);
    expect(
      await db!.supplierOffer.count({ where: { supplierId: supplier.id } }),
    ).toBe(1);
    const createdUpdatedAt = new Date(
      String(payload(profile).updatedAt),
    ).getTime();
    const reused = await actor.agent.write(
      'POST',
      '/v1/staff/suppliers',
      { ...createBody, legalName: 'Different name' },
      key,
    );
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const updateKey = `supplier-update-${randomUUID()}`;
    const conflict = await actor.agent.write(
      'PATCH',
      `/v1/staff/suppliers/${supplier.id}`,
      { ...createBody, expectedVersion: 99 },
      updateKey,
    );
    expect(conflict.status).toBe(409);
    const conflictReplay = await actor.agent.write(
      'PATCH',
      `/v1/staff/suppliers/${supplier.id}`,
      { ...createBody, expectedVersion: 99 },
      updateKey,
    );
    expect(conflictReplay).toMatchObject({
      status: conflict.status,
      body: conflict.body,
    });
    expect(
      await db!.supplierRevision.count({ where: { supplierId: supplier.id } }),
    ).toBe(1);

    await db!
      .$queryRaw`SELECT clock_timestamp() AS completed_at FROM pg_sleep(0.01)`;
    const archived = await actor.agent.write(
      'POST',
      `/v1/staff/suppliers/${supplier.id}/archive`,
      { expectedVersion: 1, reasonCode: 'DUPLICATE_ENTRY' },
    );
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    const archivedProfile = await actor.agent.request(
      'GET',
      `/v1/staff/suppliers/${supplier.id}`,
    );
    expect(archivedProfile.status).toBe(200);
    expect(
      new Date(String(payload(archivedProfile).updatedAt)).getTime(),
    ).toBeGreaterThan(createdUpdatedAt);
    const offerForArchivedSupplier = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: supplier.id,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
      },
    );
    expect(offerForArchivedSupplier.status).toBe(404);
    const reviseArchivedSupplierOffer = await actor.agent.write(
      'PATCH',
      `/v1/staff/supplier-offers/${String(payload(offerBeforeSupplierArchive).id)}`,
      {
        expectedVersion: 1,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
      },
    );
    expect(reviseArchivedSupplierOffer.status).toBe(409);
    const replacement = await makeSupplier(
      'Northwind Trading Recreated',
      '7707083893',
    );
    expect(replacement.id).not.toBe(supplier.id);
    const invalidInn = await actor.agent.write('POST', '/v1/staff/suppliers', {
      legalName: 'Invalid Russian Tax Identity',
      taxIdentifier: '7707083894',
      taxJurisdiction: 'RU',
    });
    expect(invalidInn.status).toBe(400);
  });

  it('E2E-05 browser: near SKUs and modifications stay unlinked until an exact, individual staff decision', async () => {
    const { categoryId, brandId } = await makeCategoryAndBrand();
    const tag = randomUUID().slice(0, 8);
    const supplier = await makeSupplier(`E2E-05 TEST ${tag}`);
    const exactPart = `NW-001-${tag}`;
    async function catalogItem(
      originalPartNumber: string,
      modification: string,
    ) {
      const result = await actor.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: `e2e-05-${randomUUID()}`,
          categoryId,
          brandId,
          displayName: 'Northwind TEST terminal 24 V',
          manufacturerName: 'Northwind Devices',
          originalPartNumber,
          modification,
        },
      );
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      return String(payload(result).id);
    }
    const nearPart = await catalogItem(`NW-01-${tag}`, 'A1');
    const nearMod = await catalogItem(exactPart, 'A2');
    const created = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: supplier.id,
        brandId,
        manufacturerName: 'Northwind Devices',
        originalPartNumber: exactPart,
        modification: 'A1',
        modificationEvidence: 'SPECIFIED',
      },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const offerId = String(payload(created).id);
    const offerPath = `/v1/staff/supplier-offers/${offerId}`;
    async function readOffer() {
      const response = await actor.agent.request('GET', offerPath);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return payload(response);
    }
    const before = await actor.agent.request(
      'GET',
      `${offerPath}/match-candidates`,
    );
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.data).toMatchObject({
      identityComplete: true,
      candidates: [],
    });
    expect(await readOffer()).toMatchObject({
      matchStatus: 'UNMATCHED',
      currentMatchProposalId: null,
    });

    const exact = await catalogItem(exactPart, 'A1');
    const { context, page } = await openStaffBrowserPage();
    try {
      await browserLogin(page, actor.email, actor.password);
      await page.goto(`${origin}/staff/suppliers/matches?offerId=${offerId}`);
      const candidates = page.locator('section').filter({
        has: page.getByRole('heading', {
          name: 'Точные кандидаты',
          exact: true,
        }),
      });
      await candidates
        .getByText(`Каталог: ${exact}`, { exact: true })
        .waitFor();
      expect(await candidates.getByRole('article').count()).toBe(1);
      expect(
        await candidates
          .getByText(`Каталог: ${nearPart}`, { exact: true })
          .count(),
      ).toBe(0);
      expect(
        await candidates
          .getByText(`Каталог: ${nearMod}`, { exact: true })
          .count(),
      ).toBe(0);
      expect(await readOffer()).toMatchObject({
        matchStatus: 'UNMATCHED',
        currentMatchProposalId: null,
      });

      const [proposed] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname ===
              `/staff-api${offerPath}/match-proposals`,
        ),
        candidates
          .getByRole('button', { name: 'Предложить связь', exact: true })
          .click(),
      ]);
      expect(proposed.status()).toBe(201);
      const proposal = record(record(await proposed.json()).data);
      expect(proposal).toMatchObject({
        state: 'PENDING',
        productId: exact,
        offerId,
        currentForOffer: false,
      });
      const proposalId = String(proposal.id);
      expect(proposalId).toMatch(/^[a-f0-9-]{36}$/i);
      expect(await readOffer()).toMatchObject({
        matchStatus: 'UNMATCHED',
        currentMatchProposalId: null,
      });
      const row = page.getByRole('article').filter({ hasText: proposalId });
      const [decision] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname ===
              `/staff-api/v1/staff/supplier-match-proposals/${proposalId}/decision`,
        ),
        row.getByRole('button', { name: 'Подтвердить', exact: true }).click(),
      ]);
      expect(decision.status()).toBe(200);
      expect(await readOffer()).toMatchObject({
        matchStatus: 'CURRENT',
        currentMatchProposalId: proposalId,
      });

      await page.reload();
      await page
        .getByRole('button', { name: 'Все решения', exact: true })
        .click();
      await row.getByText(`APPROVED · ${exact}`, { exact: true }).waitFor();
      await row.getByText('IDENTITY_CONFIRMED', { exact: true }).waitFor();
      await row.getByText('Текущая связь', { exact: true }).waitFor();
      const saved = await db!.productMatchProposal.findMany({
        where: { offerId },
        select: { id: true, proposedProductId: true, state: true },
      });
      expect(saved).toEqual([
        { id: proposalId, proposedProductId: exact, state: 'APPROVED' },
      ]);
    } finally {
      await context.close();
    }
    console.log(
      'PASS E2E-05 real HTTPS staff browser → Nest → PostgreSQL: two lookalikes excluded, exact candidate unlinked until individual manual approval; persisted decision history verified.',
    );
  }, 120_000);

  it('Q0-01 browser: a dropped committed create keeps identity across double-click, logout/login, and reload', async () => {
    const { context, page } = await openStaffBrowserPage();
    const observed = await observeSupplierCreates(page);
    const legalName = `Browser retry ${randomUUID()}`;
    const shortName = `browser-${randomUUID().slice(0, 8)}`;
    const taxIdentifier = validRussianInn10();
    const expectedBody = {
      legalName,
      shortName,
      taxIdentifier,
      taxJurisdiction: 'RU',
    };

    try {
      const browserDiagnostics = await browserLogin(
        page,
        actor.email,
        actor.password,
      );
      await page.getByLabel('Юридическое или торговое имя').fill(legalName);
      await page.getByLabel('Короткое имя').fill(shortName);
      await page.getByLabel('Налоговый идентификатор').fill(taxIdentifier);
      const failedCreate = page.waitForEvent(
        'requestfailed',
        (request) =>
          request.method() === 'POST' &&
          new URL(request.url()).pathname === '/staff-api/v1/staff/suppliers',
      );

      await page
        .getByRole('button', { name: 'Создать поставщика' })
        .evaluate((button: HTMLButtonElement) => {
          button.click();
          button.click();
        });

      const dropped = await observed.dropped;
      expect((await failedCreate).failure()?.errorText).toBeTruthy();
      expect(
        dropped.status,
        JSON.stringify({
          responseBody: dropped.responseBody,
          origin: dropped.origin,
          cookieNames: dropped.cookieNames,
          hasCsrfHeader: dropped.hasCsrfHeader,
        }),
      ).toBe(201);
      expect(dropped.origin).toBe(origin);
      expect(dropped.cookieNames).toContain('__Host-stdu_staff');
      expect(dropped.hasCsrfHeader).toBe(true);
      const committedResponse = record(dropped.responseBody.data);
      const supplierId = String(committedResponse.id);
      expect(supplierId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(observed.attempts).toHaveLength(1);
      const originalAttempt = observed.attempts[0]!;
      expect(originalAttempt.idempotencyKey).toMatch(/^staff-[0-9a-f-]{36}$/i);
      expect(JSON.parse(originalAttempt.requestBody)).toEqual(expectedBody);

      const alert = page.locator('p[role="alert"]');
      await alert.waitFor({ state: 'visible' });
      expect(
        await alert.textContent(),
        JSON.stringify({
          url: page.url(),
          browserDiagnostics,
          buttons: await page.getByRole('button').allTextContents(),
        }),
      ).toContain('Результат создания не подтверждён');
      const storageAfterDrop = await browserStorage(page);
      const serializedStorage = JSON.stringify(storageAfterDrop);
      expect(serializedStorage).not.toContain(legalName);
      expect(serializedStorage).not.toContain(shortName);
      expect(serializedStorage).not.toContain(taxIdentifier);
      expect(serializedStorage).not.toContain(actor.password);
      const storedAttempt = Object.entries(storageAfterDrop.session).find(
        ([key]) => key.startsWith('stdu.staff.suppliers.create.v1:'),
      );
      expect(storedAttempt).toBeDefined();
      const attemptState = JSON.parse(String(storedAttempt?.[1])) as JsonRecord;
      expect(attemptState.idempotencyKey).toBe(originalAttempt.idempotencyKey);
      expect(attemptState.bodyHash).toMatch(/^[a-f0-9]{64}$/);

      const committed = await db!.supplier.findUniqueOrThrow({
        where: { id: supplierId },
      });
      expect(committed.legalName).toBe(legalName);
      expect(await db!.supplierRevision.count({ where: { supplierId } })).toBe(
        1,
      );
      await page
        .waitForFunction(
          () => {
            const button = Array.from(document.querySelectorAll('button')).find(
              (candidate) => candidate.textContent?.trim() === 'Выйти',
            );
            return Boolean(button && !button.disabled);
          },
          undefined,
          { timeout: 1_000 },
        )
        .catch(async (error: unknown) => {
          throw new Error(
            JSON.stringify({
              url: page.url(),
              alert: await page.locator('p[role="alert"]').textContent(),
              logoutDisabled: await page
                .getByRole('button', { name: 'Выйти' })
                .isDisabled(),
              browserDiagnostics,
            }),
            { cause: error },
          );
        });

      const logoutResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/v1/staff/auth/logout'),
        { timeout: 20_000 },
      );
      await page.getByRole('button', { name: 'Выйти' }).click();
      expect((await logoutResponse).status()).toBe(200);
      await browserLogin(page, actor.email, actor.password);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Поставщики' }).waitFor();
      expect(await page.locator('input[name="legalName"]').inputValue()).toBe(
        '',
      );
      const storageAfterReload = await browserStorage(page);
      expect(JSON.stringify(storageAfterReload)).not.toContain(legalName);
      expect(JSON.stringify(storageAfterReload)).not.toContain(taxIdentifier);
      expect(JSON.stringify(storageAfterReload.session)).toContain(
        originalAttempt.idempotencyKey,
      );

      await page.getByLabel('Юридическое или торговое имя').fill(legalName);
      await page.getByLabel('Короткое имя').fill(shortName);
      await page.getByLabel('Налоговый идентификатор').fill(taxIdentifier);
      await page.getByRole('button', { name: 'Создать поставщика' }).click();
      await page
        .getByRole('heading', { name: 'Карточка поставщика' })
        .waitFor();
      await page.getByRole('heading', { name: legalName, level: 2 }).waitFor();

      expect(observed.attempts).toHaveLength(2);
      expect(observed.attempts[1]!.idempotencyKey).toBe(
        originalAttempt.idempotencyKey,
      );
      expect(observed.attempts[1]!.requestBody).toBe(
        originalAttempt.requestBody,
      );
      expect(new URL(page.url()).pathname).toBe(
        `/staff/suppliers/${supplierId}`,
      );
      expect(await db!.supplier.count({ where: { legalName } })).toBe(1);
      expect(await db!.supplierRevision.count({ where: { supplierId } })).toBe(
        1,
      );
      expect(
        await db!.supplierCommandIdempotency.count({
          where: {
            actorStaffUserId: actor.id,
            scope: 'R1-007',
            idempotencyKey: originalAttempt.idempotencyKey,
          },
        }),
      ).toBe(1);
      expect(
        await db!.auditEvent.count({
          where: { action: 'supplier.created', entityId: supplierId },
        }),
      ).toBe(1);
      const storageAfterSuccess = await browserStorage(page);
      expect(
        Object.keys(storageAfterSuccess.session).some((key) =>
          key.startsWith('stdu.staff.suppliers.create.v1:'),
        ),
      ).toBe(false);
    } finally {
      await observed.dispose();
      await context.close();
    }
  }, 120_000);

  for (const deniedStatus of [401, 403] as const) {
    it(`Q0-01 browser: denied ${deniedStatus} retry retains the original uncertain operation`, async () => {
      const recoveryActor = await makeActor(
        supplierPermissions,
        `retry-${deniedStatus}`,
      );
      const { context, page } = await openStaffBrowserPage();
      const observed = await observeSupplierCreates(page);
      const legalName = `No-tax denied retry ${randomUUID()}`;
      const assignment = await db!.userRole.findFirstOrThrow({
        where: { staffUserId: recoveryActor.id },
        select: { roleId: true },
      });
      const permission = await db!.permission.findUniqueOrThrow({
        where: { code: 'suppliers.write' },
        select: { id: true },
      });
      const grant = {
        roleId: assignment.roleId,
        permissionId: permission.id,
      };
      let grantRemoved = false;
      const restoreGrant = async () => {
        if (!grantRemoved) return;
        await db!.rolePermission.create({ data: grant });
        grantRemoved = false;
      };

      try {
        await browserLogin(page, recoveryActor.email, recoveryActor.password);
        await page.getByLabel('Юридическое или торговое имя').fill(legalName);
        const failedCreate = page.waitForEvent(
          'requestfailed',
          (request) =>
            request.method() === 'POST' &&
            new URL(request.url()).pathname === '/staff-api/v1/staff/suppliers',
        );
        await page.getByRole('button', { name: 'Создать поставщика' }).click();
        const dropped = await observed.dropped;
        expect(dropped.status).toBe(201);
        expect((await failedCreate).failure()?.errorText).toBeTruthy();
        await page.locator('p[role="alert"]').waitFor({ state: 'visible' });
        const supplierId = String(record(dropped.responseBody.data).id);
        const originalAttempt = observed.attempts[0]!;
        expect(JSON.parse(originalAttempt.requestBody)).toEqual({
          legalName,
          shortName: null,
          taxIdentifier: null,
          taxJurisdiction: null,
        });
        const storageBeforeDenial = await browserStorage(page);
        const storedEntry = Object.entries(storageBeforeDenial.session).find(
          ([key]) => key.startsWith('stdu.staff.suppliers.create.v1:'),
        );
        expect(storedEntry).toBeDefined();
        const storageKey = storedEntry![0];

        if (deniedStatus === 401) {
          // Fixture-only revocation. Read and write the instant on the same
          // PostgreSQL clock as created_at, independent of session timezone.
          const revoked = await db!.$executeRaw`UPDATE staff_session
            SET revoked_at=clock_timestamp(), revocation_reason='ADMIN_REVOKE'
            WHERE staff_user_id=${recoveryActor.id}::uuid AND revoked_at IS NULL`;
          expect(revoked).toBeGreaterThan(0);
        } else {
          await db!.rolePermission.delete({
            where: { roleId_permissionId: grant },
          });
          grantRemoved = true;
        }
        const deniedResponse = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname ===
              '/staff-api/v1/staff/suppliers',
        );
        await page.getByRole('button', { name: 'Создать поставщика' }).click();
        const denial = await deniedResponse;
        expect(denial.status()).toBe(deniedStatus);
        const deniedBody = record(await denial.json());
        await page.waitForFunction(() => {
          const button = document.querySelector<HTMLButtonElement>(
            'form button[type="submit"]',
          );
          return Boolean(button && !button.disabled);
        });
        expect(observed.attempts).toHaveLength(2);
        expect(observed.attempts[1]!.idempotencyKey).toBe(
          originalAttempt.idempotencyKey,
        );
        const storageAfterDenial = await browserStorage(page);
        expect(storageAfterDenial.session[storageKey]).toBe(
          storageBeforeDenial.session[storageKey],
        );
        const denialMessage = await page
          .locator('p[role="alert"]')
          .textContent();
        expect(denialMessage).toContain(String(deniedBody.code));
        expect(denialMessage).toContain('Результат создания не подтверждён');
        expect(JSON.stringify(storageAfterDenial)).not.toContain(legalName);
        expect(JSON.stringify(storageAfterDenial)).not.toContain(
          recoveryActor.password,
        );
        expect(await db!.supplier.count({ where: { legalName } })).toBe(1);

        await restoreGrant();
        if (deniedStatus === 403) {
          const logout = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname.endsWith(
                '/v1/staff/auth/logout',
              ),
          );
          await page.getByRole('button', { name: 'Выйти' }).click();
          expect((await logout).status()).toBe(200);
        }
        await browserLogin(page, recoveryActor.email, recoveryActor.password);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'Поставщики' }).waitFor();
        await page.getByLabel('Юридическое или торговое имя').fill(legalName);
        await page.getByRole('button', { name: 'Создать поставщика' }).click();
        await page
          .getByRole('heading', { name: 'Карточка поставщика' })
          .waitFor();
        expect(new URL(page.url()).pathname).toBe(
          `/staff/suppliers/${supplierId}`,
        );
        expect(observed.attempts).toHaveLength(3);
        expect(observed.attempts[2]).toMatchObject({
          idempotencyKey: originalAttempt.idempotencyKey,
          requestBody: originalAttempt.requestBody,
        });
        expect(await db!.supplier.count({ where: { legalName } })).toBe(1);
        expect(
          await db!.supplierRevision.count({ where: { supplierId } }),
        ).toBe(1);
        expect(
          await db!.supplierCommandIdempotency.count({
            where: {
              actorStaffUserId: recoveryActor.id,
              idempotencyKey: originalAttempt.idempotencyKey,
            },
          }),
        ).toBe(1);
        expect(
          await db!.auditEvent.count({
            where: { action: 'supplier.created', entityId: supplierId },
          }),
        ).toBe(1);
        expect(
          (await browserStorage(page)).session[storageKey],
        ).toBeUndefined();
      } finally {
        await restoreGrant();
        await observed.dispose();
        await context.close();
      }
    }, 120_000);
  }

  it('Q0-01 browser: changed supplier data requires cancel or explicit new-operation confirmation', async () => {
    const { context, page } = await openStaffBrowserPage();
    const observed = await observeSupplierCreates(page);
    const originalName = `Browser changed original ${randomUUID()}`;
    const changedName = `Browser changed confirmed ${randomUUID()}`;
    const originalTaxIdentifier = validRussianInn10();
    const changedTaxIdentifier = validRussianInn10();

    try {
      const browserDiagnostics = await browserLogin(
        page,
        actor.email,
        actor.password,
      );
      await page.getByLabel('Юридическое или торговое имя').fill(originalName);
      await page
        .getByLabel('Налоговый идентификатор')
        .fill(originalTaxIdentifier);
      const failedCreate = page.waitForEvent(
        'requestfailed',
        (request) =>
          request.method() === 'POST' &&
          new URL(request.url()).pathname === '/staff-api/v1/staff/suppliers',
      );
      await page.getByRole('button', { name: 'Создать поставщика' }).click();
      const dropped = await observed.dropped;
      expect((await failedCreate).failure()?.errorText).toBeTruthy();
      expect(
        dropped.status,
        JSON.stringify({
          responseBody: dropped.responseBody,
          origin: dropped.origin,
          cookieNames: dropped.cookieNames,
          hasCsrfHeader: dropped.hasCsrfHeader,
        }),
      ).toBe(201);
      expect(dropped.origin).toBe(origin);
      expect(dropped.cookieNames).toContain('__Host-stdu_staff');
      expect(dropped.hasCsrfHeader).toBe(true);
      const originalData = record(dropped.responseBody.data);
      const originalSupplierId = String(originalData.id);
      await page
        .waitForFunction(
          () =>
            document
              .querySelector('[role="alert"]')
              ?.textContent?.includes('Результат создания не подтверждён'),
          undefined,
          { timeout: 3_000 },
        )
        .catch(async (error: unknown) => {
          throw new Error(
            JSON.stringify({
              url: page.url(),
              alerts: await page.getByRole('alert').allTextContents(),
              buttons: await page.getByRole('button').allTextContents(),
              browserDiagnostics,
            }),
            { cause: error },
          );
        });
      expect(await page.locator('p[role="alert"]').textContent()).toContain(
        'Результат создания не подтверждён',
      );
      await page
        .waitForFunction(
          () => {
            const button = Array.from(document.querySelectorAll('button')).find(
              (candidate) =>
                candidate.textContent?.trim() === 'Создать поставщика',
            );
            return Boolean(button && !button.disabled);
          },
          undefined,
          { timeout: 1_000 },
        )
        .catch(async (error: unknown) => {
          throw new Error(
            JSON.stringify({
              url: page.url(),
              alert: await page.locator('p[role="alert"]').textContent(),
              createDisabled: await page
                .getByRole('button', { name: 'Создать поставщика' })
                .isDisabled(),
              browserDiagnostics,
            }),
            { cause: error },
          );
        });

      await page.getByLabel('Юридическое или торговое имя').fill(changedName);
      await page
        .getByLabel('Налоговый идентификатор')
        .fill(changedTaxIdentifier);
      const cancelDialog = page.waitForEvent('dialog');
      const cancelClick = page
        .getByRole('button', { name: 'Создать поставщика' })
        .click();
      const canceled = await cancelDialog;
      expect(canceled.type()).toBe('confirm');
      await canceled.dismiss();
      await cancelClick;
      expect(await page.locator('p[role="alert"]').textContent()).toContain(
        'Изменённые данные не отправлены',
      );
      expect(observed.attempts).toHaveLength(1);
      const originalKey = observed.attempts[0]!.idempotencyKey;
      expect(originalKey).toBeDefined();
      expect(JSON.stringify(await browserStorage(page))).toContain(originalKey);

      await page.waitForFunction(() => {
        const button = Array.from(document.querySelectorAll('button')).find(
          (candidate) => candidate.textContent?.trim() === 'Создать поставщика',
        );
        return Boolean(button && !button.disabled);
      });
      const confirmDialog = page.waitForEvent('dialog');
      const confirmClick = page
        .getByRole('button', { name: 'Создать поставщика' })
        .click();
      const confirmed = await confirmDialog;
      expect(confirmed.type()).toBe('confirm');
      await confirmed.accept();
      await confirmClick;
      await page
        .getByRole('heading', { name: 'Карточка поставщика' })
        .waitFor();
      await page
        .getByRole('heading', { name: changedName, level: 2 })
        .waitFor();

      expect(observed.attempts).toHaveLength(2);
      const replacementAttempt = observed.attempts[1]!;
      expect(replacementAttempt.idempotencyKey).toMatch(
        /^staff-[0-9a-f-]{36}$/i,
      );
      expect(replacementAttempt.idempotencyKey).not.toBe(originalKey);
      expect(JSON.parse(replacementAttempt.requestBody)).toMatchObject({
        legalName: changedName,
      });
      expect(
        await db!.supplier.count({ where: { id: originalSupplierId } }),
      ).toBe(1);
      const confirmedSupplier = await db!.supplier.findFirstOrThrow({
        where: { legalName: changedName },
        select: { id: true },
      });
      expect(
        await db!.supplier.count({
          where: { legalName: { in: [originalName, changedName] } },
        }),
      ).toBe(2);
      for (const [supplierId, idempotencyKey] of [
        [originalSupplierId, originalKey],
        [confirmedSupplier.id, replacementAttempt.idempotencyKey],
      ] as const) {
        expect(
          await db!.supplierRevision.count({ where: { supplierId } }),
        ).toBe(1);
        expect(
          await db!.supplierCommandIdempotency.count({
            where: {
              actorStaffUserId: actor.id,
              scope: 'R1-007',
              idempotencyKey,
            },
          }),
        ).toBe(1);
        expect(
          await db!.auditEvent.count({
            where: { action: 'supplier.created', entityId: supplierId },
          }),
        ).toBe(1);
      }
      expect(
        Object.keys((await browserStorage(page)).session).some((key) =>
          key.startsWith('stdu.staff.suppliers.create.v1:'),
        ),
      ).toBe(false);
    } finally {
      await observed.dispose();
      await context.close();
    }
  }, 120_000);

  it('SUP-03: concurrent same-key create requests replay one supplier and audit event', async () => {
    const key = `supplier-double-submit-${randomUUID()}`;
    const createBody = { legalName: `Concurrent same key ${randomUUID()}` };
    const [first, second] = await Promise.all([
      actor.agent.write('POST', '/v1/staff/suppliers', createBody, key),
      actor.agent.write('POST', '/v1/staff/suppliers', createBody, key),
    ]);
    expect(first.status).toBe(201);
    expect(second).toMatchObject({ status: 201, body: first.body });
    const supplier = payload(first) as unknown as Supplier;
    expect(await db!.supplier.count({ where: { id: supplier.id } })).toBe(1);
    expect(
      await db!.supplierRevision.count({ where: { supplierId: supplier.id } }),
    ).toBe(1);
    expect(
      await db!.supplierCommandIdempotency.count({
        where: {
          actorStaffUserId: actor.id,
          scope: 'R1-007',
          idempotencyKey: key,
        },
      }),
    ).toBe(1);
    expect(
      await db!.auditEvent.count({
        where: { action: 'supplier.created', entityId: supplier.id },
      }),
    ).toBe(1);
  });

  it('SUP-01/02: concurrent duplicate tax identity registration serializes to one active supplier', async () => {
    const taxIdentifier = validRussianInn10();
    const attempts = await Promise.all(
      ['one', 'two'].map((label) =>
        actor.agent.write(
          'POST',
          '/v1/staff/suppliers',
          {
            legalName: `Concurrent ${label} ${randomUUID()}`,
            taxIdentifier,
            taxJurisdiction: 'RU',
          },
          `tax-race-${label}-${randomUUID()}`,
        ),
      ),
    );
    expect(attempts.map((item) => item.status).sort()).toEqual([201, 409]);
    expect(
      await db!.supplier.count({
        where: {
          state: 'ACTIVE',
          taxIdentifier,
          taxJurisdiction: 'RU',
        },
      }),
    ).toBe(1);
  });

  it('SUP-01: rejects unassigned ISO jurisdictions and currencies at HTTP and database boundaries', async () => {
    const badJurisdiction = await actor.agent.write(
      'POST',
      '/v1/staff/suppliers',
      {
        legalName: 'Invalid ISO Jurisdiction',
        taxIdentifier: 'AB-123',
        taxJurisdiction: 'ZZ',
      },
    );
    expect(badJurisdiction.status).toBe(400);

    const badCurrency = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: (await makeSupplier('Invalid ISO Currency')).id,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
        purchaseCost: '12.5',
        currency: 'ZZZ',
      },
    );
    expect(badCurrency.status).toBe(400);
    expect(
      await migrationDb!.$queryRaw<[{ valid: boolean }]>`
        SELECT supplier_iso_3166_alpha2_valid('ZZ') AS valid
      `,
    ).toEqual([{ valid: false }]);
    expect(
      await migrationDb!.$queryRaw<[{ valid: boolean }]>`
        SELECT supplier_iso_4217_currency_valid('ZZZ') AS valid
      `,
    ).toEqual([{ valid: false }]);
    expect(
      await migrationDb!.$queryRaw<[{ valid: boolean }]>`
        SELECT supplier_iso_3166_alpha2_valid('AX') AS valid
      `,
    ).toEqual([{ valid: true }]);
    expect(
      await migrationDb!.$queryRaw<[{ valid: boolean }]>`
        SELECT supplier_iso_4217_currency_valid('USD') AS valid
      `,
    ).toEqual([{ valid: true }]);
    const supplier = await makeSupplier('Database ISO Constraint');
    await expect(
      migrationDb!.$executeRaw`
        UPDATE supplier
        SET tax_identifier = 'AB-123', tax_jurisdiction = 'ZZ'
        WHERE id = ${supplier.id}::uuid
      `,
    ).rejects.toThrow(/supplier_tax_jurisdiction_check/);
    const incompleteOffer = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: supplier.id,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
      },
    );
    expect(incompleteOffer.status).toBe(201);
    await expect(
      migrationDb!.$executeRaw`
        INSERT INTO supplier_offer_revision (
          id, offer_id, revision_no, modification_evidence,
          currency, origin, recorded_by_staff_user_id
        ) VALUES (
          ${randomUUID()}::uuid, ${String(payload(incompleteOffer).id)}::uuid,
          99, 'UNKNOWN', 'ZZZ', 'MANUAL', ${actor.id}::uuid
        )
      `,
    ).rejects.toThrow(/supplier_offer_revision_currency_check/);
  });

  it('SUP-02: PATCH accepts a partial supplier profile and retains omitted fields', async () => {
    const supplier = await makeSupplier('Partial Supplier Update');
    const response = await actor.agent.write(
      'PATCH',
      `/v1/staff/suppliers/${supplier.id}`,
      {
        expectedVersion: 1,
        shortName: 'Partial Update',
      },
    );
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(payload(response)).toMatchObject({ id: supplier.id, version: 2 });
    const profile = await actor.agent.request(
      'GET',
      `/v1/staff/suppliers/${supplier.id}`,
    );
    expect(profile.status).toBe(200);
    expect(payload(profile)).toMatchObject({
      legalName: 'Partial Supplier Update',
      shortName: 'Partial Update',
    });
  });

  it('SUP-04/05/06: supplier permissions are conjunctive and private offer costs remain staff-only', async () => {
    const denied = await readerWithoutSupplierRead.agent.request(
      'GET',
      '/v1/staff/supplier-offers',
    );
    expect(denied.status).toBe(403);
    const supplier = await makeSupplier('Supplier Read Boundary');
    const profile = await actor.agent.request(
      'GET',
      `/v1/staff/suppliers/${supplier.id}`,
    );
    expect(profile.status).toBe(200);
    expect(profile.headers.get('cache-control')).toBe('no-store');
    const missingPublicSurface = await fetch(
      new URL('/v1/public/supplier-offers', apiUrl),
    );
    expect(missingPublicSurface.status).toBe(404);
    expect(JSON.stringify(profile.body)).not.toContain('purchaseCost');
  });

  it('SUP-04: a stale permission snapshot cannot authorize a mutation after its live grant is absent', async () => {
    const session = await db!.staffSession.findFirstOrThrow({
      where: { staffUserId: readerWithoutSupplierRead.id, revokedAt: null },
      select: { id: true, authVersion: true },
    });
    const staleSnapshot = {
      requestId: randomUUID(),
      staff: {
        id: readerWithoutSupplierRead.id,
        email: readerWithoutSupplierRead.email,
        displayName: 'Stale supplier writer',
        passwordChangeRequired: false,
        authVersion: session.authVersion,
        sessionId: session.id,
        permissionCodes: ['suppliers.write'],
      },
    } as unknown as StaffRequest;
    const key = `revoked-grant-${randomUUID()}`;
    const service = app!.get(SuppliersService);
    await expect(
      service.createSupplier(staleSnapshot, key, {
        legalName: `Stale grant ${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await db!.supplierCommandIdempotency.count({
        where: {
          actorStaffUserId: readerWithoutSupplierRead.id,
          idempotencyKey: key,
        },
      }),
    ).toBe(0);
    expect(
      await db!.auditEvent.count({
        where: {
          actorUserId: readerWithoutSupplierRead.id,
          action: 'supplier.created',
        },
      }),
    ).toBe(0);
  });

  it('SUP-07/08/09: exact manual proposals retain history, approve one item, and unlink returns a sanitized receipt', async () => {
    const { categoryId, brandId } = await makeCategoryAndBrand();
    const supplier = await makeSupplier('Manual Match Supplier');
    const incomplete = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: supplier.id,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
      },
    );
    expect(incomplete.status).toBe(201);
    const incompleteCandidates = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers/${String(payload(incomplete).id)}/match-candidates`,
    );
    expect(incompleteCandidates.status).toBe(200);
    expect(incompleteCandidates.body.data).toEqual({
      identityComplete: false,
      reasonCode: 'INCOMPLETE_IDENTITY',
      candidates: [],
    });
    const offer = await makeOffer(supplier.id, brandId, 'NW-MANUAL-1');
    const unmatched = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers/${offer.id}/match-candidates`,
    );
    expect(unmatched.status).toBe(200);
    expect(unmatched.body.data).toEqual({
      identityComplete: true,
      reasonCode: null,
      candidates: [],
    });

    // SRC-07: matched offers and catalog publication are separate decisions.
    const product = await makeProduct(categoryId, brandId, 'MANUAL-1');
    const productPath = `/v1/staff/catalog/products/${product.id}`;
    const draft = await actor.agent.request('GET', productPath);
    expect(draft.status).toBe(200);
    const draftRevisionId = record(draft.body.data).currentDraftRevisionId;
    expect(draftRevisionId).toEqual(expect.any(String));

    const offerUpdatedAtBefore = await db!.supplierOffer.findUniqueOrThrow({
      where: { id: offer.id },
      select: { updatedAt: true },
    });
    const candidates = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers/${offer.id}/match-candidates`,
    );
    expect(candidates.status).toBe(200);
    expect(candidates.body.data).toMatchObject({
      identityComplete: true,
      reasonCode: null,
      candidates: expect.arrayContaining([
        expect.objectContaining({
          productId: product.id,
          identityEvidenceKind: 'STRICT_IDENTITY_EXACT',
        }),
      ]),
    });
    const proposed = await propose(offer, product);
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const proposal = record(proposed.body.data);
    expect(proposal.state).toBe('PENDING');
    expect(proposal.currentForOffer).toBe(false);
    const rejected = await actor.agent.write(
      'POST',
      `/v1/staff/supplier-match-proposals/${proposal.id}/decision`,
      {
        decision: 'REJECT',
        expectedVersion: 1,
        expectedOfferVersion: 1,
        expectedProductVersion: product.version,
        expectedCurrentMatchProposalId: null,
        reasonCode: 'STAFF_REJECTED',
      },
    );
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    const replacement = await propose(offer, product);
    expect(replacement.status, JSON.stringify(replacement.body)).toBe(201);
    const secondProposal = record(replacement.body.data);
    expect(secondProposal.id).not.toBe(proposal.id);
    const approved = await actor.agent.write(
      'POST',
      `/v1/staff/supplier-match-proposals/${secondProposal.id}/decision`,
      {
        decision: 'APPROVE',
        expectedVersion: 1,
        expectedOfferVersion: 1,
        expectedProductVersion: product.version,
        expectedCurrentMatchProposalId: null,
        reasonCode: 'IDENTITY_CONFIRMED',
      },
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const current = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers/${offer.id}`,
    );
    expect(current.status).toBe(200);
    expect(record(current.body.data).matchStatus).toBe('CURRENT');
    expect(record(current.body.data).currentMatchProposalId).toBe(
      secondProposal.id,
    );
    const afterMatch = await actor.agent.request('GET', productPath);
    expect(afterMatch.status).toBe(200);
    expect(afterMatch.body.data).toMatchObject({
      id: product.id,
      publicationState: 'DRAFT',
      currentDraftRevisionId: draftRevisionId,
      pendingRevisionId: null,
      publishedRevisionId: null,
    });
    expect(record(current.body.data).currentRevision).toHaveProperty(
      'purchaseCost',
    );
    const currentMatches = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers?catalogProductId=${product.id}&matchStatus=CURRENT`,
    );
    expect(currentMatches.status).toBe(200);
    expect(
      (currentMatches.body.data as JsonRecord[]).map((row) => row.id),
    ).toContain(offer.id);
    const reviewRequiredMatches = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers?catalogProductId=${product.id}&matchStatus=REVIEW_REQUIRED`,
    );
    expect(reviewRequiredMatches.status).toBe(200);
    expect(
      (reviewRequiredMatches.body.data as JsonRecord[]).map((row) => row.id),
    ).not.toContain(offer.id);

    const unlinkKey = `unlink-${randomUUID()}`;
    const unlinkBody = {
      expectedVersion: 2,
      expectedCurrentMatchProposalId: secondProposal.id,
      reasonCode: 'MATCH_REVIEWED',
      reason: 'Staff requested manual unlink.',
    };
    const unlinked = await actor.agent.write(
      'POST',
      `/v1/staff/supplier-offers/${offer.id}/match/unlink`,
      unlinkBody,
      unlinkKey,
    );
    expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
    expect(unlinked.body.data).toEqual({
      id: offer.id,
      version: 3,
    });
    expect(JSON.stringify(unlinked.body)).not.toContain('purchaseCost');
    const unlinkReplay = await actor.agent.write(
      'POST',
      `/v1/staff/supplier-offers/${offer.id}/match/unlink`,
      unlinkBody,
      unlinkKey,
    );
    expect(unlinkReplay).toMatchObject({
      status: unlinked.status,
      body: unlinked.body,
    });
    const storedReplay = await db!.supplierCommandIdempotency.findFirstOrThrow({
      where: { idempotencyKey: unlinkKey },
    });
    expect(JSON.stringify(storedReplay.responseBody)).not.toContain(
      'purchaseCost',
    );
    const afterUnlink = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers/${offer.id}`,
    );
    expect(record(afterUnlink.body.data).currentMatchProposalId).toBeNull();
    expect(record(afterUnlink.body.data).matchStatus).toBe('UNMATCHED');
    const offerUpdatedAtAfter = await db!.supplierOffer.findUniqueOrThrow({
      where: { id: offer.id },
      select: { updatedAt: true },
    });
    expect(offerUpdatedAtAfter.updatedAt.getTime()).toBeGreaterThan(
      offerUpdatedAtBefore.updatedAt.getTime(),
    );
    const offerAudit = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers/${offer.id}/audit?limit=50`,
    );
    expect(offerAudit.status, JSON.stringify(offerAudit.body)).toBe(200);
    const auditActions = (offerAudit.body.data as JsonRecord[]).map((row) =>
      String(row.action),
    );
    expect(auditActions).toEqual(
      expect.arrayContaining([
        'supplier_offer.created',
        'supplier_match.proposed',
        'supplier_match.approved',
        'supplier_match.unlinked',
      ]),
    );
    expect(JSON.stringify(offerAudit.body)).not.toContain('purchaseCost');
    expect(JSON.stringify(offerAudit.body)).not.toContain('123.45');
    await expect(
      migrationDb!
        .$executeRaw`UPDATE supplier_offer_revision SET offer_name = 'tampered' WHERE id = ${offer.currentRevisionId}::uuid`,
    ).rejects.toThrow(/IMMUTABLE_HISTORY/);
    await expect(
      migrationDb!.$executeRaw`
        INSERT INTO product_match_proposal (
          id, offer_id, offer_revision_id, proposed_product_id,
          offer_identity_snapshot, product_identity_snapshot,
          evidence_kind, state, created_by_staff_user_id
        ) VALUES (
          ${randomUUID()}::uuid, ${offer.id}::uuid, ${offer.currentRevisionId}::uuid,
          ${product.id}::uuid, '{}'::jsonb, '{}'::jsonb,
          'STRICT_IDENTITY_EXACT', 'PENDING', ${actor.id}::uuid
        )
      `,
    ).rejects.toThrow(/product_match_proposal_snapshots_check/);
    const offerSnapshot = {
      brandId,
      manufacturerName: 'Northwind Devices',
      originalPartNumber: 'NW-MANUAL-1',
      modification: null,
      modificationEvidence: 'CONFIRMED_NONE',
    };
    const productSnapshot = {
      brandId,
      manufacturerName: 'Northwind Devices',
      originalPartNumber: 'NW-MANUAL-1',
      modification: null,
    };
    await expect(
      migrationDb!.$executeRaw`
        INSERT INTO product_match_proposal (
          id, offer_id, offer_revision_id, proposed_product_id,
          offer_identity_snapshot, product_identity_snapshot,
          evidence_kind, state, created_by_staff_user_id,
          decided_by_staff_user_id, decided_at, decision_reason_code
        ) VALUES (
          ${randomUUID()}::uuid, ${offer.id}::uuid, ${offer.currentRevisionId}::uuid,
          ${product.id}::uuid, ${JSON.stringify(offerSnapshot)}::jsonb,
          ${JSON.stringify(productSnapshot)}::jsonb,
          'STRICT_IDENTITY_EXACT', 'APPROVED', ${actor.id}::uuid,
          ${actor.id}::uuid, clock_timestamp(), 'IDENTITY_CONFIRMED'
        )
      `,
    ).rejects.toThrow(/IMMUTABLE_HISTORY/);
    await expect(
      migrationDb!.$executeRaw`
        INSERT INTO product_match_proposal (
          id, offer_id, offer_revision_id, proposed_product_id,
          offer_identity_snapshot, product_identity_snapshot,
          evidence_kind, state, created_by_staff_user_id
        ) VALUES (
          ${randomUUID()}::uuid, ${offer.id}::uuid, ${offer.currentRevisionId}::uuid,
          ${product.id}::uuid,
          ${JSON.stringify({ ...offerSnapshot, manufacturerName: { unsafe: true } })}::jsonb,
          ${JSON.stringify(productSnapshot)}::jsonb,
          'STRICT_IDENTITY_EXACT', 'PENDING', ${actor.id}::uuid
        )
      `,
    ).rejects.toThrow(/product_match_proposal_snapshots_check/);
  });

  it('SUP-10/11/12: current identity is exact, duplicate pending proposals are denied, and stale OCC cannot mutate history', async () => {
    const { categoryId, brandId } = await makeCategoryAndBrand();
    const supplier = await makeSupplier('Strict Identity Supplier');
    const product = await makeProduct(categoryId, brandId, 'STRICT-1');
    const offer = await makeOffer(supplier.id, brandId, 'NW-STRICT-1');
    const race = await Promise.all([
      propose(offer, product),
      propose(offer, product),
    ]);
    expect(race.map((item) => item.status).sort()).toEqual([201, 409]);
    const duplicate = race.find((item) => item.status === 409)!;
    expect(duplicate.body.code).toBe('MATCH_ALREADY_PENDING');
    const count = await db!.productMatchProposal.count({
      where: { offerId: offer.id, proposedProductId: product.id },
    });
    expect(count).toBe(1);
    const staleUpdate = await actor.agent.write(
      'PATCH',
      `/v1/staff/supplier-offers/${offer.id}`,
      {
        expectedVersion: 99,
        brandId,
        manufacturerName: 'Changed Northwind Devices',
        originalPartNumber: 'NW-STRICT-1',
        modification: null,
        modificationEvidence: 'CONFIRMED_NONE',
      },
    );
    expect(staleUpdate.status).toBe(409);
    expect(
      await db!.supplierOfferRevision.count({ where: { offerId: offer.id } }),
    ).toBe(1);
  });

  it('SUP-03/04: brand archival serializes with offer creation and revision', async () => {
    const supplier = await makeSupplier('Brand Lock Supplier');
    const concurrentActor = await makeActor(supplierPermissions, 'brand-race');
    const first = await makeCategoryAndBrand();
    const createLock = await holdRowLock('brand', first.brandId);
    try {
      const archive = actor.agent.write(
        'POST',
        `/v1/staff/catalog/brands/${first.brandId}/archive`,
        { expectedVersion: 1 },
      );
      await waitForBlockedQueries('FROM brand WHERE id', createLock.pid);
      const create = concurrentActor.agent.write(
        'POST',
        '/v1/staff/supplier-offers',
        {
          supplierId: supplier.id,
          brandId: first.brandId,
          manufacturerName: 'Northwind Devices',
          originalPartNumber: 'NW-BRAND-CREATE-RACE',
          modification: null,
          modificationEvidence: 'CONFIRMED_NONE',
          purchaseCost: '123.45',
          currency: 'RUB',
          sourceObservedAt: new Date().toISOString(),
        },
      );
      await waitForBlockedQueries('FOR SHARE', createLock.pid);
      createLock.release();
      await createLock.done;
      const [archived, created] = await Promise.all([archive, create]);
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      expect(created.status).toBe(404);
      expect(
        await db!.supplierOffer.count({ where: { supplierId: supplier.id } }),
      ).toBe(0);
    } finally {
      createLock.release();
      await createLock.done;
    }

    const second = await makeCategoryAndBrand();
    const offer = await makeOffer(
      supplier.id,
      second.brandId,
      'NW-BRAND-REVISION-RACE',
    );
    const revisionLock = await holdRowLock('brand', second.brandId);
    try {
      const archive = actor.agent.write(
        'POST',
        `/v1/staff/catalog/brands/${second.brandId}/archive`,
        { expectedVersion: 1 },
      );
      await waitForBlockedQueries('FROM brand WHERE id', revisionLock.pid);
      const revise = concurrentActor.agent.write(
        'PATCH',
        `/v1/staff/supplier-offers/${offer.id}`,
        {
          expectedVersion: offer.version,
          brandId: second.brandId,
          manufacturerName: 'Northwind Devices',
          originalPartNumber: 'NW-BRAND-REVISION-RACE-UPDATED',
          modification: null,
          modificationEvidence: 'CONFIRMED_NONE',
          purchaseCost: '123.45',
          currency: 'RUB',
          sourceObservedAt: new Date().toISOString(),
        },
      );
      await waitForBlockedQueries('FOR SHARE', revisionLock.pid);
      revisionLock.release();
      await revisionLock.done;
      const [archived, revised] = await Promise.all([archive, revise]);
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      expect(revised.status).toBe(404);
      expect(
        await db!.supplierOfferRevision.count({ where: { offerId: offer.id } }),
      ).toBe(1);
    } finally {
      revisionLock.release();
      await revisionLock.done;
    }
  });

  it('SUP-03/07/08: supplier archival serializes with proposal creation and approval', async () => {
    const concurrentActor = await makeActor(
      supplierPermissions,
      'supplier-race',
    );
    const first = await makeCategoryAndBrand();
    const supplierForProposal = await makeSupplier('Proposal Archive Race');
    const proposalProduct = await makeProduct(
      first.categoryId,
      first.brandId,
      'SUPPLIER-ARCHIVE-PROPOSAL-RACE',
    );
    const proposalOffer = await makeOffer(
      supplierForProposal.id,
      first.brandId,
      'NW-SUPPLIER-ARCHIVE-PROPOSAL-RACE',
    );
    const creationLock = await holdRowLock('supplier', supplierForProposal.id);
    try {
      const archive = actor.agent.write(
        'POST',
        `/v1/staff/suppliers/${supplierForProposal.id}/archive`,
        { expectedVersion: 1, reasonCode: 'RACE_ARCHIVE' },
      );
      await waitForBlockedQueries('FROM supplier WHERE id', creationLock.pid);
      const proposal = concurrentActor.agent.write(
        'POST',
        `/v1/staff/supplier-offers/${proposalOffer.id}/match-proposals`,
        {
          productId: proposalProduct.id,
          expectedOfferVersion: proposalOffer.version,
          expectedProductVersion: proposalProduct.version,
        },
        `proposal-race-${randomUUID()}`,
      );
      await waitForBlockedQueries(
        'FROM supplier WHERE id',
        creationLock.pid,
        2,
      );
      creationLock.release();
      await creationLock.done;
      const [archived, created] = await Promise.all([archive, proposal]);
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      expect(created.status).toBe(409);
      expect(created.body.code).toBe('INVALID_STATE_TRANSITION');
      expect(
        await db!.productMatchProposal.count({
          where: { offerId: proposalOffer.id },
        }),
      ).toBe(0);
    } finally {
      creationLock.release();
      await creationLock.done;
    }

    const second = await makeCategoryAndBrand();
    const supplierForDecision = await makeSupplier('Decision Archive Race');
    const decisionProduct = await makeProduct(
      second.categoryId,
      second.brandId,
      'SUPPLIER-ARCHIVE-DECISION-RACE',
    );
    const decisionOffer = await makeOffer(
      supplierForDecision.id,
      second.brandId,
      'NW-SUPPLIER-ARCHIVE-DECISION-RACE',
    );
    const pendingResult = await propose(decisionOffer, decisionProduct);
    expect(pendingResult.status).toBe(201);
    const pendingId = String(record(pendingResult.body.data).id);
    const decisionLock = await holdRowLock('supplier', supplierForDecision.id);
    try {
      const archive = actor.agent.write(
        'POST',
        `/v1/staff/suppliers/${supplierForDecision.id}/archive`,
        { expectedVersion: 1, reasonCode: 'RACE_ARCHIVE' },
      );
      await waitForBlockedQueries('FROM supplier WHERE id', decisionLock.pid);
      const approval = concurrentActor.agent.write(
        'POST',
        `/v1/staff/supplier-match-proposals/${pendingId}/decision`,
        {
          decision: 'APPROVE',
          expectedVersion: 1,
          expectedOfferVersion: decisionOffer.version,
          expectedProductVersion: decisionProduct.version,
          expectedCurrentMatchProposalId: null,
          reasonCode: 'IDENTITY_CONFIRMED',
        },
      );
      await waitForBlockedQueries(
        `FROM supplier WHERE id = $1::uuid FOR UPDATE`,
        decisionLock.pid,
        2,
      );
      decisionLock.release();
      await decisionLock.done;
      const [archived, approved] = await Promise.all([archive, approval]);
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      expect(approved.status).toBe(409);
      expect(approved.body.code).toBe('INVALID_STATE_TRANSITION');
      expect(
        await db!.productMatchProposal.findUniqueOrThrow({
          where: { id: pendingId },
          select: { state: true },
        }),
      ).toEqual({ state: 'PENDING' });
      expect(
        await db!.supplierOffer.findUniqueOrThrow({
          where: { id: decisionOffer.id },
          select: { currentMatchProposalId: true },
        }),
      ).toEqual({ currentMatchProposalId: null });
    } finally {
      decisionLock.release();
      await decisionLock.done;
    }
  });

  it('B06: offer revision audit reports only actual persisted changes, including empty and native numeric/time/null differences', async () => {
    const supplier = await makeSupplier(`B06 audit ${randomUUID()}`);
    const { brandId } = await makeCategoryAndBrand();
    const original = {
      supplierPartNumber: 'SKU original',
      offerName: 'Café',
      sourceBrandText: 'Brand source',
      brandId,
      manufacturerName: 'Northwind Devices',
      originalPartNumber: 'B06-PART',
      modification: null,
      modificationEvidence: 'CONFIRMED_NONE',
      purchaseCost: '99999999999999999999999.12345678901234567891',
      currency: 'RUB',
      sourceVatText: null,
      availabilityText: 'Available',
      leadTimeText: null,
      sourceObservedAt: '2026-12-27T15:00:00.123Z',
      expiresAt: null,
      sourceUrl: 'https://example.com/b06-restricted-original',
    };
    const created = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      {
        supplierId: supplier.id,
        ...original,
      },
    );
    expect(created.status).toBe(201);
    const offerId = String(payload(created).id);
    const path = `/v1/staff/supplier-offers/${offerId}`;
    const priorRevisions = new Map<string, string>();
    const expectedNames = new Map<string, string[]>();
    const savedAudit = new Map<string, unknown>();
    const revisionSnapshot = async (id: string) => {
      const rows = await migrationDb!.$queryRaw<{ snapshot: string }[]>`
        SELECT to_jsonb(r)::text AS snapshot FROM supplier_offer_revision r
        WHERE r.id=${id}::uuid AND r.offer_id=${offerId}::uuid
      `;
      expect(rows).toHaveLength(1);
      return rows[0]!.snapshot;
    };
    priorRevisions.set(
      String(payload(created).revisionId),
      await revisionSnapshot(String(payload(created).revisionId)),
    );
    let version = 1;
    const revise = async (
      fields: Record<string, unknown>,
      names: string[],
      key?: string,
    ) => {
      const result = await actor.agent.write(
        'PATCH',
        path,
        { expectedVersion: version, ...fields },
        key,
      );
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      version++;
      const receipt = payload(result);
      const revisionId = String(receipt.revisionId);
      expect(receipt).toEqual({ id: offerId, revisionId, version });
      expect(priorRevisions.has(revisionId)).toBe(false);
      expectedNames.set(revisionId, names);
      priorRevisions.set(revisionId, await revisionSnapshot(revisionId));
      const rows = await migrationDb!.auditEvent.findMany({
        where: {
          entityType: 'SupplierOffer',
          entityId: offerId,
          action: 'supplier_offer.revised',
        },
      });
      expect(rows).toHaveLength(expectedNames.size);
      const event = rows.find(
        (row) => record(row.changes).revisionId === revisionId,
      );
      expect(event).toBeDefined();
      expect(event!.changes).toEqual({
        supplierId: supplier.id,
        offerId,
        revisionId,
        actorId: actor.id,
        version,
        changedFieldNames: names,
      });
      for (const row of rows) {
        if (savedAudit.has(row.id))
          expect(row.changes).toEqual(savedAudit.get(row.id));
        else savedAudit.set(row.id, row.changes);
      }
      return result;
    };

    const priceOnly = {
      ...original,
      purchaseCost: '99999999999999999999999.12345678901234567892',
    };
    const key = `b06-replay-${randomUUID()}`;
    const priceReceipt = await revise(priceOnly, ['purchaseCost'], key);
    // Same exact instant via a different explicit offset, and the same NFC text
    // via decomposed characters and outer spaces. Every actual stored value is unchanged.
    const equivalent = {
      ...priceOnly,
      offerName: ' Cafe\u0301 ',
      sourceObservedAt: '2026-12-28T01:00:00.123+10:00',
    };
    await revise(equivalent, []);
    const partial = {
      ...equivalent,
      purchaseCost: null,
      currency: null,
      sourceVatText: 'Source VAT',
      availabilityText: null,
      expiresAt: '2026-12-29T15:00:00.123Z',
    };
    await revise(partial, [
      'availabilityText',
      'currency',
      'expiresAt',
      'purchaseCost',
      'sourceVatText',
    ]);
    const everyField = {
      supplierPartNumber: null,
      offerName: 'New offer name',
      sourceBrandText: null,
      brandId: null,
      manufacturerName: null,
      originalPartNumber: 'B06-NEW',
      modification: 'New variant',
      modificationEvidence: 'SPECIFIED',
      purchaseCost: '10.0000000000000000001',
      currency: 'EUR',
      sourceVatText: null,
      availabilityText: 'New available',
      leadTimeText: 'Next week',
      sourceObservedAt: '2026-12-28T15:00:00.123Z',
      expiresAt: null,
      sourceUrl: null,
    };
    await revise(everyField, Object.keys(everyField).sort());

    // A replay of the earlier accepted command must reuse its receipt and must
    // not append another snapshot/event, even after later revisions advanced it.
    const replay = await actor.agent.write(
      'PATCH',
      path,
      { expectedVersion: 1, ...priceOnly },
      key,
    );
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(priceReceipt.body);
    const root = await migrationDb!.supplierOffer.findUniqueOrThrow({
      where: { id: offerId },
    });
    expect(root.version).toBe(5);
    expect(root.currentRevisionId).toBe([...priorRevisions.keys()].at(-1));
    expect(
      await migrationDb!.supplierOfferRevision.count({ where: { offerId } }),
    ).toBe(5);
    for (const [id, snapshot] of priorRevisions)
      expect(await revisionSnapshot(id)).toBe(snapshot);
    const allEvents = await migrationDb!.auditEvent.findMany({
      where: {
        entityType: 'SupplierOffer',
        entityId: offerId,
        action: 'supplier_offer.revised',
      },
    });
    expect(allEvents).toHaveLength(4);
    for (const event of allEvents)
      expect(event.changes).toEqual(savedAudit.get(event.id));
    const audit = await actor.agent.request('GET', `${path}/audit`);
    expect(audit.status).toBe(200);
    const projected = (audit.body.data as JsonRecord[]).filter(
      (row) => row.action === 'supplier_offer.revised',
    );
    expect(projected).toHaveLength(4);
    for (const row of projected)
      expect(row.changedFieldNames).toEqual(
        record(savedAudit.get(String(row.id))).changedFieldNames,
      );
    expect(JSON.stringify(projected)).not.toContain('b06-restricted-original');
    expect(JSON.stringify(projected)).not.toContain(priceOnly.purchaseCost);
  });

  it('B05 shared writer: exact native source/expiry microseconds survive creation, equivalent offsets and unrelated offer revision', async () => {
    const supplier = await makeSupplier(`B05 native writer ${randomUUID()}`);
    const original = {
      brandId: null,
      manufacturerName: 'Northwind',
      originalPartNumber: 'B05-NATIVE-WRITER',
      modification: null,
      modificationEvidence: 'CONFIRMED_NONE',
      purchaseCost: '10.1234567890123456789',
      currency: 'RUB',
      sourceObservedAt: '2026-12-28T01:00:00.123456+10:00',
      expiresAt: '2026-12-29T15:00:00.654321Z',
    };
    const created = await actor.agent.write(
      'POST',
      '/v1/staff/supplier-offers',
      { supplierId: supplier.id, ...original },
    );
    expect(created.status).toBe(201);
    const offerId = String(payload(created).id);
    const path = `/v1/staff/supplier-offers/${offerId}`;
    const nativeDates = async (revisionId: string) => {
      const rows = await migrationDb!.$queryRaw<
        { source: string | null; expiry: string | null }[]
      >`
        SELECT to_char(source_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source,
               to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expiry
        FROM supplier_offer_revision WHERE id=${revisionId}::uuid AND offer_id=${offerId}::uuid
      `;
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };
    const createdId = String(payload(created).revisionId);
    const initial = {
      source: '2026-12-27T15:00:00.123456Z',
      expiry: '2026-12-29T15:00:00.654321Z',
    };
    expect(await nativeDates(createdId)).toEqual(initial);
    const revise = async (
      expectedVersion: number,
      fields: Record<string, unknown>,
      expectedNames: string[],
    ) => {
      const result = await actor.agent.write('PATCH', path, {
        expectedVersion,
        ...fields,
      });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      const id = String(payload(result).revisionId);
      const rows = await migrationDb!.auditEvent.findMany({
        where: {
          entityId: offerId,
          entityType: 'SupplierOffer',
          action: 'supplier_offer.revised',
        },
      });
      const event = rows.find((row) => record(row.changes).revisionId === id);
      expect(record(event?.changes).changedFieldNames).toEqual(expectedNames);
      return id;
    };
    const sameInstants = {
      ...original,
      sourceObservedAt: initial.source,
      expiresAt: '2026-12-30T01:00:00.654321+10:00',
    };
    const noOp = await revise(1, sameInstants, []);
    expect(await nativeDates(noOp)).toEqual(initial);
    const priceOnly = {
      ...sameInstants,
      purchaseCost: '10.123456789012345679',
    };
    const priceId = await revise(2, priceOnly, ['purchaseCost']);
    expect(await nativeDates(priceId)).toEqual(initial);
    const timeOnly = {
      ...priceOnly,
      sourceObservedAt: '2026-12-27T15:00:00.123457Z',
      expiresAt: null,
    };
    const timeId = await revise(3, timeOnly, ['expiresAt', 'sourceObservedAt']);
    expect(await nativeDates(timeId)).toEqual({
      source: '2026-12-27T15:00:00.123457Z',
      expiry: null,
    });
    const legacy = {
      ...timeOnly,
      sourceObservedAt: '2026-12-27',
      expiresAt: '2026-12-29T15:00:00.000001Z',
    };
    const legacyId = await revise(4, legacy, ['expiresAt', 'sourceObservedAt']);
    expect(await nativeDates(legacyId)).toEqual({
      source: '2026-12-27T00:00:00.000000Z',
      expiry: '2026-12-29T15:00:00.000001Z',
    });
    const missing = { ...legacy, sourceObservedAt: null, expiresAt: null };
    const missingId = await revise(5, missing, [
      'expiresAt',
      'sourceObservedAt',
    ]);
    expect(await nativeDates(missingId)).toEqual({
      source: null,
      expiry: null,
    });
    for (const invalid of [
      '0001-01-01T00:00:00.000001+00:01',
      '9999-12-31T23:59:59.999999-00:01',
      '9999-12-31T23:59:59.9999995Z',
    ]) {
      const denied = await actor.agent.write('PATCH', path, {
        expectedVersion: 6,
        ...missing,
        sourceObservedAt: invalid,
      });
      expect(denied.status).toBe(400);
      expect(denied.body.code).toBe('VALIDATION_ERROR');
      expect(
        await migrationDb!.supplierOfferRevision.count({ where: { offerId } }),
      ).toBe(6);
    }
    const representable = {
      ...missing,
      sourceObservedAt: '0001-01-01T00:00:00.000001Z',
      expiresAt: '9999-12-31T23:59:59.999999Z',
    };
    const edgeId = await revise(6, representable, [
      'expiresAt',
      'sourceObservedAt',
    ]);
    expect(await nativeDates(edgeId)).toEqual({
      source: representable.sourceObservedAt,
      expiry: representable.expiresAt,
    });

    for (const id of [createdId, noOp, priceId])
      expect(await nativeDates(id)).toEqual(initial);
    expect(
      await migrationDb!.supplierOfferRevision.count({ where: { offerId } }),
    ).toBe(7);
  });

  it('supplier freshness read: native UTC exact revision dates and shared freshness in existing HTTP views', async () => {
    const oldWindow = process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
    const nativeText = (value: string | null) =>
      value === null ? null : value.replace(/(\.\d{3})000Z$/, '$1Z');
    async function nativeRevision(id: string) {
      const rows = await migrationDb!.$queryRaw<
        {
          id: string;
          revisionNo: number;
          sourceObservedAt: string | null;
          expiresAt: string | null;
          recordedAt: string;
        }[]
      >`
        SELECT id::text AS id, revision_no AS "revisionNo",
          to_char(source_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sourceObservedAt",
          to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
          to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt"
        FROM supplier_offer_revision WHERE id=${id}::uuid
      `;
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      return {
        ...row,
        sourceObservedAt: nativeText(row.sourceObservedAt),
        expiresAt: nativeText(row.expiresAt),
        recordedAt: nativeText(row.recordedAt),
      };
    }
    const revisionKeys = [
      'id',
      'revisionNo',
      'supplierPartNumber',
      'offerName',
      'sourceBrandText',
      'brandId',
      'manufacturerName',
      'originalPartNumber',
      'modification',
      'modificationEvidence',
      'purchaseCost',
      'currency',
      'sourceVatText',
      'availabilityText',
      'leadTimeText',
      'sourceObservedAt',
      'expiresAt',
      'sourceUrl',
      'origin',
      'recordedAt',
      'recordedByStaffUserId',
    ].sort();
    const verifyRevision = (
      actual: JsonRecord,
      expected: Awaited<ReturnType<typeof nativeRevision>>,
    ) => {
      expect(Object.keys(actual).sort()).toEqual(revisionKeys);
      for (const [k, v] of Object.entries(expected))
        expect(actual[k], k).toBe(v);
    };
    try {
      process.env.SUPPLIER_OFFER_FRESHNESS_DAYS = '1';
      const [{ ms }] = await migrationDb!.$queryRaw<[{ ms: string }]>`
        SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS ms
      `;
      const base = Number(ms);
      const minute = 60_000;
      const day = 86_400_000;
      function instant(offset: number, fraction: string, zoneHours = 0) {
        return new Date(base + offset + zoneHours * 3600000)
          .toISOString()
          .replace(/\.\d{3}Z$/, `.${fraction}${zoneHours ? '+10:00' : 'Z'}`);
      }
      const supplier = await makeSupplier(
        'Native freshness read ' + randomUUID(),
      );
      const { brandId } = await makeCategoryAndBrand();
      function body(
        label: string,
        sourceObservedAt: string | null,
        expiresAt: string | null,
        purchaseCost = '10',
      ) {
        return {
          supplierId: supplier.id,
          brandId,
          manufacturerName: 'Synthetic freshness read',
          originalPartNumber: `NATIVE-READ-${label}`,
          modification: null,
          modificationEvidence: 'CONFIRMED_NONE',
          purchaseCost,
          currency: 'RUB',
          sourceObservedAt,
          expiresAt,
        };
      }
      const cases = [
        {
          label: 'explicit-current',
          source: instant(-2 * day, '123456', 10),
          expiry: instant(15 * minute, '123'),
          expectedSource: instant(-2 * day, '123456'),
          expectedExpiry: instant(15 * minute, '123'),
          freshness: 'CURRENT',
        },
        {
          label: 'explicit-stale',
          source: instant(-minute, '654321'),
          expiry: instant(-15 * minute, '654321', 10),
          expectedSource: instant(-minute, '654321'),
          expectedExpiry: instant(-15 * minute, '654321'),
          freshness: 'STALE',
        },
        {
          label: 'fallback-current',
          source: instant(-day + 15 * minute, '000001'),
          expiry: null,
          expectedSource: instant(-day + 15 * minute, '000001'),
          expectedExpiry: null,
          freshness: 'CURRENT',
        },
        {
          label: 'fallback-stale',
          source: instant(-day - 15 * minute, '123'),
          expiry: null,
          expectedSource: instant(-day - 15 * minute, '123'),
          expectedExpiry: null,
          freshness: 'STALE',
        },
        {
          label: 'undated',
          source: null,
          expiry: null,
          expectedSource: null,
          expectedExpiry: null,
          freshness: 'CURRENT',
        },
      ];
      const offers = new Map<
        string,
        {
          id: string;
          revision: Awaited<ReturnType<typeof nativeRevision>>;
          freshness: string;
        }
      >();
      for (const c of cases) {
        const created = await actor.agent.write(
          'POST',
          '/v1/staff/supplier-offers',
          body(c.label, c.source, c.expiry),
        );
        expect(created.status).toBe(201);
        const receipt = payload(created);
        const revision = await nativeRevision(String(receipt.revisionId));
        expect(revision.sourceObservedAt).toBe(c.expectedSource);
        expect(revision.expiresAt).toBe(c.expectedExpiry);
        offers.set(c.label, {
          id: String(receipt.id),
          revision,
          freshness: c.freshness,
        });
      }
      async function list(path: string) {
        const response = await actor.agent.request('GET', path);
        expect(response.status).toBe(200);
        expect(response.body.data).toBeInstanceOf(Array);
        expect(record(response.body.meta).nextCursor).toBeNull();
        return (response.body.data as JsonRecord[]).map(record);
      }
      const globalPath = `/v1/staff/supplier-offers?supplierId=${supplier.id}&sortBy=supplierName&limit=50`;
      const nestedPath = `/v1/staff/suppliers/${supplier.id}/offers?limit=50`;
      async function verifyPhase() {
        const unfiltered = await list(globalPath);
        const nested = await list(nestedPath);
        const ids = [...offers.values()].map((o) => o.id).sort();
        expect(unfiltered.map((o) => String(o.id)).sort()).toEqual(ids);
        expect(nested.map((o) => String(o.id)).sort()).toEqual(ids);
        for (const offer of offers.values()) {
          const detail = await actor.agent.request(
            'GET',
            `/v1/staff/supplier-offers/${offer.id}`,
          );
          expect(detail.status).toBe(200);
          const view = payload(detail);
          verifyRevision(record(view.currentRevision), offer.revision);
          expect(view.freshness).toBe(offer.freshness);
          expect(unfiltered.find((o) => o.id === offer.id)).toEqual(view);
          expect(nested.find((o) => o.id === offer.id)).toEqual(view);
        }
        for (const freshness of ['CURRENT', 'STALE', 'UNKNOWN']) {
          const filtered = await list(`${globalPath}&freshness=${freshness}`);
          expect(filtered.map((o) => String(o.id)).sort()).toEqual(
            [...offers.values()]
              .filter((o) => o.freshness === freshness)
              .map((o) => o.id)
              .sort(),
          );
          for (const result of filtered) {
            expect(result.freshness).toBe(freshness);
            expect(result).toEqual(unfiltered.find((o) => o.id === result.id));
          }
        }
      }
      await verifyPhase();
      const edited = offers.get('explicit-current')!;
      const previous = edited.revision;
      const detail = await actor.agent.request(
        'GET',
        `/v1/staff/supplier-offers/${edited.id}`,
      );
      const roundtripSource = record(payload(detail).currentRevision)
        .sourceObservedAt as string;
      expect(roundtripSource).toBe(previous.sourceObservedAt);
      const { supplierId: _supplier, ...changed } = body(
        'explicit-current',
        roundtripSource,
        instant(-20 * minute, '234567'),
        '11',
      );
      void _supplier;
      const revised = await actor.agent.write(
        'PATCH',
        `/v1/staff/supplier-offers/${edited.id}`,
        { expectedVersion: 1, ...changed },
      );
      expect(revised.status).toBe(200);
      edited.revision = await nativeRevision(
        String(payload(revised).revisionId),
      );
      expect(edited.revision.sourceObservedAt).toBe(previous.sourceObservedAt);
      expect(edited.revision.expiresAt).toBe(instant(-20 * minute, '234567'));
      expect(await nativeRevision(previous.id)).toEqual(previous);
      edited.freshness = 'STALE';
      await verifyPhase();
      const historyPath = `/v1/staff/supplier-offers/${edited.id}/revisions?limit=50`;
      const history = await list(historyPath);
      expect(history.map((r) => r.id)).toEqual([
        edited.revision.id,
        previous.id,
      ]);
      verifyRevision(history[0]!, edited.revision);
      verifyRevision(history[1]!, previous);
      delete process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
      for (const offer of offers.values())
        if (offer.revision.expiresAt === null) offer.freshness = 'UNKNOWN';
      await verifyPhase();
      for (const path of [
        globalPath,
        nestedPath,
        `/v1/staff/supplier-offers/${edited.id}`,
        historyPath,
      ]) {
        expect(
          (await readerWithoutSupplierRead.agent.request('GET', path)).status,
        ).toBe(403);
      }
      const edgeSource = '0001-01-01T00:00:00.000001Z';
      const edgeExpiry = '9999-12-31T23:59:59.999999Z';
      const edge = await actor.agent.write(
        'POST',
        '/v1/staff/supplier-offers',
        body('edge', edgeSource, edgeExpiry),
      );
      expect(edge.status).toBe(201);
      const edgeRevision = await nativeRevision(
        String(payload(edge).revisionId),
      );
      expect(edgeRevision.sourceObservedAt).toBe(edgeSource);
      expect(edgeRevision.expiresAt).toBe(edgeExpiry);
      const edgeDetail = await actor.agent.request(
        'GET',
        `/v1/staff/supplier-offers/${String(payload(edge).id)}`,
      );
      expect(edgeDetail.status).toBe(200);
      verifyRevision(record(payload(edgeDetail).currentRevision), edgeRevision);
      expect(payload(edgeDetail).freshness).toBe('CURRENT');
    } finally {
      if (oldWindow === undefined)
        delete process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
      else process.env.SUPPLIER_OFFER_FRESHNESS_DAYS = oldWindow;
    }
  }, 120_000);

  it('M3-PRICE-BASIS-1: manual monetary revision controls price age without rewriting raw dates', async () => {
    const oldWindow = process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
    try {
      process.env.SUPPLIER_OFFER_FRESHNESS_DAYS = '30';
      const supplier = await makeSupplier('TEST price basis ' + randomUUID());
      const id = randomUUID(),
        initialId = randomUUID();
      const initialInstant = '2024-03-15T01:02:03.123456Z';
      // Synthetic historical immutable first revision; all edits go through staff HTTP.
      await migrationDb!.$transaction(async (tx) => {
        await tx.supplierOffer.create({
          data: {
            id,
            supplierId: supplier.id,
            state: 'ACTIVE',
            currentRevisionId: initialId,
            createdByStaffUserId: actor.id,
            updatedByStaffUserId: actor.id,
          },
        });
        await tx.$executeRaw`
          INSERT INTO supplier_offer_revision (
            id,offer_id,revision_no,manufacturer_name,original_part_number,modification_evidence,
            purchase_cost,currency,availability_text,origin,recorded_by_staff_user_id,recorded_at
          ) VALUES (${initialId}::uuid,${id}::uuid,1,'TEST Instruments','TEST-PRICE-BASIS',
            'CONFIRMED_NONE',1250,'RUB','OLD','MANUAL',${actor.id}::uuid,${initialInstant}::timestamptz)
        `;
      });
      const path = `/v1/staff/supplier-offers/${id}`;
      const global = `/v1/staff/supplier-offers?supplierId=${supplier.id}&sortBy=purchaseCost&sortDirection=ASC`;
      const initial = await migrationDb!.$queryRaw<{ row: string }[]>`
        SELECT to_jsonb(r)::text AS row FROM supplier_offer_revision r WHERE id=${initialId}::uuid
      `;
      const listed = async (url: string) => {
        const response = await actor.agent.request('GET', url);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return response.body.data as JsonRecord[];
      };
      async function verify(
        freshness: string,
        cost: string | null,
        currency: string | null,
      ) {
        const response = await actor.agent.request('GET', path);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        const view = payload(response);
        expect(view.freshness).toBe(freshness);
        expect(record(view.currentRevision)).toMatchObject({
          purchaseCost: cost,
          currency,
        });
        expect(await listed(global)).toEqual([view]);
        expect(
          await listed(`/v1/staff/suppliers/${supplier.id}/offers`),
        ).toEqual([view]);
        for (const candidate of ['CURRENT', 'STALE', 'UNKNOWN']) {
          expect(await listed(`${global}&freshness=${candidate}`)).toEqual(
            candidate === freshness ? [view] : [],
          );
        }
        return record(view.currentRevision);
      }
      let version = 1;
      let facts: Record<string, unknown> = {
        manufacturerName: 'TEST Instruments',
        originalPartNumber: 'TEST-PRICE-BASIS',
        modification: null,
        modificationEvidence: 'CONFIRMED_NONE',
        brandId: null,
        purchaseCost: '1250',
        currency: 'RUB',
        availabilityText: 'OLD',
        sourceObservedAt: null,
        expiresAt: null,
      };
      async function revise(changes: Record<string, unknown>) {
        facts = { ...facts, ...changes };
        const result = await actor.agent.write('PATCH', path, {
          expectedVersion: version,
          ...facts,
        });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
        version++;
        return String(payload(result).revisionId);
      }
      await verify('STALE', '1250', 'RUB');
      const sameMoney = await revise({ availabilityText: 'NOW' });
      const unchanged = await verify('STALE', '1250', 'RUB');
      expect(unchanged).toMatchObject({
        id: sameMoney,
        sourceObservedAt: null,
        expiresAt: null,
      });
      expect(unchanged.recordedAt).not.toBe(initialInstant);
      for (const [asOf, expected] of [
        ['2024-04-14T01:02:03.123455Z', 'CURRENT'],
        ['2024-04-14T01:02:03.123456Z', 'STALE'],
      ]) {
        expect(
          await migrationDb!.$queryRaw<{ freshness: string }[]>`
          SELECT ${offerFreshnessSql({ asOf: asOf!, freshnessDays: 30 })} AS freshness
          FROM supplier_offer_revision r WHERE r.id=${sameMoney}::uuid
        `,
        ).toEqual([{ freshness: expected }]);
      }
      const [recent] = await migrationDb!.$queryRaw<{ utc: string }[]>`
        SELECT to_char((clock_timestamp() - interval '1 minute') AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS utc
      `;
      expect(recent).toBeDefined();
      const newerSource = recent!.utc.replace(/(\.\d{3})000Z$/, '$1Z');
      await revise({ sourceObservedAt: newerSource });
      expect(await verify('STALE', '1250', 'RUB')).toMatchObject({
        sourceObservedAt: newerSource,
      });
      const explicitFuture = '9999-12-31T23:59:59.999999Z';
      await revise({ expiresAt: explicitFuture });
      expect(await verify('CURRENT', '1250', 'RUB')).toMatchObject({
        expiresAt: explicitFuture,
        sourceObservedAt: newerSource,
      });
      await revise({ expiresAt: initialInstant });
      await verify('STALE', '1250', 'RUB');
      await revise({ expiresAt: null, sourceObservedAt: null });
      await verify('STALE', '1250', 'RUB');
      await revise({ purchaseCost: '1250.0000001' });
      await verify('CURRENT', '1250.0000001', 'RUB');
      await revise({
        purchaseCost: '1250.0000002',
        sourceObservedAt: initialInstant,
      });
      await verify('STALE', '1250.0000002', 'RUB');
      await revise({ sourceObservedAt: null });
      await verify('STALE', '1250.0000002', 'RUB');
      await revise({ currency: 'CNY' });
      await verify('CURRENT', '1250.0000002', 'CNY');
      await revise({ purchaseCost: null, currency: null });
      await verify('CURRENT', null, null); // preserved legacy offer-level freshness
      await revise({ purchaseCost: '1250', currency: 'RUB' });
      await verify('CURRENT', '1250', 'RUB');
      const invalid = await actor.agent.write('PATCH', path, {
        expectedVersion: version,
        ...facts,
        currency: null,
      });
      expect(invalid.status).toBe(400);
      expect(
        await migrationDb!.supplierOfferRevision.count({
          where: { offerId: id },
        }),
      ).toBe(version);
      delete process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
      await verify('UNKNOWN', '1250', 'RUB');
      await revise({ expiresAt: explicitFuture });
      await verify('CURRENT', '1250', 'RUB');
      expect(
        await migrationDb!.$queryRaw<{ row: string }[]>`
        SELECT to_jsonb(r)::text AS row FROM supplier_offer_revision r WHERE id=${initialId}::uuid
      `,
      ).toEqual(initial);
      for (const u of [
        path,
        global,
        `/v1/staff/suppliers/${supplier.id}/offers`,
      ])
        expect(
          (await readerWithoutSupplierRead.agent.request('GET', u)).status,
        ).toBe(403);
    } finally {
      if (oldWindow === undefined)
        delete process.env.SUPPLIER_OFFER_FRESHNESS_DAYS;
      else process.env.SUPPLIER_OFFER_FRESHNESS_DAYS = oldWindow;
    }
  }, 120_000);

  it('M3-PRICE-BASIS-1: native history is scoped, gap-safe and conservative for invalid basis', async () => {
    const supplier = await makeSupplier(
      'TEST isolated basis plan ' + randomUUID(),
    );
    const expectedRollback = new Error(
      'Rollback disposable synthetic plan population',
    );
    await expect(
      migrationDb!.$transaction(
        async (tx) => {
          const a = randomUUID(),
            a1 = randomUUID(),
            a3 = randomUUID(),
            a7 = randomUUID(),
            a9 = randomUUID();
          const b = randomUUID(),
            b1 = randomUUID(),
            b2 = randomUUID();
          for (const [id, currentRevisionId] of [
            [a, a9],
            [b, b2],
          ] as const) {
            await tx.supplierOffer.create({
              data: {
                id,
                currentRevisionId,
                supplierId: supplier.id,
                state: 'ACTIVE',
                createdByStaffUserId: actor.id,
                updatedByStaffUserId: actor.id,
              },
            });
          }
          await tx.$executeRaw`
        INSERT INTO supplier_offer_revision (id,offer_id,revision_no,modification_evidence,purchase_cost,currency,origin,recorded_by_staff_user_id,recorded_at,source_observed_at)
        VALUES
          (${a1}::uuid,${a}::uuid,1,'CONFIRMED_NONE',1250,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2020-01-01 01:00:00+00',NULL),
          (${a3}::uuid,${a}::uuid,3,'CONFIRMED_NONE',1500,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2024-01-01 01:00:00+00',NULL),
          (${a7}::uuid,${a}::uuid,7,'CONFIRMED_NONE',1250.00,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2024-12-01 01:00:00+00',TIMESTAMPTZ '2024-03-15 01:02:03.123456+00'),
          (${a9}::uuid,${a}::uuid,9,'CONFIRMED_NONE',1250.0,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2024-03-01 01:00:00+00',TIMESTAMPTZ '2026-01-01 01:00:00+00'),
          (${b1}::uuid,${b}::uuid,1,'CONFIRMED_NONE',1250,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2020-01-01 01:00:00+00','infinity'::timestamptz),
          (${b2}::uuid,${b}::uuid,2,'CONFIRMED_NONE',1250,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2026-01-01 01:00:00+00',NULL)
      `;
          // Real populated histories with identical money in unrelated offers. This
          // synthetic fixture is rolled back, so other API tests see no extra rows.
          await tx.$executeRaw`CREATE TEMP TABLE m3_basis_plan_fixture(offer_id uuid, r1 uuid, r2 uuid, r3 uuid) ON COMMIT DROP`;
          await tx.$executeRaw`INSERT INTO m3_basis_plan_fixture SELECT gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid() FROM generate_series(1,128)`;
          await tx.$executeRaw`
        INSERT INTO supplier_offer (id,supplier_id,state,current_revision_id,created_by_staff_user_id,updated_by_staff_user_id)
        SELECT offer_id,${supplier.id}::uuid,'ACTIVE',r3,${actor.id}::uuid,${actor.id}::uuid FROM m3_basis_plan_fixture
      `;
          await tx.$executeRaw`
        INSERT INTO supplier_offer_revision (id,offer_id,revision_no,modification_evidence,purchase_cost,currency,origin,recorded_by_staff_user_id,recorded_at)
        SELECT v.id,p.offer_id,v.no,'CONFIRMED_NONE',1250,'RUB','MANUAL',${actor.id}::uuid,TIMESTAMPTZ '2020-01-01 01:00:00+00'
        FROM m3_basis_plan_fixture p CROSS JOIN LATERAL (VALUES(p.r1,1),(p.r2,2),(p.r3,3)) v(id,no)
      `;
          await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
          const asOf = '2024-04-14T01:02:03.123456Z';
          const predicate = offerFreshnessSql({ asOf, freshnessDays: 30 });
          const read = async (id: string, asOf: string) => tx.$queryRaw<
            { freshness: string }[]
          >`
        SELECT ${offerFreshnessSql({ asOf, freshnessDays: 30 })} AS freshness FROM supplier_offer_revision r WHERE r.id=${id}::uuid
      `;
          expect(await read(a9, '2024-04-14T01:02:03.123455Z')).toEqual([
            { freshness: 'CURRENT' },
          ]);
          expect(await read(a9, asOf)).toEqual([{ freshness: 'STALE' }]);
          expect(await read(b2, asOf)).toEqual([{ freshness: 'UNKNOWN' }]);
          const rows = await tx.$queryRaw<{ 'QUERY PLAN': unknown }[]>`
        EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)
        SELECT ${predicate} AS freshness FROM supplier_offer_revision r WHERE r.id=${a9}::uuid
      `;
          const planJson = JSON.stringify(rows);
          const indexed =
            planJson.match(/"Index Cond":"[^"\n]*offer_id[^"\n]*"/g) ?? [];
          expect(indexed.length, planJson).toBeGreaterThanOrEqual(2);
          throw expectedRollback;
        },
        { timeout: 20_000 },
      ),
    ).rejects.toBe(expectedRollback);
    expect(
      await migrationDb!.supplierOffer.count({
        where: { supplierId: supplier.id },
      }),
    ).toBe(0);
  }, 30_000);

  it('supplier freshness read: shared native predicate has exact microsecond expiry and elapsed-window boundaries', async () => {
    const asOf = '2026-12-28T15:00:00.123456Z';
    const check = async (freshnessDays: number | null) => migrationDb!
      .$queryRaw<{ label: string; freshness: string }[]>`
      SELECT r.label, ${offerFreshnessAtReferenceSql({ asOf, freshnessDays }, Prisma.sql`COALESCE(r.source_observed_at,r.recorded_at)`)} AS freshness
      FROM (VALUES
        ('expiry-exact', ${asOf}::timestamptz, NULL::timestamptz, ${asOf}::timestamptz),
        ('expiry-future', '2026-12-28T15:00:00.123457Z'::timestamptz, NULL::timestamptz, ${asOf}::timestamptz),
        ('age-exact', NULL::timestamptz, '2026-12-27T15:00:00.123456Z'::timestamptz, ${asOf}::timestamptz),
        ('age-future', NULL::timestamptz, '2026-12-27T15:00:00.123457Z'::timestamptz, ${asOf}::timestamptz),
        ('recorded-exact', NULL::timestamptz, NULL::timestamptz, '2026-12-27T15:00:00.123456Z'::timestamptz)
      ) AS r(label,expires_at,source_observed_at,recorded_at) ORDER BY r.label
    `;
    expect(await check(1)).toEqual([
      { label: 'age-exact', freshness: 'STALE' },
      { label: 'age-future', freshness: 'CURRENT' },
      { label: 'expiry-exact', freshness: 'STALE' },
      { label: 'expiry-future', freshness: 'CURRENT' },
      { label: 'recorded-exact', freshness: 'STALE' },
    ]);
    expect(await check(null)).toEqual([
      { label: 'age-exact', freshness: 'UNKNOWN' },
      { label: 'age-future', freshness: 'UNKNOWN' },
      { label: 'expiry-exact', freshness: 'STALE' },
      { label: 'expiry-future', freshness: 'CURRENT' },
      { label: 'recorded-exact', freshness: 'UNKNOWN' },
    ]);
  });

  // The consumer follows the opaque token verbatim. Only the v1 compatibility
  // witness below rebuilds a previously issued three-digit timestamp token.
  async function supplierPage(path: string, cursor?: string) {
    const join = path.includes('?') ? '&' : '?';
    const result = await actor.agent.request(
      'GET',
      path +
        join +
        'limit=1' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const next = record(result.body.meta).nextCursor as string | null;
    if (next !== null) expect(next).toMatch(/^[A-Za-z0-9_-]{1,512}$/);
    return { data: result.body.data as JsonRecord[], next };
  }

  function legacyInstant(cursor: string, field: string, stamp: string) {
    const keys = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as JsonRecord;
    keys[field] = stamp.slice(0, 23) + 'Z';
    return Buffer.from(JSON.stringify(keys)).toString('base64url');
  }

  it('B04 observedAt: both directions traverse exact UTC microseconds, ties and the former millisecond cursor', async () => {
    const supplier = await makeSupplier('Observed-time pages ' + randomUUID());
    const rows: { id: string; utc: string }[] = [];
    for (const [i, fraction] of [
      '000801',
      '000199',
      '000801',
      '000803',
    ].entries()) {
      const w = await actor.agent.write('POST', '/v1/staff/supplier-offers', {
        supplierId: supplier.id,
        supplierPartNumber: 'TIME-' + i,
        brandId: null,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        modificationEvidence: 'UNKNOWN',
        sourceObservedAt: '2025-01-02T12:34:56.' + fraction + '+03:00',
      });
      expect(w.status, JSON.stringify(w.body)).toBe(201);
      rows.push({
        id: String(payload(w).id),
        utc: '2025-01-02T09:34:56.' + fraction + 'Z',
      });
    }
    const allAsc = await actor.agent.request(
      'GET',
      '/v1/staff/supplier-offers?supplierId=' +
        supplier.id +
        '&sortBy=observedAt&sortDirection=ASC',
    );
    expect(allAsc.status).toBe(200);
    expect(
      (allAsc.body.data as JsonRecord[]).map(
        (r) => record(r.currentRevision).sourceObservedAt,
      ),
    ).toEqual(rows.map((r) => r.utc).sort());
    for (const dir of ['DESC', 'ASC']) {
      const ordered = [...rows].sort((a, b) =>
        a.utc === b.utc
          ? a.id.localeCompare(b.id)
          : a.utc.localeCompare(b.utc) * (dir === 'ASC' ? 1 : -1),
      );
      const path =
        '/v1/staff/supplier-offers?supplierId=' +
        supplier.id +
        '&sortBy=observedAt&sortDirection=' +
        dir;
      let next: string | null = null;
      for (const [i, wanted] of ordered.entries()) {
        const page = await supplierPage(path, next ?? undefined);
        expect(
          page.data.map((r) => [
            r.id,
            record(r.currentRevision).sourceObservedAt,
          ]),
        ).toEqual([[wanted.id, wanted.utc]]);
        if (i === 0 && dir === 'DESC') {
          const old = await supplierPage(
            path,
            legacyInstant(page.next!, 'observedAt', wanted.utc),
          );
          expect(old.data.map((r) => r.id)).toEqual([ordered[1]!.id]);
        }
        next = page.next;
        expect(next !== null).toBe(i < ordered.length - 1);
      }
    }
  });

  it('B04 historic ASC cursor: the old server served DESC; finish that traversal without dropping rows', async () => {
    const supplier = await makeSupplier('Historic order ' + randomUUID());
    // Distinct exact milliseconds isolate this from the separate precision bug.
    const expected: string[] = [];
    for (const ms of ['921', '520', '210', '010']) {
      const offer = await actor.agent.write(
        'POST',
        '/v1/staff/supplier-offers',
        {
          supplierId: supplier.id,
          brandId: null,
          manufacturerName: null,
          originalPartNumber: null,
          modification: null,
          modificationEvidence: 'UNKNOWN',
          sourceObservedAt: '2025-01-05T00:00:00.' + ms + 'Z',
        },
      );
      expect(offer.status, JSON.stringify(offer.body)).toBe(201);
      expected.push(String(payload(offer).id));
    }
    const path =
      '/v1/staff/supplier-offers?supplierId=' +
      supplier.id +
      '&sortBy=observedAt&sortDirection=ASC';
    const fresh = await supplierPage(path);
    expect(fresh.data.map((r) => r.id)).toEqual([expected[3]]);
    // Authentic old v1 shape: ASC query fingerprint, but ID and timestamp of
    // the DESC first page. PostgreSQL/UTC on the previous release emitted .921Z.
    const unpacked = JSON.parse(
      Buffer.from(fresh.next!, 'base64url').toString('utf8'),
    ) as JsonRecord;
    let token: string | null = Buffer.from(
      JSON.stringify({
        v: 1,
        fingerprint: unpacked.fingerprint,
        id: expected[0],
        observedAt: '2025-01-05T00:00:00.921Z',
      }),
    ).toString('base64url');
    for (const id of expected.slice(1)) {
      expect(token).not.toBeNull();
      const p = await supplierPage(path, token!);
      expect(p.data.map((r) => r.id)).toEqual([id]);
      token = p.next;
    }
    expect(token).toBeNull();
  });

  it('B04 legal supplier name counts supplementary Unicode as characters, consistently with PostgreSQL', async () => {
    const name = 'TEST-' + '🪛'.repeat(220);
    const supplier = await makeSupplier(name);
    const response = await actor.agent.request(
      'GET',
      '/v1/staff/suppliers/' + supplier.id,
    );
    expect(response.status).toBe(200);
    expect(payload(response).legalName).toBe(name);
  });

  it('B04 supplier pricing and name sort: legal multi-byte names produce bounded replayable cursors', async () => {
    // All characters fit legalName's frozen 240-character bound; normal JSON/base64
    // alone exceeds the 512-character cursor limit on these valid records.
    const supplier = await makeSupplier(
      'Поставщик разных деталей из каталога '.repeat(6) +
        randomUUID().slice(0, 8),
    );
    const { brandId } = await makeCategoryAndBrand();
    const ids = [];
    for (const part of ['ONE', 'TWO']) {
      ids.push(
        (
          await makeOffer(
            supplier.id,
            brandId,
            part,
            '1.0000000000000000001',
            'RUB',
          )
        ).id,
      );
    }
    ids.sort();
    for (const sort of ['purchaseCost', 'supplierName']) {
      const path =
        '/v1/staff/supplier-offers?supplierId=' +
        supplier.id +
        '&sortBy=' +
        sort +
        '&sortDirection=ASC';
      const first = await supplierPage(path);
      expect(first.data.map((r) => r.id)).toEqual(ids.slice(0, 1));
      const second = await supplierPage(path, first.next!);
      expect(second.data.map((r) => r.id)).toEqual(ids.slice(1));
      expect(second.next).toBeNull();
    }
  });

  it('B04 immutable long-name page boundary survives a subsequent supplier rename', async () => {
    const { brandId } = await makeCategoryAndBrand();
    const a = await makeSupplier(
      'Альфа технические компоненты '.repeat(7) + randomUUID().slice(0, 8),
    );
    const b = await makeSupplier('Бета ' + randomUUID());
    const firstOffer = await makeOffer(a.id, brandId, 'ALPHA', '3', 'BIF');
    const nextOffer = await makeOffer(b.id, brandId, 'BETA', '3', 'BIF');
    const paths = ['purchaseCost', 'supplierName'].map(
      (sort) =>
        '/v1/staff/supplier-offers?currency=BIF&sortBy=' +
        sort +
        '&sortDirection=ASC',
    );
    const pages = [];
    for (const path of paths) {
      const page = await supplierPage(path);
      expect(page.data.map((r) => r.id)).toEqual([firstOffer.id]);
      pages.push(page);
    }
    const rename = await actor.agent.write(
      'PATCH',
      '/v1/staff/suppliers/' + a.id,
      { expectedVersion: a.version, legalName: 'Январь ' + randomUUID() },
    );
    expect(rename.status, JSON.stringify(rename.body)).toBe(200);
    for (const [i, path] of paths.entries()) {
      // The untouched BETA row remains after the original ALPHA name,
      // not after its newer, later-sorting name.
      expect(
        (await supplierPage(path, pages[i]!.next!)).data.map((r) => r.id),
      ).toEqual([nextOffer.id]);
    }
  });

  it('B04 directory, supplier/offer revisions and supplier offers have independent complete pages', async () => {
    const a = await makeSupplier('Separate list ' + randomUUID());
    await makeSupplier('Another directory member ' + randomUUID());
    const updated = await actor.agent.write(
      'PATCH',
      '/v1/staff/suppliers/' + a.id,
      { expectedVersion: a.version, shortName: 'TEST separate list' },
    );
    expect(updated.status).toBe(200);
    const { brandId } = await makeCategoryAndBrand();
    const offers = [
      await makeOffer(a.id, brandId, 'PAGE-A'),
      await makeOffer(a.id, brandId, 'PAGE-B'),
    ];
    const changed = await actor.agent.write(
      'PATCH',
      '/v1/staff/supplier-offers/' + offers[0]!.id,
      {
        expectedVersion: 1,
        brandId,
        manufacturerName: 'Northwind Devices',
        originalPartNumber: 'PAGE-A',
        modification: null,
        modificationEvidence: 'CONFIRMED_NONE',
        availabilityText: 'TEST available',
      },
    );
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const dir = await supplierPage('/v1/staff/suppliers');
    const nextDir = await supplierPage('/v1/staff/suppliers', dir.next!);
    expect(String(nextDir.data[0]?.id) > String(dir.data[0]?.id)).toBe(true);
    const paths = [
      '/v1/staff/suppliers/' + a.id + '/revisions',
      '/v1/staff/supplier-offers/' + offers[0]!.id + '/revisions',
      '/v1/staff/suppliers/' + a.id + '/offers',
    ];
    const expected = [
      [payload(updated).revisionId, a.revisionId],
      [payload(changed).revisionId, offers[0]!.currentRevisionId],
      offers.map((o) => o.id).sort(),
    ];
    const tokens: string[] = [];
    for (const [i, path] of paths.entries()) {
      const first = await supplierPage(path);
      const second = await supplierPage(path, first.next!);
      expect([...first.data, ...second.data].map((r) => r.id)).toEqual(
        expected[i],
      );
      expect(second.next).toBeNull();
      tokens.push(first.next!);
    }
    // A client changing from the offers tab to the revisions tab must restart
    // pagination, not silently loop on its first page.
    const wrong = await actor.agent.request(
      'GET',
      paths[0] + '?limit=1&cursor=' + tokens[2],
    );
    expect(wrong.status).toBe(400);
  });

  it('A02/A10 supplier audit: scoped rows and self-read receipts retain native instants and UUID order', async () => {
    const supplier = await makeSupplier('Audit pages ' + randomUUID());
    const other = await makeSupplier('Other audit pages ' + randomUUID());
    const { brandId } = await makeCategoryAndBrand();
    const offer = await makeOffer(supplier.id, brandId, 'AUDIT-1');
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort().reverse();
    // Insert sanitized audit-read receipts into the disposable append-only
    // journal to place authorized events in one millisecond deterministically.
    for (const entity of [supplier.id, offer.id]) {
      const title = entity === offer.id ? 'SupplierOffer' : 'Supplier';
      const ordered =
        entity === offer.id
          ? ids
              .map(() => randomUUID())
              .sort()
              .reverse()
          : ids;
      for (const [i, id] of ordered.entries()) {
        const stamp =
          '2099-01-02T00:00:00.' + (i === 2 ? '123111' : '123900') + 'Z';
        const req = randomUUID();
        await migrationDb!.$executeRaw`
          INSERT INTO audit_event (id,occurred_at,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
          VALUES (${id}::uuid,${stamp}::timestamptz,'STAFF',${actor.id}::uuid,'supplier.audit.read',${title},${entity}::uuid,'SUCCESS',NULL,${req}::uuid,
            ${JSON.stringify({ entityId: entity, actorId: actor.id, requestId: req })}::jsonb)
        `;
      }
      const path =
        entity === offer.id
          ? '/v1/staff/supplier-offers/' + entity + '/audit'
          : '/v1/staff/suppliers/' + entity + '/audit';
      const first = await supplierPage(path);
      expect(first.data).toEqual([
        {
          id: ordered[0],
          entityId: entity,
          actorId: actor.id,
          action: 'supplier.audit.read',
          createdAt: '2099-01-02T00:00:00.123900Z',
          reasonCode: null,
          changedFieldNames: [],
        },
      ]);
      const old = await supplierPage(
        path,
        legacyInstant(first.next!, 'occurredAt', '2099-01-02T00:00:00.123900Z'),
      );
      const second = await supplierPage(path, first.next!);
      expect(old.data).toEqual(second.data);
      expect(second.data.map((r) => r.id)).toEqual([ordered[1]]);
      const third = await supplierPage(path, second.next!);
      expect(third.data.map((r) => [r.id, r.createdAt])).toEqual([
        [ordered[2], '2099-01-02T00:00:00.123111Z'],
      ]);
    }
    const otherPage = await supplierPage(
      '/v1/staff/suppliers/' + other.id + '/audit',
    );
    expect(otherPage.data.every((e) => e.entityId === other.id)).toBe(true);
  });

  it('A10: failed audit pages do not commit a successful read receipt', async () => {
    const supplier = await makeSupplier('TEST atomic audit ' + randomUUID());
    const path = '/v1/staff/suppliers/' + supplier.id + '/audit';
    const successfulReadCount = () =>
      migrationDb!.auditEvent.count({
        where: {
          entityId: supplier.id,
          action: 'supplier.audit.read',
          outcome: 'SUCCESS',
        },
      });
    const first = await supplierPage(path);
    expect(first.data[0]?.action).toBe('supplier.audit.read');
    expect(first.next).not.toBeNull();
    const before = await successfulReadCount();
    // A correctly shaped legacy token with no matching immutable timestamp.
    const unavailable = legacyInstant(
      first.next!,
      'occurredAt',
      '2000-01-01T00:00:00.000000Z',
    );
    const invalid = await actor.agent.request(
      'GET',
      path + '?limit=1&cursor=' + unavailable,
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');
    expect(await successfulReadCount()).toBe(before);
    const valid = await supplierPage(path, first.next!);
    expect(valid.data[0]?.action).toBe('supplier.created');
    expect(await successfulReadCount()).toBe(before + 1);

    // PostgreSQL admits a historical instant that has no four-digit UTC
    // wire representation. A projection failure must roll back, too.
    const req = randomUUID();
    await migrationDb!.$executeRaw`
      INSERT INTO audit_event (id,occurred_at,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
      VALUES (${randomUUID()}::uuid,'10000-01-01 00:00:00+00'::timestamptz,'STAFF',${actor.id}::uuid,
        'supplier.audit.read','Supplier',${supplier.id}::uuid,'SUCCESS',NULL,${req}::uuid,
        ${JSON.stringify({ entityId: supplier.id, actorId: actor.id, requestId: req })}::jsonb)
    `;
    const seeded = await successfulReadCount();
    const unrepresentable = await actor.agent.request('GET', path + '?limit=1');
    expect(unrepresentable.status).toBe(503);
    expect(unrepresentable.body.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(await successfulReadCount()).toBe(seeded);
  });

  it('B04 match proposal queue: one native millisecond can contain multiple proposals including an exact tie', async () => {
    const { categoryId, brandId } = await makeCategoryAndBrand();
    const tag = randomUUID().slice(0, 8);
    const supplier = await makeSupplier('Queue pages ' + tag);
    const product = await makeProduct(categoryId, brandId, tag);
    const source = await makeOffer(supplier.id, brandId, 'NW-' + tag);
    const created = await propose(source, product);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const sourceId = String(payload(created).id);
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort().reverse();
    for (const [i, id] of ids.entries()) {
      const offer = await makeOffer(supplier.id, brandId, 'NW-' + tag);
      const stamp =
        '2099-01-02T00:00:00.' + (i === 2 ? '888111' : '888901') + 'Z';
      // Each pending proposal has its own real offer/revision and the exact
      // snapshots returned by a successful strict-identity command.
      await migrationDb!.$executeRaw`
        INSERT INTO product_match_proposal (id,offer_id,offer_revision_id,proposed_product_id,offer_identity_snapshot,product_identity_snapshot,evidence_kind,state,created_by_staff_user_id,created_at)
        SELECT ${id}::uuid,${offer.id}::uuid,${offer.currentRevisionId}::uuid,proposed_product_id,offer_identity_snapshot,product_identity_snapshot,evidence_kind,'PENDING',created_by_staff_user_id,${stamp}::timestamptz
        FROM product_match_proposal WHERE id=${sourceId}::uuid
      `;
    }
    const path = '/v1/staff/supplier-match-proposals?state=PENDING';
    const first = await supplierPage(path);
    expect(first.data.map((r) => [r.id, r.createdAt])).toEqual([
      [ids[0], '2099-01-02T00:00:00.888901Z'],
    ]);
    const old = await supplierPage(
      path,
      legacyInstant(first.next!, 'createdAt', '2099-01-02T00:00:00.888901Z'),
    );
    const second = await supplierPage(path, first.next!);
    expect(old.data).toEqual(second.data);
    expect(second.data.map((r) => r.id)).toEqual([ids[1]]);
    const third = await supplierPage(path, second.next!);
    expect(third.data.map((r) => [r.id, r.createdAt])).toEqual([
      [ids[2], '2099-01-02T00:00:00.888111Z'],
    ]);
  });

  it('SUP-13/14: purchase-cost keyset pagination keeps currency groups separate and ordered', async () => {
    const supplier = await makeSupplier(
      `Currency Sort ${randomUUID().slice(0, 6)}`,
    );
    const { brandId } = await makeCategoryAndBrand();
    const rub = await makeOffer(
      supplier.id,
      brandId,
      `RUB-${randomUUID().slice(0, 6)}`,
      '2',
      'RUB',
    );
    const cny = await makeOffer(
      supplier.id,
      brandId,
      `CNY-${randomUUID().slice(0, 6)}`,
      '1',
      'CNY',
    );
    const usd = await makeOffer(
      supplier.id,
      brandId,
      `USD-${randomUUID().slice(0, 6)}`,
      '3',
      'USD',
    );
    const response = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers?supplierId=${supplier.id}&sortBy=purchaseCost&sortDirection=ASC&limit=2`,
    );
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const firstPage = response.body.data as JsonRecord[];
    const cursor = (response.body.meta as JsonRecord).nextCursor;
    expect(firstPage).toHaveLength(2);
    expect(typeof cursor).toBe('string');
    const next = await actor.agent.request(
      'GET',
      `/v1/staff/supplier-offers?supplierId=${supplier.id}&sortBy=purchaseCost&sortDirection=ASC&limit=2&cursor=${encodeURIComponent(String(cursor))}`,
    );
    expect(next.status).toBe(200);
    const all = [...firstPage, ...(next.body.data as JsonRecord[])];
    const groupCurrencies = all.map((item) => {
      const revision = record(item.currentRevision);
      return revision.currency;
    });
    expect(groupCurrencies.indexOf('CNY')).toBeLessThan(
      groupCurrencies.indexOf('RUB'),
    );
    expect(groupCurrencies.indexOf('RUB')).toBeLessThan(
      groupCurrencies.indexOf('USD'),
    );
    expect(all.map((item) => item.id)).toContain(rub.id);
    expect(all.map((item) => item.id)).toContain(cny.id);
    expect(all.map((item) => item.id)).toContain(usd.id);
  });

  it('M3 comparison browser: exact product filter and currency ordering use the real supplier offer list', async () => {
    const { categoryId, brandId } = await makeCategoryAndBrand();
    const tag = randomUUID().slice(0, 8);
    const suffix = `CMP-${tag}`;
    const product = await makeProduct(categoryId, brandId, suffix);
    const other = await makeProduct(categoryId, brandId, `${suffix}-OTHER`);

    // Each synthetic offer belongs to a distinct supplier and a manually
    // confirmed product. The exact product filter isolates this fixture from
    // the offers created by the other tests in this disposable database.
    async function linkedOffer(
      target: Product,
      partNumber: string,
      label: string,
      currency: string,
      price: string,
    ) {
      const name = `M3 Comparison TEST ${tag} ${label}`;
      const supplier = await makeSupplier(name);
      const offer = await makeOffer(
        supplier.id,
        brandId,
        partNumber,
        price,
        currency,
      );
      const proposed = await propose(offer, target);
      expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
      const proposal = payload(proposed);
      expect(proposal.state).toBe('PENDING');
      const approved = await actor.agent.write(
        'POST',
        `/v1/staff/supplier-match-proposals/${String(proposal.id)}/decision`,
        {
          decision: 'APPROVE',
          expectedVersion: 1,
          expectedOfferVersion: offer.version,
          expectedProductVersion: target.version,
          expectedCurrentMatchProposalId: null,
          reasonCode: 'IDENTITY_CONFIRMED',
        },
      );
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      return { id: offer.id, name, currency, price, productId: target.id };
    }

    const cny = await linkedOffer(product, `NW-${suffix}`, 'CNY', 'CNY', '100');
    const rubBig = await linkedOffer(
      product,
      `NW-${suffix}`,
      'RUB BIG',
      'RUB',
      '10.25',
    );
    const rubSmall = await linkedOffer(
      product,
      `NW-${suffix}`,
      'RUB SMALL',
      'RUB',
      '2',
    );
    const usd = await linkedOffer(product, `NW-${suffix}`, 'USD', 'USD', '1');
    const control = await linkedOffer(
      other,
      `NW-${suffix}-OTHER`,
      'OTHER',
      'CNY',
      '0.5',
    );
    const asc = [cny, rubSmall, rubBig, usd];
    const desc = [cny, rubBig, rubSmall, usd];
    const { context, page } = await openStaffBrowserPage();

    try {
      await page.setViewportSize({ width: 1280, height: 850 });
      await browserLogin(page, actor.email, actor.password);
      await page.goto(`${origin}/staff/suppliers/offers`);
      const comparison = page.getByRole('region', {
        name: 'Сравнение предложений',
        exact: true,
      });
      const open = page.getByRole('button', {
        name: 'Сравнение предложений',
        exact: true,
      });
      const productInput = comparison.getByLabel(
        'Точный ID товара (необязательно)',
        { exact: true },
      );
      const applyFilter = comparison.getByRole('button', {
        name: 'Применить',
        exact: true,
      });
      const sort = comparison.getByRole('combobox', {
        name: 'Цены в группе',
        exact: true,
      });

      async function readComparison(
        action: () => Promise<unknown>,
        direction: 'ASC' | 'DESC',
        catalogProductId: string | null,
      ) {
        const [response] = await Promise.all([
          page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              response.request().method() === 'GET' &&
              url.pathname === '/staff-api/v1/staff/supplier-offers' &&
              url.searchParams.get('sortBy') === 'purchaseCost' &&
              url.searchParams.get('sortDirection') === direction &&
              url.searchParams.get('catalogProductId') === catalogProductId &&
              !url.searchParams.has('cursor')
            );
          }),
          action(),
        ]);
        expect(response.status()).toBe(200);
        const body = record(await response.json());
        expect(Array.isArray(body.data)).toBe(true);
        return body.data as JsonRecord[];
      }

      async function checkExact(
        rows: JsonRecord[],
        expected: typeof asc,
        currencies: string[],
      ) {
        expect(
          rows.map((row) => [
            row.id,
            row.catalogProductId,
            record(row.currentRevision).currency,
            record(row.currentRevision).purchaseCost,
          ]),
        ).toEqual(
          expected.map((offer) => [
            offer.id,
            offer.productId,
            offer.currency,
            offer.price,
          ]),
        );
        await expect
          .poll(
            () =>
              comparison
                .getByRole('rowheader')
                .locator('strong')
                .allTextContents(),
            { timeout: 20_000 },
          )
          .toEqual(expected.map((offer) => offer.name));
        expect(
          await comparison.getByRole('heading', { level: 3 }).allTextContents(),
        ).toEqual(currencies);
        for (const offer of expected) {
          const row = comparison
            .getByRole('row')
            .filter({ hasText: offer.name });
          await row
            .getByText(`${offer.price} ${offer.currency}`, { exact: true })
            .waitFor();
          expect(await row.innerText()).toContain(offer.productId);
        }
      }

      const mutations: string[] = [];
      page.on('request', (request) => {
        if (
          new URL(request.url()).pathname.startsWith(
            '/staff-api/v1/staff/supplier',
          ) &&
          !['GET', 'HEAD'].includes(request.method())
        ) {
          mutations.push(request.method());
        }
      });
      await readComparison(() => open.click(), 'ASC', null);
      await productInput.fill(product.id);
      await checkExact(
        await readComparison(() => applyFilter.click(), 'ASC', product.id),
        asc,
        ['CNY', 'RUB', 'USD'],
      );
      await checkExact(
        await readComparison(
          () => sort.selectOption('DESC'),
          'DESC',
          product.id,
        ),
        desc,
        ['CNY', 'RUB', 'USD'],
      );
      await productInput.fill(other.id);
      await checkExact(
        await readComparison(() => applyFilter.click(), 'DESC', other.id),
        [control],
        ['CNY'],
      );

      await productInput.fill('');
      const reset = await readComparison(
        () => applyFilter.click(),
        'DESC',
        null,
      );
      // The unfiltered first page includes data from earlier tests. The
      // observed server rows, not their assumed global count, are our oracle.
      expect(reset.length).toBeGreaterThan(1);
      expect(reset.some((row) => row.catalogProductId !== other.id)).toBe(true);
      await expect
        .poll(
          () =>
            comparison
              .getByRole('rowheader')
              .locator('strong')
              .allTextContents(),
          { timeout: 20_000 },
        )
        .toEqual(reset.map((row) => String(row.supplierName)));
      expect(mutations).toEqual([]);
    } finally {
      await context.close();
    }

    console.log(
      'PASS M3-COMPARE real HTTPS staff browser → Nest → PostgreSQL: exact product filter/reset and independent currency group ASC/DESC order verified.',
    );
  }, 120_000);

  it('M3-SRC07 direct EQUIPMENT: read one real submitted line, compare offers, then explicitly link one to a separate draft', async () => {
    const tag = randomUUID().slice(0, 8);
    const sku = (suffix: 'A' | 'B') => `NW-SRC07-${tag}-${suffix}`;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', 'test/fixtures/m3-direct-equipment-intake.ts', tag],
      {
        cwd: resolve(repoRoot, 'apps/api'),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          SystemRoot: process.env.SystemRoot,
          LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
          STAFF_DATABASE_URL: requiredUrl('STAFF_DATABASE_URL'),
          REDIS_URL: requiredUrl('REDIS_URL'),
          APP_ENV: 'development',
          HOST: '127.0.0.1',
          PORT: '3001',
          STAFF_ORIGINS: 'http://127.0.0.1:3000',
          COOKIE_PROFILE: 'loopback',
          TRUSTED_PROXY_ADDRESS: '',
          PUBLIC_WEB_ORIGIN: 'http://127.0.0.1:3000',
          INQUIRY_PUBLIC_ENABLED: 'true',
          SESSION_HMAC_KEY: randomBytes(32).toString('hex'),
          RATE_LIMIT_KEY: randomBytes(32).toString('hex'),
        },
        timeout: 45_000,
        killSignal: 'SIGKILL',
      },
    );
    const pubRef = /^SRC07_INTAKE (inq-[a-f0-9]{24})$/m.exec(stdout)?.[1];
    if (!pubRef)
      throw new Error('Missing receipt from the isolated public intake');

    const reader = await makeActor(
      ['inquiries.read_all', 'suppliers.read', 'suppliers.offers.read'],
      'direct-read',
    );
    const { categoryId, brandId } = await makeCategoryAndBrand();
    const prefix = 'SRC-07 TEST ' + tag;
    async function offer(
      label: string,
      part: string,
      price: string,
      currency: string,
      expiry: string,
      leadTimeText?: string,
    ) {
      const name = prefix + ' ' + label;
      const supplier = await makeSupplier(name);
      const res = await actor.agent.write('POST', '/v1/staff/supplier-offers', {
        supplierId: supplier.id,
        brandId,
        manufacturerName: 'Northwind Devices',
        originalPartNumber: part,
        modification: null,
        modificationEvidence: 'CONFIRMED_NONE',
        purchaseCost: price,
        currency,
        expiresAt: expiry,
        sourceObservedAt: '2021-01-02T03:04:05.123456Z',
        ...(leadTimeText ? { leadTimeText } : {}),
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const row = payload(res);
      return {
        id: String(row.id),
        version: Number(row.version),
        currentRevisionId: String(row.revisionId),
        currentMatchProposalId: null,
        name,
        part,
        price,
        currency,
      };
    }
    const a = await offer(
      'Первая',
      sku('B'),
      '14.25',
      'CNY',
      '2099-12-01T00:00:00Z',
      '5 дней',
    );
    const b = await offer(
      'Вторая',
      sku('B'),
      '980',
      'RUB',
      '2022-01-02T00:00:00Z',
    );
    const lookalike = await offer(
      'Контроль',
      sku('A'),
      '9',
      'CNY',
      '2099-12-01T00:00:00Z',
    );
    for (const o of [a, b]) {
      const c = await actor.agent.request(
        'GET',
        `/v1/staff/supplier-offers/${o.id}/match-candidates`,
      );
      expect(c.status).toBe(200);
      expect(c.body.data).toEqual({
        identityComplete: true,
        reasonCode: null,
        candidates: [],
      });
    }
    const snapshotInquiry = () =>
      migrationDb!.inquiry.findUniqueOrThrow({
        where: { publicReference: pubRef },
        select: {
          id: true,
          version: true,
          status: true,
          lines: { orderBy: { sequence: 'asc' } },
        },
      });
    const offerHeads = () =>
      db!.supplierOffer.findMany({
        where: { id: { in: [a.id, b.id, lookalike.id] } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          version: true,
          currentRevisionId: true,
          currentMatchProposalId: true,
          _count: { select: { revisions: true, proposals: true } },
        },
      });
    const original = await snapshotInquiry();
    const heads = await offerHeads();
    expect(heads).toHaveLength(3);
    expect(
      original.lines.map((l) => [
        l.sequence,
        l.originalSku,
        l.quantityText,
        l.catalogProductSlugContext,
      ]),
    ).toEqual([
      [1, sku('A'), '8', null],
      [2, sku('B'), '2,50', null],
    ]);
    const { context, page } = await openStaffBrowserPage();
    try {
      await page.setViewportSize({ width: 1280, height: 850 });
      await browserLogin(page, reader.email, reader.password);
      await page.goto(`${origin}/staff/suppliers/offers`);
      const mutations: string[] = [];
      page.on('request', (req) => {
        if (
          new URL(req.url()).pathname.startsWith('/staff-api/v1/') &&
          !['GET', 'HEAD'].includes(req.method())
        )
          mutations.push(req.method() + ' ' + new URL(req.url()).pathname);
      });
      const base = '/staff-api/v1/staff/';
      const [queue] = await Promise.all([
        page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === base + 'inquiries' &&
            new URL(r.url()).searchParams.get('kind') === 'EQUIPMENT',
        ),
        page
          .getByRole('button', { name: 'По строке заявки', exact: true })
          .click(),
      ]);
      expect(queue.status()).toBe(200);
      const region = page.getByRole('region', {
        name: 'Предложения для строки заявки',
        exact: true,
      });
      const [detail] = await Promise.all([
        page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === base + 'inquiries/' + original.id,
        ),
        region
          .getByLabel('Номер доступной заявки', { exact: true })
          .selectOption({ label: pubRef }),
      ]);
      expect(detail.status()).toBe(200);
      const wire = record(record(await detail.json()).data);
      expect(wire).toMatchObject({
        id: original.id,
        publicReference: pubRef,
        kind: 'EQUIPMENT',
        equipmentLines: [
          { originalSku: sku('A'), quantity: '8' },
          { originalSku: sku('B'), quantity: '2,50' },
        ],
      });
      expect(wire).not.toHaveProperty('contact');
      const select = region.getByLabel('Позиция в заявке', { exact: true });
      await select.selectOption('1');
      await region.getByText(sku('A'), { exact: true }).waitFor();
      await select.selectOption('2');
      await region
        .getByText(pubRef + ' · строка 2 из 2', { exact: true })
        .waitFor();
      await region.getByText(sku('B'), { exact: true }).waitFor();
      await region.getByText('2,50 шт', { exact: true }).waitFor();
      const offers = region.getByRole('region', {
        name: 'Предложения без связи с каталогом',
      });
      const observed = new Map<string, JsonRecord>();
      async function loadOffers(action: () => Promise<unknown>, more: boolean) {
        const [response] = await Promise.all([
          page.waitForResponse((r) => {
            const url = new URL(r.url());
            return (
              r.request().method() === 'GET' &&
              url.pathname === base + 'supplier-offers' &&
              url.searchParams.get('matchStatus') === 'UNMATCHED' &&
              url.searchParams.get('sortBy') === 'purchaseCost' &&
              url.searchParams.get('sortDirection') === 'ASC' &&
              url.searchParams.has('cursor') === more
            );
          }),
          action(),
        ]);
        expect(response.status()).toBe(200);
        const q = new URL(response.url()).searchParams;
        expect([...q.keys()].sort()).toEqual(
          [
            ...(more ? ['cursor'] : []),
            'limit',
            'matchStatus',
            'sortBy',
            'sortDirection',
          ].sort(),
        );
        const body = record(await response.json());
        const rows = body.data as JsonRecord[];
        for (const row of rows) {
          expect(row).toMatchObject({
            matchStatus: 'UNMATCHED',
            catalogProductId: null,
          });
          observed.set(String(row.id), row);
        }
        // The API read is followed by a fresh row read before painting.
        await offers
          .getByText(
            new RegExp(
              '^Загружено предложений: ' + observed.size + '(?:\\s|$)',
            ),
          )
          .waitFor();
        return record(body.meta).nextCursor;
      }
      let next = await loadOffers(
        () =>
          region
            .getByRole('button', {
              name: 'Сравнить предложения без связи',
              exact: true,
            })
            .click(),
        false,
      );
      const seenCursors = new Set<string>();
      while (![a, b, lookalike].every((o) => observed.has(o.id))) {
        if (
          typeof next !== 'string' ||
          seenCursors.has(next) ||
          seenCursors.size >= 20
        )
          throw new Error(
            'Synthetic offer absent from bounded disposable lists',
          );
        seenCursors.add(next);
        next = await loadOffers(
          () =>
            offers
              .getByRole('button', {
                name: 'Загрузить ещё предложения',
                exact: true,
              })
              .click(),
          true,
        );
      }
      for (const o of [a, b, lookalike]) {
        expect(observed.get(o.id)).toMatchObject({
          supplierName: o.name,
          currentRevision: {
            id: o.currentRevisionId,
            originalPartNumber: o.part,
            purchaseCost: o.price,
            currency: o.currency,
            leadTimeText: o.id === a.id ? '5 дней' : null,
            origin: 'MANUAL',
          },
        });
      }
      await offers
        .getByRole('searchbox', { name: 'Поиск среди загруженных предложений' })
        .fill(sku('B'));
      await expect
        .poll(() =>
          offers.getByRole('rowheader').locator('strong').allTextContents(),
        )
        .toEqual([a.name, b.name]);
      for (const [o, freshness] of [
        [a, 'Цена актуальна'],
        [b, 'Цена устарела'],
      ] as const) {
        const row = offers
          .getByRole('table', { name: 'Предложения: ' + o.currency })
          .getByRole('row')
          .filter({ hasText: o.name });
        await row
          .getByText(o.price + ' ' + o.currency, { exact: true })
          .waitFor();
        await row.getByText(freshness, { exact: true }).waitFor();
        await row
          .getByText('2021-01-02 03:04:05.123456 UTC', { exact: true })
          .waitFor();
        expect(await row.innerText()).toContain(o.part);
        const leadTime = row
          .getByText('Срок поставки', { exact: true })
          .locator('..');
        expect((await leadTime.innerText()).replace(/\s+/g, ' ').trim()).toBe(
          o.id === a.id ? 'Срок поставки 5 дней' : 'Срок поставки Не указан',
        );
      }
      expect(await region.innerText()).not.toContain('SRC07 fixture note');
      expect(new URL(page.url()).search).toBe('');
      expect(mutations).toEqual([]);
    } finally {
      await context.close();
    }
    expect(await offerHeads()).toEqual(heads);
    expect(await snapshotInquiry()).toEqual(original);

    // Independent deliberate catalog action on the same product identity, not
    // a sourcing decision or a write back to the inquiry. Do not publish.
    const draft = await makeProduct(categoryId, brandId, `SRC07-${tag}-B`);
    const productPath = '/v1/staff/catalog/products/' + draft.id;
    const before = await actor.agent.request('GET', productPath);
    expect(before.status).toBe(200);
    const draftRevision = payload(before).currentDraftRevisionId;
    expect(draftRevision).toEqual(expect.any(String));
    const proposal = await propose(a, draft);
    expect(proposal.status).toBe(201);
    const approved = await actor.agent.write(
      'POST',
      `/v1/staff/supplier-match-proposals/${payload(proposal).id}/decision`,
      {
        decision: 'APPROVE',
        expectedVersion: 1,
        expectedOfferVersion: a.version,
        expectedProductVersion: draft.version,
        expectedCurrentMatchProposalId: null,
        reasonCode: 'IDENTITY_CONFIRMED',
      },
    );
    expect(approved.status).toBe(200);
    const after = await actor.agent.request('GET', productPath);
    expect(after.status).toBe(200);
    expect(payload(after)).toMatchObject({
      id: draft.id,
      currentDraftRevisionId: draftRevision,
      publicationState: 'DRAFT',
      pendingRevisionId: null,
      publishedRevisionId: null,
    });
    const selected = await reader.agent.request(
      'GET',
      '/v1/staff/supplier-offers/' + a.id,
    );
    expect(selected.status).toBe(200);
    expect(payload(selected)).toMatchObject({
      catalogProductId: draft.id,
      matchStatus: 'CURRENT',
      currentRevision: { id: a.currentRevisionId },
    });
    expect((await offerHeads()).filter((x) => x.id !== a.id)).toEqual(
      heads.filter((x) => x.id !== a.id),
    );
    expect(await snapshotInquiry()).toEqual(original);
    console.log(
      'PASS M3-SRC07-DIRECT-READ: public loopback 201 → real HTTPS staff browser → Nest → PostgreSQL; exact second EQUIPMENT line, two unlinked offers in original currencies; comparison left inquiry and offer revisions unchanged. Separate individual link preserved the same unpublished DRAFT.',
    );
  }, 180_000);
});
