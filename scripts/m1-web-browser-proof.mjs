import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

// A synthetic same-origin proxy for the built web image. This is not a
// substitute for the real Nest/PG/Redis authentication acceptance suite.
export async function verifyM1WebBrowser(
  webPort,
  { executablePath, signal } = {},
) {
  assert.ok(Number.isInteger(webPort) && webPort > 0 && webPort <= 65535);
  signal?.throwIfAborted();
  const dir = mkdtempSync(join(tmpdir(), 'stdu-m1-https-'));
  let server;
  let browser;
  const abort = () => {
    void browser?.close().catch(() => undefined);
  };
  signal?.addEventListener('abort', abort, { once: true });
  let session = null;
  let origin;
  const calls = [];
  const unexpected = [];
  const reply = (res, status, data, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(data));
  };
  try {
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
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore', timeout: 10000 },
    );
    server = https.createServer(
      {
        key: readFileSync(join(dir, 'key.pem')),
        cert: readFileSync(join(dir, 'cert.pem')),
      },
      (req, res) => {
        const path = new URL(req.url, 'https://127.0.0.1').pathname;
        if (!/^\/v[12](?:\/|$)/.test(path)) {
          const upstream = http.request(
            {
              host: '127.0.0.1',
              port: webPort,
              method: req.method,
              path: req.url,
              headers: req.headers,
            },
            (response) => {
              res.writeHead(response.statusCode, response.headers);
              response.pipe(res);
            },
          );
          upstream.on('error', () => {
            if (!res.headersSent) res.writeHead(502);
            res.end();
          });
          req.pipe(upstream);
          return;
        }
        calls.push(req.method + ' ' + path);
        const cookie = (req.headers.cookie ?? '')
          .split('; ')
          .find((x) => x.startsWith('m1_session='))
          ?.slice(11);
        const authorized = session && cookie === session;
        if (req.method === 'GET' && path === '/v1/staff/auth/csrf')
          return reply(res, 200, {
            data: {
              token: 'synthetic-csrf-' + (authorized ? session : 'login'),
              context: authorized ? 'STAFF' : 'LOGIN',
            },
          });
        if (req.method === 'GET' && path === '/v1/staff/auth/me')
          return authorized
            ? reply(res, 200, {
                data: {
                  id:
                    session === 'other'
                      ? '00000000-0000-4000-8000-000000000002'
                      : '00000000-0000-4000-8000-000000000001',
                  passwordChangeRequired: session !== 'ready',
                },
              })
            : reply(res, 401, { code: 'AUTH_REQUIRED' });
        if (req.method === 'GET' && path === '/v1/staff/auth/me/permissions')
          return authorized
            ? reply(res, 200, {
                data: {
                  permissions:
                    session === 'ready' ? ['catalog.products.read'] : [],
                  passwordChangeRequired: session !== 'ready',
                },
              })
            : reply(res, 401, { code: 'AUTH_REQUIRED' });
        if (
          !['POST', 'PUT'].includes(req.method) ||
          req.headers['x-csrf-token'] !==
            'synthetic-csrf-' + (authorized ? session : 'login') ||
          req.headers.origin !== origin
        ) {
          unexpected.push(req.method + ' ' + path);
          return reply(res, 403, {});
        }
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (part) => {
          body += part;
        });
        req.on('end', () => {
          let input;
          try {
            input = JSON.parse(body);
          } catch {
            return reply(res, 400, {});
          }
          const setCookie = (value) => ({
            'set-cookie':
              'm1_session=' +
              value +
              '; Path=/; HttpOnly; Secure; SameSite=Strict',
          });
          if (
            req.method === 'POST' &&
            path === '/v1/staff/auth/login' &&
            input.email === 'staff@example.invalid' &&
            input.password === 'synthetic-initial'
          ) {
            session = 'temporary';
            return reply(res, 200, { data: {} }, setCookie(session));
          }
          if (
            req.method === 'PUT' &&
            path === '/v1/staff/auth/me/password' &&
            authorized &&
            session === 'temporary' &&
            input.currentPassword === 'synthetic-initial' &&
            input.newPassword === 'synthetic-permanent'
          ) {
            session = 'ready';
            return reply(res, 200, { data: {} }, setCookie(session));
          }
          if (
            req.method === 'POST' &&
            path === '/v1/staff/auth/logout' &&
            authorized
          ) {
            session = null;
            return reply(res, 200, { data: {} }, setCookie(''));
          }
          unexpected.push(req.method + ' ' + path);
          return reply(res, 400, {});
        });
      },
    );
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    origin = 'https://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
    signal?.throwIfAborted();
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
        unexpected.push('cross-origin browser request');
        await route.abort();
      } else await route.continue();
    });
    const page = await context.newPage();
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin)
        unexpected.push('cross-origin browser request');
    });
    await page.goto(origin + '/staff', {
      waitUntil: 'networkidle',
      timeout: 60000,
    });
    await page.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
    await page.getByLabel('Email').fill('staff@example.invalid');
    await page.getByLabel('Пароль', { exact: true }).fill('synthetic-initial');
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page
      .getByRole('heading', { name: 'Смените временный пароль' })
      .waitFor();
    assert.equal(
      await page
        .getByRole('navigation', { name: 'Разделы рабочего места' })
        .count(),
      0,
    );
    async function fillPassword() {
      await page.getByLabel('Текущий пароль').fill('synthetic-initial');
      await page
        .getByLabel('Новый пароль', { exact: true })
        .fill('synthetic-permanent');
      await page
        .getByLabel('Повторите новый пароль')
        .fill('synthetic-permanent');
    }
    await fillPassword();
    // A different session in another tab must not receive the old form's
    // password. The UI must clear the form and send no password command.
    session = 'other';
    await context.addCookies([
      {
        name: 'm1_session',
        value: 'other',
        url: origin,
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    await page
      .getByRole('button', { name: 'Изменить пароль', exact: true })
      .click();
    await page
      .getByRole('alert')
      .getByText(/Сессия или права изменились/)
      .waitFor();
    await page
      .getByRole('heading', { name: 'Смените временный пароль' })
      .waitFor();
    assert.equal(await page.getByLabel('Текущий пароль').inputValue(), '');
    assert.equal(
      calls.filter((x) => x === 'PUT /v1/staff/auth/me/password').length,
      0,
    );
    session = 'temporary';
    await context.addCookies([
      {
        name: 'm1_session',
        value: 'temporary',
        url: origin,
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    let csrfReads = 0;
    const rechecked = page.waitForResponse(
      (response) =>
        response.url().endsWith('/v1/staff/auth/csrf') &&
        response.status() === 200 &&
        ++csrfReads === 2,
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await rechecked;
    await page
      .getByRole('heading', { name: 'Смените временный пароль' })
      .waitFor();
    await fillPassword();
    await page
      .getByRole('button', { name: 'Изменить пароль', exact: true })
      .click();
    const nav = page.getByRole('navigation', {
      name: 'Разделы рабочего места',
    });
    await nav.waitFor();
    assert.deepEqual(await nav.getByRole('link').allTextContents(), [
      'Товары',
      'Импорт каталога',
    ]);
    assert.equal(
      (await context.cookies()).find((x) => x.name === 'm1_session')?.secure,
      true,
    );
    await page.getByRole('button', { name: 'Выйти' }).click();
    await page.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
    assert.deepEqual(unexpected, []);
    for (const call of [
      'GET /v1/staff/auth/me/permissions',
      'POST /v1/staff/auth/login',
      'PUT /v1/staff/auth/me/password',
      'POST /v1/staff/auth/logout',
    ])
      assert.ok(calls.includes(call), 'Missing synthetic request: ' + call);
    await context.close();
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', abort);
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await browser?.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}
