import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  createHash,
  randomBytes,
  randomUUID,
  X509Certificate,
} from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import {
  createServer as httpsServer,
  request as httpsRequest,
} from 'node:https';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { createApiApp } from '../dist/app.factory.js';
import { bootstrapStaff } from '../dist/cli/staff-access.js';
import {
  IdentityCrypto,
  decodeSessionToken,
  sha256,
} from '../dist/identity/crypto.js';
import { REDIS } from '../dist/database/database.module.js';
import { realCases } from '../../../scripts/m1-web-real-receipt.mjs';

const auth = '/v1/staff/auth';
const products = '/v1/staff/catalog/products';
const users = '/v1/staff/users';
const staffCookie = '__Host-stdu_staff';
const loginCookie = '__Host-stdu_login';
const nav = (page) =>
  page.getByRole('navigation', { name: 'Разделы рабочего места' });
const loginHeading = (page) =>
  page.getByRole('heading', { name: 'Вход сотрудника' });
const temporaryHeading = (page) =>
  page.getByRole('heading', { name: 'Смените временный пароль' });
const randomPassword = () =>
  `M1 isolated synthetic ${randomBytes(18).toString('base64url')}!`;
const osEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([k, v]) =>
        v !== undefined &&
        /^(PATH|HOME|USER|LOGNAME|LANG|LC_ALL|LC_CTYPE|TZ|TMPDIR|TEMP|TMP|XDG_CACHE_HOME|PLAYWRIGHT_BROWSERS_PATH)$/i.test(
          k,
        ),
    ),
  );
async function bounded(run, label, ms = 15000) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise((_, no) => {
        timer = setTimeout(
          () => no(Error(label + ' did not close within deadline')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function cookieValue(header, name) {
  return (header ?? '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1);
}
function validCookieHeader(value, name) {
  return (
    value.startsWith(name + '=') &&
    /;\s*Path=\/(?:;|$)/i.test(value) &&
    /;\s*HttpOnly(?:;|$)/i.test(value) &&
    /;\s*Secure(?:;|$)/i.test(value) &&
    /;\s*SameSite=Lax(?:;|$)/i.test(value) &&
    !/;\s*Domain=/i.test(value)
  );
}
async function actualCookieHeader(response, name) {
  const values = (await response.headersArray())
    .filter(
      (x) =>
        x.name.toLowerCase() === 'set-cookie' && x.value.startsWith(name + '='),
    )
    .map((x) => x.value);
  assert.equal(values.length, 1, 'Expected one actual Set-Cookie');
  assert.ok(
    validCookieHeader(values[0], name),
    'Invalid host-only HTTPS cookie attributes',
  );
  return values[0];
}
async function staffSession(context, origin) {
  const cookies = await context.cookies(origin);
  const c = cookies.find((x) => x.name === staffCookie);
  assert.ok(
    c && decodeSessionToken(c.value),
    'Missing actual staff session cookie',
  );
  assert.equal(c.domain, '127.0.0.1');
  assert.equal(c.path, '/');
  assert.equal(c.httpOnly, true);
  assert.equal(c.secure, true);
  assert.equal(c.sameSite, 'Lax');
  assert.ok(
    !cookies.some((x) => x.name === loginCookie),
    'Login challenge cookie was not cleared',
  );
  return c;
}
const sessionHash = (cookie) =>
  new Uint8Array(sha256(decodeSessionToken(cookie.value)));
async function actualFetch(page, path, method = 'GET', body, csrf) {
  assert.ok(path.startsWith('/v1/staff/') && !path.startsWith('//'));
  return page.evaluate(
    async ({ path, method, body, csrf }) => {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (csrf) headers['X-CSRF-Token'] = csrf;
      const response = await fetch(path, {
        method,
        headers,
        credentials: 'include',
        redirect: 'error',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    },
    { path, method, body, csrf },
  );
}
function status(result, expected, code) {
  assert.equal(result.status, expected, 'Unexpected actual HTTP status');
  if (code)
    assert.equal(result.body.code, code, 'Unexpected actual error code');
  return result.status;
}
async function csrf(page, context = 'STAFF') {
  const result = await actualFetch(page, auth + '/csrf');
  status(result, 200);
  assert.equal(result.body.data.context, context);
  assert.ok(
    typeof result.body.data.token === 'string' &&
      result.body.data.token.length === 43,
    'Invalid actual CSRF token shape',
  );
  return result.body.data.token;
}
async function fillPassword(page, current, next) {
  await page.getByLabel('Текущий пароль').fill(current);
  await page.getByLabel('Новый пароль', { exact: true }).fill(next);
  await page.getByLabel('Повторите новый пароль').fill(next);
}
async function clickPassword(page, current, next, origin) {
  await fillPassword(page, current, next);
  const changed = page.waitForResponse(
    (r) =>
      r.url() === origin + auth + '/me/password' &&
      r.request().method() === 'PUT',
  );
  await page
    .getByRole('button', { name: 'Изменить пароль', exact: true })
    .click();
  const response = await changed;
  assert.equal(response.status(), 200);
  await actualCookieHeader(response, staffCookie);
  await nav(page).waitFor();
  return response.status();
}
async function seedEmployee(owner, run, label, permission) {
  const email = `m1-${label}-${run}@example.invalid`,
    password = randomPassword(),
    next = randomPassword(),
    id = randomUUID(),
    roleId = randomUUID();
  const hash = await new IdentityCrypto().hashPassword(password, email);
  await owner.$transaction(async (tx) => {
    const grant = await tx.permission.findUniqueOrThrow({
      where: { code: permission },
    });
    await tx.staffUser.create({
      data: {
        id,
        email,
        emailNormalized: email,
        displayName: 'M1 synthetic employee',
        passwordHash: hash,
        passwordChangeRequired: true,
        state: 'ACTIVE',
      },
    });
    await tx.role.create({
      data: {
        id: roleId,
        code: 'm1-' + label + '-' + run,
        name: 'M1 synthetic narrow role',
        state: 'ACTIVE',
      },
    });
    await tx.rolePermission.create({
      data: { roleId, permissionId: grant.id },
    });
    await tx.userRole.create({ data: { staffUserId: id, roleId } });
  });
  return { id, email, password, next };
}
async function userState(owner, id) {
  return owner.staffUser.findUniqueOrThrow({
    where: { id },
    select: {
      passwordHash: true,
      passwordChangeRequired: true,
      authVersion: true,
      version: true,
    },
  });
}
const sameUser = (a, b) =>
  a.passwordHash === b.passwordHash &&
  a.passwordChangeRequired === b.passwordChangeRequired &&
  a.authVersion === b.authVersion &&
  a.version === b.version;
async function sessionState(owner, cookie) {
  return owner.staffSession.findUniqueOrThrow({
    where: { tokenHash: sessionHash(cookie) },
    select: {
      id: true,
      staffUserId: true,
      authVersion: true,
      revokedAt: true,
      revocationReason: true,
    },
  });
}
async function successCount(owner, action, actorUserId, entityId, reasonCode) {
  return owner.auditEvent.count({
    where: {
      outcome: 'SUCCESS',
      action,
      ...(actorUserId ? { actorUserId } : {}),
      ...(entityId ? { entityId } : {}),
      ...(reasonCode ? { reasonCode } : {}),
    },
  });
}

// Fixed loopback upstreams only. No user-supplied host, URL, proxy headers,
// fixtures or response replacement. TLS terminates at the synthetic gateway;
// the genuine Nest HTTPS profile trusts exactly this local proxy address.
function gateway({ key, cert, webPort, calls, apiPort, origin }) {
  return httpsServer({ key, cert }, (req, res) => {
    let target;
    try {
      assert.ok(req.url?.startsWith('/') && !req.url.startsWith('//'));
      target = new URL(req.url, origin());
      assert.equal(target.origin, origin());
      assert.equal(req.headers.host, new URL(origin()).host);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    const isApi = /^\/v[12](?:\/|$)/.test(target.pathname);
    const upstreamPort = isApi ? apiPort() : webPort;
    if (!upstreamPort) {
      res.writeHead(503);
      res.end();
      return;
    }
    if (isApi) calls.push({ method: req.method, path: target.pathname });
    const headers = { ...req.headers };
    for (const name of Object.keys(headers))
      if (name === 'forwarded' || name.startsWith('x-forwarded-'))
        delete headers[name];
    headers.host = new URL(origin()).host;
    headers['x-forwarded-for'] = '127.0.0.1';
    headers['x-forwarded-proto'] = 'https';
    const transfer = httpRequest(
      {
        host: '127.0.0.1',
        port: upstreamPort,
        method: req.method,
        path: target.pathname + target.search,
        headers,
        agent: false,
        timeout: 12000,
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    transfer.on('timeout', () => transfer.destroy());
    transfer.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(transfer);
  });
}
async function listen(server) {
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  return server.address().port;
}
// Deliberate negative requests use the same verified TLS endpoint and real
// issued cookie/token values in memory. Never print them or call an external origin.
function negativeRequest(
  origin,
  cert,
  path,
  { method = 'GET', cookie, csrf: token, originHeader, body } = {},
) {
  assert.ok(path.startsWith('/v1/staff/') && !path.startsWith('//'));
  return new Promise((ok, no) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (token) headers['X-CSRF-Token'] = token;
    if (originHeader !== undefined) headers.Origin = originHeader;
    const encoded = body === undefined ? undefined : JSON.stringify(body);
    if (encoded !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(encoded);
    }
    const req = httpsRequest(
      new URL(path, origin),
      {
        method,
        headers,
        ca: cert,
        rejectUnauthorized: true,
        agent: false,
        timeout: 10000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 1024 * 1024)
            req.destroy(Error('Excessive synthetic response'));
        });
        res.on('end', () => {
          try {
            ok({ status: res.statusCode, body: JSON.parse(text) });
          } catch {
            no(Error('Actual API did not return JSON'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(Error('Actual API request timeout')));
    req.on('error', () => no(Error('Verified HTTPS request failed')));
    req.end(encoded);
  });
}

export async function runRealStaffBrowser({
  migrationUrl,
  runtimeUrl,
  redisUrl,
  redis,
  storage,
  dir,
  run,
  webPort,
  browserExecutable,
}) {
  const cases = {};
  const record = (name, value) => {
    assert.deepEqual(value, realCases[name], 'Unexpected real witness ' + name);
    assert.ok(!Object.hasOwn(cases, name));
    cases[name] = value;
    console.log('M1_WEB_REAL_CASE ' + name + ' PASS');
  };
  const keyPath = join(dir, 'm1-real-tls.key'),
    certPath = join(dir, 'm1-real-tls.crt');
  const owner = new PrismaClient({
    adapter: new PrismaPg({ connectionString: migrationUrl }),
  });
  let app,
    server,
    browser,
    apiPort,
    origin,
    cert,
    createdTls = false;
  const calls = [],
    contexts = [],
    errors = [];
  let crossOriginRequests = 0,
    corsHeaders = 0,
    tls = false,
    secureContext = false;
  try {
    await owner.$connect();
    const operator = {
      email: `m1-bootstrap-${run}@example.invalid`,
      password: randomPassword(),
    };
    const bootstrap = await bootstrapStaff(owner, {
      ...operator,
      displayName: 'M1 synthetic bootstrap',
      operatorLabel: 'm1-real-https-lab',
    });
    operator.id = bootstrap.id;
    const a = await seedEmployee(
      owner,
      run,
      'catalog',
      'catalog.products.read',
    );
    const b = await seedEmployee(
      owner,
      run,
      'references',
      'catalog.references.read',
    );
    assert.ok(
      !existsSync(keyPath) && !existsSync(certPath),
      'Synthetic TLS paths already exist',
    );
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        keyPath,
        '-out',
        certPath,
      ],
      { env: osEnv(), stdio: 'ignore', timeout: 10000 },
    );
    createdTls = true;
    cert = readFileSync(certPath);
    const certificate = new X509Certificate(cert);
    assert.equal(certificate.checkIP('127.0.0.1'), '127.0.0.1');
    const pin = createHash('sha256')
      .update(certificate.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64');
    server = gateway({
      key: readFileSync(keyPath),
      cert,
      webPort,
      calls,
      apiPort: () => apiPort,
      origin: () => origin,
    });
    origin = 'https://127.0.0.1:' + (await listen(server));
    // Closed genuine production *cookie profile*, in a disposable synthetic lab.
    // No production endpoint, external provider, or admission flag is enabled.
    const allowed = osEnv();
    for (const k of Object.keys(process.env))
      if (!Object.hasOwn(allowed, k)) delete process.env[k];
    Object.assign(process.env, {
      APP_ENV: 'production',
      COOKIE_PROFILE: 'https',
      HOST: '127.0.0.1',
      PORT: '3001',
      STAFF_ORIGINS: origin,
      PUBLIC_WEB_ORIGIN: origin,
      TRUSTED_PROXY_ADDRESS: '127.0.0.1',
      DATABASE_URL: runtimeUrl,
      STAFF_DATABASE_URL: runtimeUrl,
      REDIS_URL: redisUrl,
      SESSION_HMAC_KEY: randomBytes(32).toString('hex'),
      RATE_LIMIT_KEY: randomBytes(32).toString('hex'),
      FILE_STORAGE_ROOT: storage,
      INQUIRY_PUBLIC_ENABLED: 'false',
      INQUIRY_UPLOAD_PROFILE: 'MVP_SAFE',
      SUPPLIER_INGESTION_WORKER_ENABLED: 'false',
      SUPPLIER_INGESTION_CLEAR_ENABLED: 'false',
      SUPPLIER_INGESTION_CREATE_ENABLED: 'false',
      SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED: 'false',
      SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED: 'false',
    });
    app = await createApiApp({
      abortOnError: false,
      bufferLogs: true,
      autoFlushLogs: false,
    });
    await app.listen(0, '127.0.0.1');
    apiPort = app.getHttpServer().address().port;
    const sharedRedis = app.get(REDIS);
    const readyDeadline = Date.now() + 15000;
    while (sharedRedis.status !== 'ready' && Date.now() < readyDeadline)
      await delay(100);
    assert.equal(sharedRedis.status, 'ready');
    browser = await chromium.launch({
      headless: true,
      env: osEnv(),
      args: ['--ignore-certificate-errors-spki-list=' + pin],
      ...(browserExecutable ? { executablePath: browserExecutable } : {}),
    });
    async function contextPage() {
      const context = await browser.newContext({
        ignoreHTTPSErrors: false,
        serviceWorkers: 'block',
      });
      contexts.push(context);
      context.setDefaultTimeout(20000);
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (
          ['http:', 'https:'].includes(url.protocol) &&
          url.origin !== origin
        ) {
          crossOriginRequests++;
          await route.abort();
        } else await route.continue();
      });
      const page = await context.newPage();
      page.on('pageerror', () => errors.push('pageerror'));
      page.on('console', (message) => {
        if (
          message.type() === 'error' &&
          /hydrat|Minified React error #4(?:18|19|21|22|23|25)/i.test(
            message.text(),
          )
        )
          errors.push('hydration');
      });
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (
          url.origin === origin &&
          /^\/v[12]\//.test(url.pathname) &&
          response.headers()['access-control-allow-origin']
        )
          corsHeaders++;
      });
      const response = await page.goto(origin + '/staff', {
        waitUntil: 'domcontentloaded',
      });
      assert.equal(response?.status(), 200);
      assert.equal(new URL(page.url()).origin, origin);
      tls = Boolean(
        (await response.securityDetails())?.protocol?.startsWith('TLS'),
      );
      secureContext = await page.evaluate(() => window.isSecureContext);
      assert.ok(tls && secureContext);
      await loginHeading(page).waitFor();
      return { page, context };
    }
    async function loginUI(
      session,
      employee,
      forced,
      witnessChallenge = false,
    ) {
      const { page, context } = session;
      await loginHeading(page).waitFor();
      await page.getByLabel('Email').fill(employee.email);
      await page.getByLabel('Пароль', { exact: true }).fill(employee.password);
      let challenge, routeError;
      const routeHandler = async (route) => {
        try {
          const h = await route.request().allHeaders();
          assert.equal(h.origin, origin);
          const encoded = cookieValue(h.cookie, loginCookie),
            raw = decodeSessionToken(encoded);
          assert.ok(raw && h['x-csrf-token']);
          const key = 'stdu:csrf:challenge:' + sha256(raw).toString('hex');
          const active = (await redis.get(key)) === 'active';
          const ttl = await redis.ttl(key);
          assert.ok(active && ttl > 0 && ttl <= 600);
          challenge = { encoded, csrf: h['x-csrf-token'], key, active: true };
          await route.continue();
        } catch {
          routeError = true;
          await route.abort();
        }
      };
      if (witnessChallenge)
        await page.route(origin + auth + '/login', routeHandler, { times: 1 });
      const challengeResponse = page.waitForResponse(
        (r) =>
          r.url() === origin + auth + '/csrf' && r.request().method() === 'GET',
      );
      const loginResponse = page.waitForResponse(
        (r) =>
          r.url() === origin + auth + '/login' &&
          r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Войти', exact: true }).click();
      const [challengeRes, response] = await Promise.all([
        challengeResponse,
        loginResponse,
      ]);
      assert.equal(challengeRes.status(), 200);
      assert.equal(response.status(), 200);
      const challengeHeader = await actualCookieHeader(
        challengeRes,
        loginCookie,
      );
      await actualCookieHeader(response, staffCookie);
      await (forced ? temporaryHeading(page) : nav(page)).waitFor();
      const cookie = await staffSession(context, origin);
      assert.ok(
        !(await page.evaluate(() => document.cookie)).includes('__Host-stdu_'),
      );
      const me = await actualFetch(page, auth + '/me');
      status(me, 200);
      assert.equal(me.body.data.id, employee.id);
      assert.equal(me.body.data.passwordChangeRequired, forced);
      if (witnessChallenge) {
        assert.ok(
          challenge &&
            !routeError &&
            challengeHeader.startsWith(
              loginCookie + '=' + challenge.encoded + ';',
            ),
        );
        assert.equal(await redis.get(challenge.key), null);
        const before = await successCount(owner, 'auth.login');
        const replay = await negativeRequest(origin, cert, auth + '/login', {
          method: 'POST',
          cookie: loginCookie + '=' + challenge.encoded,
          csrf: challenge.csrf,
          originHeader: origin,
          body: { email: employee.email, password: employee.password },
        });
        status(replay, 403, 'CSRF_INVALID');
        assert.equal(await successCount(owner, 'auth.login'), before);
        record('login-cookie-redis-challenge', {
          status: response.status(),
          hostOnly: cookie.domain === '127.0.0.1' && cookie.path === '/',
          httpOnly: cookie.httpOnly,
          secure: cookie.secure,
          sameSite: cookie.sameSite,
          challengeActive: challenge.active,
          challengeConsumed: (await redis.get(challenge.key)) === null,
          replay: replay.status,
        });
      }
      return cookie;
    }
    const first = await contextPage(),
      second = await contextPage();
    const firstCookie = await loginUI(first, a, true, true);
    const firstInitial = await userState(owner, a.id),
      firstOldSession = await sessionState(owner, firstCookie);
    assert.equal(firstOldSession.staffUserId, a.id);
    assert.equal(firstOldSession.revokedAt, null);
    const permissions = await actualFetch(first.page, auth + '/me/permissions');
    status(permissions, 200);
    assert.deepEqual(permissions.body.data.permissions, []);
    const forcedRead = await actualFetch(first.page, products);
    status(forcedRead, 403, 'PASSWORD_CHANGE_REQUIRED');
    record('temporary-password-gate', {
      forced: permissions.body.data.passwordChangeRequired,
      navigationHidden: (await nav(first.page).count()) === 0,
      permissionCount: permissions.body.data.permissions.length,
      protectedRead: forcedRead.status,
    });
    const secondCookie = await loginUI(second, b, true);
    const secondInitial = await userState(owner, b.id);
    const firstCsrf = await csrf(first.page),
      secondCsrf = await csrf(second.page);
    assert.ok(firstCsrf !== secondCsrf, 'Expected distinct session-bound CSRF');
    const beforePassword = await successCount(owner, 'staff.password.changed');
    const commandBody = { currentPassword: a.password, newPassword: a.next };
    const negatives = [];
    for (const header of [undefined, 'null', 'https://foreign.invalid']) {
      const result = await negativeRequest(
        origin,
        cert,
        auth + '/me/password',
        {
          method: 'PUT',
          cookie: staffCookie + '=' + firstCookie.value,
          csrf: firstCsrf,
          originHeader: header,
          body: commandBody,
        },
      );
      negatives.push(status(result, 403, 'ORIGIN_FORBIDDEN'));
    }
    const wrong = await negativeRequest(origin, cert, auth + '/me/password', {
      method: 'PUT',
      cookie: staffCookie + '=' + firstCookie.value,
      csrf: secondCsrf,
      originHeader: origin,
      body: commandBody,
    });
    status(wrong, 403, 'CSRF_INVALID');
    record('origin-session-csrf', {
      missingOrigin: negatives[0],
      nullOrigin: negatives[1],
      mismatchedOrigin: negatives[2],
      wrongSessionCsrf: wrong.status,
      passwordUnchanged: sameUser(firstInitial, await userState(owner, a.id)),
      successAuditUnchanged:
        (await successCount(owner, 'staff.password.changed')) ===
        beforePassword,
    });
    // A genuine second session is issued in an independent browser context.
    // Replacing only the tab's cookie simulates another tab's session change;
    // the old form must never transmit the old employee's password command.
    await fillPassword(first.page, a.password, a.next);
    const beforeCalls = calls.filter(
      (x) => x.method === 'PUT' && x.path === auth + '/me/password',
    ).length;
    await first.context.addCookies([
      {
        name: staffCookie,
        value: secondCookie.value,
        url: origin,
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    await first.page
      .getByRole('button', { name: 'Изменить пароль', exact: true })
      .click();
    await first.page
      .getByRole('alert')
      .getByText(/Сессия или права изменились/)
      .waitFor();
    await temporaryHeading(first.page).waitFor();
    record('stale-form-session-switch', {
      deniedBeforeCommand: true,
      commandCount:
        calls.filter(
          (x) => x.method === 'PUT' && x.path === auth + '/me/password',
        ).length - beforeCalls,
      formCleared:
        (await first.page.getByLabel('Текущий пароль').inputValue()) === '' &&
        (await first.page
          .getByLabel('Новый пароль', { exact: true })
          .inputValue()) === '',
      bothPasswordsUnchanged:
        sameUser(firstInitial, await userState(owner, a.id)) &&
        sameUser(secondInitial, await userState(owner, b.id)),
      successAuditUnchanged:
        (await successCount(owner, 'staff.password.changed')) ===
        beforePassword,
    });
    await first.context.addCookies([
      {
        name: staffCookie,
        value: firstCookie.value,
        url: origin,
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    await first.page.reload({ waitUntil: 'domcontentloaded' });
    await temporaryHeading(first.page).waitFor();
    const rotationStatus = await clickPassword(
      first.page,
      a.password,
      a.next,
      origin,
    );
    const rotatedCookie = await staffSession(first.context, origin),
      rotated = await userState(owner, a.id),
      oldRow = await sessionState(owner, firstCookie),
      newRow = await sessionState(owner, rotatedCookie);
    assert.equal(newRow.staffUserId, a.id);
    assert.equal(newRow.authVersion, rotated.authVersion);
    assert.equal(newRow.revokedAt, null);
    assert.ok(oldRow.revokedAt);
    assert.ok(rotatedCookie.value !== firstCookie.value);
    assert.equal(rotated.passwordChangeRequired, false);
    const oldReplay = await negativeRequest(origin, cert, auth + '/me', {
      cookie: staffCookie + '=' + firstCookie.value,
    });
    status(oldReplay, 401, 'AUTH_REQUIRED');
    const staleCsrf = await negativeRequest(origin, cert, auth + '/logout', {
      method: 'POST',
      cookie: staffCookie + '=' + rotatedCookie.value,
      csrf: firstCsrf,
      originHeader: origin,
      body: {},
    });
    status(staleCsrf, 403, 'CSRF_INVALID');
    record('password-rotation', {
      status: rotationStatus,
      cookieRotated: rotatedCookie.value !== firstCookie.value,
      oldSession: oldReplay.status,
      oldCsrf: staleCsrf.status,
      authVersionIncrement:
        rotated.authVersion === firstInitial.authVersion + 1,
      passwordChanged:
        rotated.passwordHash !== firstInitial.passwordHash &&
        (await new IdentityCrypto().verify(rotated.passwordHash, a.next)),
      revocationReason: oldRow.revocationReason,
      auditSuccess:
        (await successCount(
          owner,
          'staff.password.changed',
          a.id,
          a.id,
          'PASSWORD_CHANGED',
        )) === 1 &&
        (await successCount(
          owner,
          'auth.session.rotated',
          a.id,
          a.id,
          'PASSWORD_CHANGED',
        )) === 1,
    });
    await clickPassword(second.page, b.password, b.next, origin);
    const secondReady = await userState(owner, b.id);
    const secondReadyCookie = await staffSession(second.context, origin);
    const secondReadySession = await sessionState(owner, secondReadyCookie);
    const aPerm = await actualFetch(first.page, auth + '/me/permissions'),
      bPerm = await actualFetch(second.page, auth + '/me/permissions');
    status(aPerm, 200);
    status(bPerm, 200);
    assert.deepEqual(aPerm.body.data.permissions, ['catalog.products.read']);
    assert.deepEqual(bPerm.body.data.permissions, ['catalog.references.read']);
    const catalogAllowed = await actualFetch(first.page, products);
    status(catalogAllowed, 200);
    const otherDenied = await actualFetch(second.page, products);
    status(otherDenied, 403, 'FORBIDDEN');
    const adminRead = await actualFetch(first.page, users);
    status(adminRead, 403, 'FORBIDDEN');
    record('role-navigation-server-authority', {
      catalogAllowed: catalogAllowed.status,
      otherRoleDenied: otherDenied.status,
      adminReadDenied: adminRead.status,
      narrowLinks:
        JSON.stringify(
          await nav(first.page).getByRole('link').allTextContents(),
        ) === JSON.stringify(['Товары', 'Импорт каталога']),
      otherRoleLinks:
        JSON.stringify(
          await nav(second.page).getByRole('link').allTextContents(),
        ) === JSON.stringify(['Справочники каталога']),
    });
    const beforeRevoke = await successCount(
      owner,
      'staff.sessions.revoked',
      undefined,
      b.id,
      'ADMIN_REVOKE',
    );
    const forbidden = await actualFetch(
      first.page,
      users + '/' + b.id + '/sessions/revoke',
      'POST',
      { expectedVersion: secondReady.version },
      await csrf(first.page),
    );
    status(forbidden, 403, 'FORBIDDEN');
    record('denied-cross-role-revocation', {
      status: forbidden.status,
      targetUnchanged:
        sameUser(secondReady, await userState(owner, b.id)) &&
        secondReadySession.revokedAt === null &&
        (await sessionState(owner, secondReadyCookie)).revokedAt === null,
      successAuditUnchanged:
        (await successCount(
          owner,
          'staff.sessions.revoked',
          undefined,
          b.id,
          'ADMIN_REVOKE',
        )) === beforeRevoke,
    });
    const logoutResponse = first.page.waitForResponse(
      (r) =>
        r.url() === origin + auth + '/logout' &&
        r.request().method() === 'POST',
    );
    await first.page.getByRole('button', { name: 'Выйти' }).click();
    const logout = await logoutResponse;
    assert.equal(logout.status(), 200);
    await loginHeading(first.page).waitFor();
    const loggedOutRow = await sessionState(owner, rotatedCookie);
    assert.ok(loggedOutRow.revokedAt);
    const logoutReplay = await negativeRequest(origin, cert, auth + '/me', {
      cookie: staffCookie + '=' + rotatedCookie.value,
    });
    status(logoutReplay, 401, 'AUTH_REQUIRED');
    record('logout-revocation', {
      status: logout.status(),
      loginVisible: await loginHeading(first.page).isVisible(),
      cookieCleared: !(await first.context.cookies(origin)).some(
        (c) => c.name === staffCookie,
      ),
      oldSession: logoutReplay.status,
      revocationReason: loggedOutRow.revocationReason,
      auditSuccess:
        (await successCount(
          owner,
          'auth.logout',
          a.id,
          loggedOutRow.id,
          'LOGOUT',
        )) === 1,
    });
    const reissued = await loginUI(first, { ...a, password: a.next }, false);
    const beforeAdmin = await userState(owner, a.id);
    const admin = await contextPage();
    await loginUI(admin, operator, false);
    const revoked = await actualFetch(
      admin.page,
      users + '/' + a.id + '/sessions/revoke',
      'POST',
      { expectedVersion: beforeAdmin.version },
      await csrf(admin.page),
    );
    status(revoked, 200);
    const adminRow = await sessionState(owner, reissued);
    assert.ok(adminRow.revokedAt);
    const adminReplay = await negativeRequest(origin, cert, auth + '/me', {
      cookie: staffCookie + '=' + reissued.value,
    });
    status(adminReplay, 401, 'AUTH_REQUIRED');
    await first.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await loginHeading(first.page).waitFor();
    const afterAdmin = await userState(owner, a.id);
    record('admin-session-revocation', {
      status: revoked.status,
      oldSession: adminReplay.status,
      staleUiCleared: (await nav(first.page).count()) === 0,
      authVersionIncrement:
        afterAdmin.authVersion === beforeAdmin.authVersion + 1,
      revocationReason: adminRow.revocationReason,
      auditSuccess:
        (await successCount(
          owner,
          'staff.sessions.revoked',
          operator.id,
          a.id,
          'ADMIN_REVOKE',
        )) === 1,
    });
    // Stop only this Nest client's Redis connection; the owned server remains
    // available to the independent observer/sentinel. Actual login fails closed.
    const failed = await contextPage();
    let disconnected;
    const ended = new Promise((ok) => {
      disconnected = ok;
    });
    sharedRedis.once('end', disconnected);
    try {
      sharedRedis.disconnect();
      if (sharedRedis.status !== 'end')
        await bounded(() => ended, 'Redis client', 5000);
      assert.equal(
        sharedRedis.status,
        'end',
        'Real Nest Redis client did not disconnect',
      );
    } finally {
      sharedRedis.off('end', disconnected);
    }
    const loginCount = calls.filter(
        (x) => x.method === 'POST' && x.path === auth + '/login',
      ).length,
      successBefore = await successCount(owner, 'auth.login');
    await failed.page.getByLabel('Email').fill(a.email);
    await failed.page.getByLabel('Пароль', { exact: true }).fill(a.next);
    const failedCsrf = failed.page.waitForResponse(
      (r) => r.url() === origin + auth + '/csrf',
    );
    await failed.page
      .getByRole('button', { name: 'Войти', exact: true })
      .click();
    const failResponse = await failedCsrf;
    assert.equal(failResponse.status(), 503);
    assert.equal((await failResponse.json()).code, 'DEPENDENCY_UNAVAILABLE');
    // The Next route announcer is also role=alert; require the real visible
    // dependency error, not merely an unrelated or empty announcement.
    await failed.page
      .getByRole('alert')
      .filter({
        hasText:
          /HTTP 503\. Сервер не выполнил запрос\. DEPENDENCY_UNAVAILABLE/,
      })
      .waitFor();
    await loginHeading(failed.page).waitFor();
    const failedWitness = {
      dependency: 'Nest Redis client',
      csrfStatus: failResponse.status(),
      noLoginCommand:
        calls.filter((x) => x.method === 'POST' && x.path === auth + '/login')
          .length === loginCount,
      noSession: !(await failed.context.cookies(origin)).some(
        (c) => c.name === staffCookie,
      ),
      navigationHidden: (await nav(failed.page).count()) === 0,
      successAuditUnchanged:
        (await successCount(owner, 'auth.login')) === successBefore,
    };
    assert.ok(
      failedWitness.noLoginCommand &&
        failedWitness.noSession &&
        failedWitness.navigationHidden &&
        failedWitness.successAuditUnchanged,
    );
    // Reconnect the same genuine Nest Redis client; no replay of the failed
    // browser command. Recovery must be an explicit new browser login.
    await bounded(() => sharedRedis.connect(), 'Redis reconnect', 5000);
    const reconnected =
      sharedRedis.status === 'ready' && (await sharedRedis.ping()) === 'PONG';
    assert.ok(reconnected);
    assert.equal(await successCount(owner, 'auth.login'), successBefore);
    await loginUI(failed, { ...a, password: a.next }, false);
    const recovered = await actualFetch(failed.page, auth + '/me');
    status(recovered, 200);
    assert.equal(recovered.body.data.id, a.id);
    record('dependency-failed-closed', {
      ...failedWitness,
      reconnected,
      explicitRecoveryMe: recovered.status,
      exactlyOneRecoverySuccess:
        (await successCount(owner, 'auth.login')) === successBefore + 1,
    });
    assert.equal(
      errors.length,
      0,
      'Unexpected browser exception or hydration error',
    );
    record('same-origin-tls', {
      secureContext,
      tls,
      crossOriginRequests,
      corsHeaders,
    });
    return cases;
  } finally {
    const failures = [];
    for (const context of contexts.reverse())
      try {
        await bounded(() => context.close(), 'browser context');
      } catch {
        failures.push('browser context');
      }
    if (browser)
      try {
        await bounded(() => browser.close(), 'browser');
      } catch {
        failures.push('browser');
      }
    if (server?.listening)
      try {
        server.closeAllConnections();
        await bounded(
          () =>
            new Promise((ok, no) => server.close((e) => (e ? no(e) : ok()))),
          'HTTPS gateway',
        );
        assert.equal(server.listening, false);
      } catch {
        failures.push('gateway');
      }
    if (app)
      try {
        await bounded(() => app.close(), 'Nest');
      } catch {
        failures.push('Nest');
      }
    try {
      await bounded(() => owner.$disconnect(), 'owner database');
    } catch {
      failures.push('owner database');
    }
    if (createdTls && failures.length === 0) {
      unlinkSync(keyPath);
      unlinkSync(certPath);
    }
    assert.deepEqual(
      failures,
      [],
      'Owned local HTTPS workload cleanup unverified',
    );
  }
}
