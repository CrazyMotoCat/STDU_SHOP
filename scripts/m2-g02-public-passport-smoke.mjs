import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

// Synthetic public HTTP fixture only. The real worker/DB and publication
// rights gates are independently tested. No external URLs, production data or
// actual admission are involved in this fixture-only visual smoke.
const repo = fileURLToPath(new URL('../', import.meta.url));
const out = process.env.M2_G02_SCREENSHOTS;
const executable = process.env.M2_G02_CHROMIUM;
const slug = 'synthetic-passport-item';
const id = '00000000-0000-4000-8000-000000000001';
const secondId = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-000000000099';
const listPath = `/v2/public/catalog/products/${slug}/documents`;
const downloadPath = `${listPath}/${id}/content`;
const label = 'Паспорт синтетического изделия — оригинал PDF';
const longLabel =
  'Длинное название синтетического паспорта для проверки адаптивной карточки '
    .repeat(2)
    .trim();
const product = {
  slug,
  displayName: 'Синтетическое оборудование G02',
  brand: null,
  manufacturerName: 'Synthetic G02',
  originalPartNumber: 'G02-SYN-001',
  modification: null,
  category: { name: 'Изолированная техника', slug: 'fixture-category' },
  priceDisplay: { kind: 'ON_REQUEST', label: 'Цена по запросу' },
  summary: 'Синтетический пример для браузерной приёмки.',
  description: null,
  attributes: [],
  relations: [],
};
const source = await readFile(
  join(repo, 'apps/api/test/cat03-api-http.test.ts'),
  'utf8',
);
const pdfSource = source.match(
  /const pdf = Buffer\.from\(\s*'([A-Za-z0-9+/=]+)'/,
);
assert.ok(pdfSource);
const pdf = Buffer.from(pdfSource[1], 'base64');
assert.equal(pdf.length, 475);
assert.equal(
  createHash('sha256').update(pdf).digest('hex'),
  '25ca442ea9abf316218d3b698478a10c115cb3b3c3e67e079f7dfbdcbe31c408',
);
const entry = { id, kind: 'PASSPORT', displayName: label, downloadPath };
const scheme = {
  id: secondId,
  kind: 'SCHEME',
  displayName: 'Схема скрыта в пилоте',
  downloadPath: `${listPath}/${secondId}/content`,
};
const requests = [];
let mode = 'empty';
const json = (res, status, data) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
};
const env = (data) => ({ data, meta: { requestId } });
const fixture = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  requests.push({ mode, method: req.method, path: url.pathname });
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return json(res, 405, { code: 'VALIDATION_ERROR' });
  if (url.pathname === '/health/live' || url.pathname === '/health/ready')
    return json(res, 200, { status: 'ok' });
  if (url.pathname === '/v1/public/catalog/categories')
    return json(
      res,
      200,
      env([
        {
          slug: 'fixture-category',
          name: 'Изолированная техника',
          sortOrder: 0,
        },
      ]),
    );
  if (url.pathname === '/v1/public/catalog/products/' + slug)
    return mode === 'archived'
      ? json(res, 404, { code: 'NOT_FOUND' })
      : json(res, 200, env(product));
  if (url.pathname === listPath) {
    if (mode === 'archived' || mode === 'list404')
      return json(res, 404, { code: 'NOT_FOUND' });
    if (mode === 'outage')
      return json(res, 503, { code: 'DEPENDENCY_UNAVAILABLE' });
    if (mode === 'empty' || mode === 'revoked') return json(res, 200, env([]));
    if (mode === 'badSlug')
      return json(
        res,
        200,
        env([
          { ...entry, downloadPath: downloadPath.replace(slug, 'other-scope') },
        ]),
      );
    if (mode === 'badId')
      return json(
        res,
        200,
        env([{ ...entry, downloadPath: downloadPath.replace(id, secondId) }]),
      );
    if (mode === 'badBase')
      return json(
        res,
        200,
        env([
          { ...entry, downloadPath: 'https://other.invalid' + downloadPath },
        ]),
      );
    if (mode === 'onlyScheme') return json(res, 200, env([scheme]));
    return json(
      res,
      200,
      env([
        mode === 'long' ? { ...entry, displayName: longLabel } : entry,
        scheme,
      ]),
    );
  }
  if (url.pathname === downloadPath && ['approved', 'long'].includes(mode)) {
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="document-${id}.pdf"`,
      'Content-Length': String(pdf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(req.method === 'HEAD' ? undefined : pdf);
  }
  return json(res, 404, { code: 'NOT_FOUND' });
});
async function listen(server) {
  await new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(0, '127.0.0.1', ok);
  });
  return server.address().port;
}
async function close(server) {
  await new Promise((ok, bad) => server.close((e) => (e ? bad(e) : ok())));
}
async function freePort() {
  const s = createNetServer();
  const port = await listen(s);
  await close(s);
  return port;
}
const apiPort = await listen(fixture);
const webPort = await freePort();
const api = `http://127.0.0.1:${apiPort}`;
const web = `http://127.0.0.1:${webPort}`;
const pageUrl = web + '/catalog/product/' + slug;
const output = [];
const errors = [];
let next,
  browser,
  pass = false;
const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function stopChild() {
  if (!next) return;
  if (next.exitCode === null && next.signalCode === null) {
    try {
      process.kill(-next.pid, 'SIGTERM');
    } catch {
      // Owned child may already have exited.
    }
    for (
      let i = 0;
      i < 100 && next.exitCode === null && next.signalCode === null;
      i++
    )
      await delay(50);
    if (next.exitCode === null && next.signalCode === null) {
      try {
        process.kill(-next.pid, 'SIGKILL');
      } catch {
        // Owned child may already have exited.
      }
    }
  }
  if (next.exitCode === null && next.signalCode === null)
    await new Promise((ok) => next.once('close', ok));
  assert.ok(next.exitCode !== null || next.signalCode !== null);
}
async function ready() {
  for (let i = 0; i < 240; i++) {
    if (next.exitCode !== null) break;
    try {
      const response = await fetch(web + '/health/live', {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) return;
    } catch {
      // Owned server may still be starting.
    }
    await delay(250);
  }
  throw Error('Owned fixture Next did not start');
}
try {
  if (out) await mkdir(out, { recursive: true });
  next = spawn(
    process.execPath,
    [
      'apps/web/node_modules/next/dist/bin/next',
      'dev',
      'apps/web',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(webPort),
    ],
    {
      cwd: repo,
      env: {
        ...process.env,
        APP_ENV: 'test',
        CATALOG_TEST_SITE_ENABLED: 'false',
        NEXT_TELEMETRY_DISABLED: '1',
        API_INTERNAL_URL: api,
        NEXT_PUBLIC_API_BASE_URL: api,
        PUBLIC_SITE_INDEXING_ENABLED: 'false',
        NODE_ENV: 'development',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );
  next.stdout.on('data', (x) => output.push(x));
  next.stderr.on('data', (x) => output.push(x));
  await ready();
  browser = await chromium.launch(
    executable ? { executablePath: executable } : {},
  );
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 1000 },
    acceptDownloads: true,
  });
  await ctx.route('**/*', (route) =>
    [api, web].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(45000);
  page.on('pageerror', (err) => errors.push(err.message));
  const section = () => page.getByRole('region', { name: 'Документация' });
  const heading = () =>
    page.getByRole('heading', { name: product.displayName });
  const link = () => section().getByRole('link', { name: /Скачать PDF/ });
  const open = async () => {
    await page.goto(pageUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });
    await heading().waitFor();
    await section().waitFor();
  };
  await open();
  await section()
    .getByText('Паспорт изделия пока не опубликован.', { exact: true })
    .waitFor();
  assert.equal(await link().count(), 0);
  mode = 'approved';
  await open();
  await link().waitFor();
  assert.equal(await link().getAttribute('href'), api + downloadPath);
  assert.equal(
    await section().getByText(scheme.displayName, { exact: true }).count(),
    0,
  );
  assert.equal(
    requests.filter((r) => r.path === downloadPath).length,
    0,
    'No document bytes on rendering or viewport',
  );
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.equal(await page.locator('iframe,embed,object').count(), 0);
    if (out)
      await page.screenshot({
        path: join(out, `approved-${width}.png`),
        fullPage: true,
        animations: 'disabled',
      });
  }
  // Long names wrap on mobile without horizontal overflow or unsafe auto-link.
  mode = 'long';
  await open();
  await section().getByText(longLabel, { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  if (out)
    await page.screenshot({
      path: join(out, 'long-360.png'),
      fullPage: true,
      animations: 'disabled',
    });
  await link().focus();
  await page.keyboard.press('Tab');
  await link().focus();
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  const file = await download;
  assert.equal(file.suggestedFilename(), `document-${id}.pdf`);
  assert.deepEqual(await readFile(await file.path()), pdf);
  // Deliberately keep the old link rendered while the authoritative endpoint
  // changes state. The explicit fresh GET denies it, no browser-generated PDF.
  mode = 'revoked';
  const deny = page.waitForResponse(
    (r) => r.url() === api + downloadPath && r.request().method() === 'GET',
  );
  let extraDownload = false;
  const onDownload = () => {
    extraDownload = true;
  };
  page.on('download', onDownload);
  await link().click();
  assert.equal((await deny).status(), 404);
  assert.equal(extraDownload, false);
  page.off('download', onDownload);
  await open();
  await section()
    .getByText('Паспорт изделия пока не опубликован.', { exact: true })
    .waitFor();
  assert.equal(await link().count(), 0);
  for (const state of ['badSlug', 'badId', 'badBase', 'outage']) {
    mode = state;
    await open();
    await section()
      .getByText('Не удалось получить подтверждённую документацию.', {
        exact: true,
      })
      .waitFor();
    assert.equal(await link().count(), 0);
    assert.equal(await heading().isVisible(), true);
    assert.equal(
      await section()
        .getByRole('link', { name: 'Обновить документацию' })
        .count(),
      1,
    );
  }
  mode = 'list404';
  await open();
  await section()
    .getByText('Документы не найдены: карточка могла измениться.', {
      exact: true,
    })
    .waitFor();
  assert.equal(await link().count(), 0);
  mode = 'approved';
  await section().getByRole('link', { name: 'Обновить документацию' }).click();
  await link().waitFor();
  assert.equal(await link().getAttribute('href'), api + downloadPath);
  mode = 'onlyScheme';
  await open();
  await section()
    .getByText('Паспорт изделия пока не опубликован.', { exact: true })
    .waitFor();
  assert.equal(await link().count(), 0);
  mode = 'archived';
  const oldRequests = requests.filter((r) => r.path === listPath).length;
  const archived = await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
  assert.equal(archived?.status(), 404);
  assert.equal(
    requests.filter((r) => r.path === listPath).length,
    oldRequests,
    'Do not list docs for missing product',
  );
  assert.equal(
    await page
      .locator('meta[name="robots"]')
      .last()
      .getAttribute('content')
      .then((v) => v?.includes('noindex')),
    true,
  );
  assert.deepEqual(errors, []);
  assert.equal(
    requests.filter((r) => r.path === downloadPath).length,
    2,
    'Only two explicit user GETs',
  );
  assert.equal(
    requests.some((r) => r.method === 'HEAD'),
    false,
  );
  assert.equal(
    requests.some((r) => r.path.includes('/v2/staff/')),
    false,
  );
  await ctx.close();
  pass = true;
  console.log(
    JSON.stringify({
      fixture: 'MOCKED_HTTP_ONLY',
      sourcePdfSha256: createHash('sha256').update(pdf).digest('hex'),
      viewport: [1280, 360],
      cases: [
        'empty',
        'approved',
        'long',
        'explicit keyboard download',
        'stale revoked link denial',
        'revoked empty',
        'badSlug',
        'badId',
        'badBase',
        'outage',
        'list404',
        'retry',
        'onlyScheme',
        'archived',
      ],
      explicitPdfGets: 2,
      noPrefetch: true,
      errors,
      verdict: 'PASS',
    }),
  );
} finally {
  let cleanup = true;
  try {
    await browser?.close();
  } catch {
    cleanup = false;
  }
  try {
    await stopChild();
  } catch {
    cleanup = false;
  }
  try {
    fixture.closeAllConnections();
    await close(fixture);
  } catch {
    cleanup = false;
  }
  for (const port of [apiPort, webPort]) {
    const check = createNetServer();
    try {
      await new Promise((ok, bad) => {
        check.once('error', bad);
        check.listen(port, '127.0.0.1', ok);
      });
      await close(check);
    } catch {
      cleanup = false;
    }
  }
  if (out) {
    await writeFile(join(out, 'next.log'), Buffer.concat(output));
    await writeFile(
      join(out, 'requests.json'),
      JSON.stringify(requests, null, 2) + '\n',
    );
    await writeFile(
      join(out, 'RESULT.txt'),
      JSON.stringify(
        {
          fixture: 'MOCKED_HTTP_ONLY',
          pass,
          cleanup,
          apiPort,
          webPort,
          errors,
        },
        null,
        2,
      ) + '\n',
    );
  }
  assert.equal(cleanup, true, 'Owned fixture ports released');
}
