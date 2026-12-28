import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { requireFreePort, root } from './lib.mjs';
import { withProcesses } from './process-lifecycle.mjs';

// Default is the strict optimized regression. --baseline is an explicit
// before-only measurement mode for the unmodified #70 reference.
const baseline = process.argv.includes('--baseline');
assert.deepEqual(process.argv.slice(2), baseline ? ['--baseline'] : []);
const expectedRootPages = baseline ? 4 : 2;
const web = resolve(root, 'apps/web');
const requireWeb = createRequire(resolve(web, 'package.json'));
const nextCli = requireWeb.resolve('next/dist/bin/next');
const origin = 'https://seo-fixture.example';

const alpha = { slug: 'fixture-root-a', name: 'Раздел А', sortOrder: 1 };
const beta = { slug: 'fixture-root-b', name: 'Раздел Б', sortOrder: 2 };
const leaf = {
  slug: 'fixture-canonical-leaf',
  name: 'Синтетическая категория',
  sortOrder: 1,
};
let state = 'normal';
let categoryName = leaf.name;
const reads = [];
function json(response, data, meta) {
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
  });
  response.end(
    JSON.stringify({
      data,
      meta: {
        requestId: '00000000-0000-4000-8000-000000000001',
        ...meta,
      },
    }),
  );
}
const fixture = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (request.method !== 'GET') return response.writeHead(404).end();
  const pageSize = Number(url.searchParams.get('pageSize') ?? 24);
  if (url.pathname === '/v1/public/catalog/categories') {
    const parent = url.searchParams.get('parentSlug');
    const cursor = url.searchParams.get('cursor');
    reads.push({ parent, cursor, pageSize });
    if (parent === null) {
      if (cursor === null)
        return json(response, [alpha], {
          pageSize,
          nextCursor: 'fixture-root-next',
        });
      if (cursor !== 'fixture-root-next') return response.writeHead(400).end();
      if (state === 'root-outage') return response.writeHead(503).end();
      if (state === 'root-once-404') {
        state = 'normal';
        return response.writeHead(404).end();
      }
      return json(response, [beta], {
        pageSize,
        nextCursor: state === 'root-cycle' ? 'fixture-root-next' : null,
      });
    }
    const rows =
      parent === beta.slug && state !== 'archived'
        ? [{ ...leaf, name: categoryName }]
        : [];
    return json(response, rows, { pageSize, nextCursor: null });
  }
  if (url.pathname === '/v1/public/catalog/products')
    return json(response, [], { page: 1, total: 0, pageSize, totalPages: 0 });
  if (
    url.pathname === '/v1/public/catalog/brands' ||
    /^\/v1\/public\/catalog\/categories\/[^/]+\/filters$/.test(url.pathname)
  )
    return json(response, [], { pageSize, nextCursor: null });
  return response.writeHead(404).end();
});
const listen = (server) =>
  new Promise((ok, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ok);
  });
const close = (server) =>
  new Promise((ok, reject) => {
    server.close((error) => (error ? reject(error) : ok()));
    server.closeAllConnections();
  });
const reserve = createServer();
await listen(reserve);
const appPort = reserve.address().port;
await close(reserve);
await requireFreePort(appPort);
await listen(fixture);
const apiPort = fixture.address().port;
const base = `http://127.0.0.1:${appPort}`;
const canonicalPath = '/catalog/category/' + leaf.slug;
const witnesses = [];
const routeWith = (slug) => '/catalog/category/' + slug;
const canonical = origin + canonicalPath;
try {
  await withProcesses(
    [
      {
        name: 'm2-category-root-read-next-dev',
        command: process.execPath,
        args: [
          nextCli,
          'dev',
          '--hostname',
          '127.0.0.1',
          '--port',
          String(appPort),
        ],
        cwd: web,
        env: {
          API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
          NEXT_TELEMETRY_DISABLED: '1',
          APP_ENV: 'test',
          CATALOG_TEST_SITE_ENABLED: 'false',
          PUBLIC_WEB_ORIGIN: origin,
          PUBLIC_SITE_INDEXING_ENABLED: 'false',
        },
        quiet: false,
      },
    ],
    async (signal) => {
      const deadline = Date.now() + 60_000;
      while (true) {
        signal.throwIfAborted();
        try {
          const response = await fetch(base + '/health/live', {
            signal: AbortSignal.timeout(1000),
          });
          if (response.ok) break;
        } catch {
          // Wait for this owned Next process only.
        }
        assert.ok(Date.now() < deadline, 'Next startup deadline');
        await delay(250);
      }
      const browser = await chromium.launch({
        headless: true,
        ...(process.env.STDU_TEST_CHROMIUM_BINARY
          ? { executablePath: process.env.STDU_TEST_CHROMIUM_BINARY }
          : {}),
      });
      try {
        const context = await browser.newContext();
        try {
          const page = await context.newPage();
          const check = async (
            label,
            path,
            expected,
            rootPages,
            childParents,
            text,
            checkCanonical = false,
          ) => {
            const start = reads.length;
            const response = await page.request.get(base + path, {
              timeout: 60_000,
            });
            assert.equal(response.status(), expected, label);
            const html = await response.text();
            assert.ok(html.includes(text), label + ': expected content');
            if (checkCanonical)
              assert.ok(
                html.includes('href="' + canonical + '"'),
                label + ': canonical unchanged',
              );
            if (!checkCanonical && path === canonicalPath)
              assert.ok(
                !html.includes('href="' + canonical + '"'),
                label + ': unavailable/archived page has no canonical',
              );
            const pathReads = reads
              .slice(start)
              .filter((r) => r.pageSize === 100);
            const root = pathReads.filter((r) => r.parent === null);
            assert.equal(root.length, rootPages, label + ': root-page count');
            assert.deepEqual(
              root.map((r) => r.cursor),
              Array.from({ length: rootPages }, (_, i) =>
                i % 2 === 0 ? null : 'fixture-root-next',
              ),
              label + ': exact cursor order',
            );
            assert.deepEqual(
              pathReads.filter((r) => r.parent !== null).map((r) => r.parent),
              childParents,
              label + ': exact child reads',
            );
            witnesses.push({
              label,
              status: expected,
              rootPages,
              childParents,
              canonical: checkCanonical,
              pass: true,
            });
            return html;
          };
          await check(
            'canonical nested category',
            canonicalPath,
            200,
            expectedRootPages,
            [alpha.slug, beta.slug],
            leaf.name,
            true,
          );
          if (!baseline) {
            // The first canonical nested read is still pathless; only the
            // server-generated same-category actions now carry its resolved
            // path. Follow one actual emitted href, not a constructed URL.
            const pathless = await check(
              'pathless listing with query keeps initial traversal',
              canonicalPath + '?q=fixture-query',
              200,
              expectedRootPages,
              [alpha.slug, beta.slug],
              leaf.name,
              true,
            );
            assert.match(
              pathless,
              /<meta[^>]*name="robots"[^>]*content="[^"]*noindex/,
            );
            const hidden = [...pathless.matchAll(/<input\b[^>]*>/g)].map(
              (match) => match[0],
            );
            assert.ok(
              hidden.some(
                (tag) =>
                  tag.includes('type="hidden"') &&
                  tag.includes('name="ancestor"') &&
                  tag.includes('value="' + beta.slug + '"'),
              ),
              'search form carries only resolved ancestor',
            );
            const links = [
              ...pathless.matchAll(
                /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g,
              ),
            ].map((match) => ({
              url: new URL(match[1].replace(/&amp;/g, '&'), base),
              body: match[2],
            }));
            const reset = links.find((link) =>
              link.body.includes('Сбросить параметры'),
            );
            assert.ok(reset, 'actual reset link emitted');
            assert.equal(reset.url.pathname, canonicalPath);
            assert.deepEqual(reset.url.searchParams.getAll('ancestor'), [
              beta.slug,
            ]);
            assert.equal(reset.url.searchParams.has('q'), false);
            const view = links.find(
              (link) =>
                link.url.pathname === canonicalPath &&
                link.url.searchParams.has('view'),
            );
            assert.ok(view, 'actual view link emitted');
            assert.deepEqual(view.url.searchParams.getAll('ancestor'), [
              beta.slug,
            ]);
            assert.equal(view.url.searchParams.get('q'), 'fixture-query');
            const followup = await check(
              'generated same-category reset skips sibling traversal',
              reset.url.pathname + reset.url.search,
              200,
              2,
              [beta.slug],
              leaf.name,
              true,
            );
            assert.match(
              followup,
              /<meta[^>]*name="robots"[^>]*content="[^"]*noindex/,
            );
            const wrong = await check(
              'explicit wrong ancestor is not repaired or broadened',
              canonicalPath + '?ancestor=' + alpha.slug,
              404,
              1,
              [alpha.slug],
              'Страница не найдена',
            );
            assert.ok(!wrong.includes('href="' + canonical + '"'));
            assert.match(
              wrong,
              /<meta[^>]*name="robots"[^>]*content="[^"]*noindex/,
            );
          }
          categoryName = 'Синтетическая категория, новая версия';
          await check(
            'fresh separate request observes rename',
            canonicalPath,
            200,
            expectedRootPages,
            [alpha.slug, beta.slug],
            categoryName,
            true,
          );
          await check(
            'explicit ancestor path',
            canonicalPath + '?ancestor=' + beta.slug,
            200,
            2,
            [beta.slug],
            categoryName,
            true,
          );
          await check(
            'root direct match stops at first page',
            routeWith(alpha.slug),
            200,
            1,
            [],
            alpha.name,
          );
          state = 'root-outage';
          await check(
            'root page unavailable',
            canonicalPath,
            200,
            2,
            [],
            'Категория временно недоступна',
          );
          state = 'root-cycle';
          await check(
            'repeated root cursor fails closed',
            canonicalPath,
            200,
            2,
            [],
            'Категория временно недоступна',
          );
          state = 'root-once-404';
          await check(
            'interrupted root 404 preserves existing fresh fallback',
            canonicalPath,
            200,
            4,
            [alpha.slug, beta.slug],
            categoryName,
            true,
          );
          state = 'archived';
          await check(
            'archived after prior successful reads',
            canonicalPath,
            404,
            expectedRootPages,
            [alpha.slug, beta.slug],
            'Страница не найдена',
          );
          if (!baseline) {
            const stale = await check(
              'previous explicit ancestor cannot reveal archived category',
              canonicalPath + '?ancestor=' + beta.slug,
              404,
              2,
              [beta.slug],
              'Страница не найдена',
            );
            assert.ok(!stale.includes('href="' + canonical + '"'));
            assert.match(
              stale,
              /<meta[^>]*name="robots"[^>]*content="[^"]*noindex/,
            );
          }
          state = 'normal';
        } finally {
          await context.close();
        }
        for (const width of [360, 1280]) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            reducedMotion: 'reduce',
          });
          try {
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.goto(base + canonicalPath, {
              waitUntil: 'networkidle',
              timeout: 60_000,
            });
            await page
              .getByRole('heading', {
                level: 1,
                name: categoryName,
                exact: true,
              })
              .waitFor();
            assert.equal(
              await page.locator('link[rel="canonical"]').getAttribute('href'),
              canonical,
            );
            assert.match(
              (await page
                .locator('meta[name="robots"]')
                .getAttribute('content')) ?? '',
              /noindex/i,
            );
            await page
              .getByRole('link', { name: beta.name, exact: true })
              .waitFor();
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
            assert.deepEqual(errors, []);
            witnesses.push({
              label: `browser ${width}px`,
              canonical,
              pass: true,
            });
          } finally {
            await context.close();
          }
        }
      } finally {
        await browser.close();
      }
    },
  );
} finally {
  await close(fixture);
}
await requireFreePort(appPort);
await requireFreePort(apiPort);
console.log(
  JSON.stringify(
    {
      syntheticOnly: true,
      baseline,
      expectedRootPages,
      witnesses,
      cleanup: { nextPortReleased: true, fixturePortReleased: true },
      pass: true,
    },
    null,
    2,
  ),
);
