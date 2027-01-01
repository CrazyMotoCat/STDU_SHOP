import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, type Page } from 'playwright';
import { m23CleanDirectEnv } from '../../scripts/m23-acceptance-stand.mjs';

export const m2ScaleBrowserEnvironment = () => m23CleanDirectEnv();

// Real production UI, existing synthetic inventory. The 17-item size is
// valid in the read contract and splits a brand sort tie across pages.
async function assertPaginationAndObserveStale(
  page: Page,
  base: string,
  path: string,
  prefix: string,
  products: string[],
  lateBrand: string,
  openFilters: () => Promise<void>,
) {
  const productLinks =
    'section[aria-labelledby="products-heading"] a[href^="/catalog/product/"]';
  const slugs = () =>
    page
      .locator(productLinks)
      .evaluateAll((anchors) => [
        ...new Set(
          anchors.map((a) =>
            new URL((a as HTMLAnchorElement).href).pathname.split('/').at(-1)!,
          ),
        ),
      ]);
  async function expectProducts(expected: string[]) {
    await page.waitForFunction(
      ({ selector, expected }) => {
        const actual = [
          ...new Set(
            Array.from(
              document.querySelectorAll<HTMLAnchorElement>(selector),
              (a) => new URL(a.href).pathname.split('/').at(-1)!,
            ),
          ),
        ];
        return JSON.stringify(actual) === JSON.stringify(expected);
      },
      { selector: productLinks, expected },
    );
    assert.deepEqual(await slugs(), expected);
  }
  async function open(query: URLSearchParams) {
    const response = await page.goto(base + path + '?' + query, {
      waitUntil: 'networkidle',
    });
    assert.equal(response?.status(), 200);
  }
  const query = new URLSearchParams({
    q: prefix,
    sort: 'brand_asc',
    view: 'list',
    pageSize: '17',
  });
  const expectedFirst = products.slice(0, 17);
  const expectedSecond = products.slice(17, 34);
  await open(query);
  await expectProducts(expectedFirst);
  const pagination = page.getByRole('navigation', {
    name: 'Страницы каталога',
  });
  assert.equal(
    await pagination.getByRole('link', { name: /Назад/ }).count(),
    0,
  );
  await pagination.getByRole('link', { name: /Далее/ }).click();
  await page.waitForURL((u) => u.searchParams.get('page') === '2');
  await expectProducts(expectedSecond);
  for (const [k, v] of query)
    assert.equal(new URL(page.url()).searchParams.get(k), v);
  assert.equal(new Set([...expectedFirst, ...expectedSecond]).size, 34);

  // The actual select is the oracle for the unsent form value, not URL-only.
  await openFilters();
  const pageSizeControl = page.locator('select[name="pageSize"]');
  assert.equal(await pageSizeControl.count(), 1);
  assert.ok(await pageSizeControl.isVisible());
  assert.match(
    await pageSizeControl.evaluate(
      (el: HTMLSelectElement) => el.labels?.[0]?.textContent ?? '',
    ),
    /^На странице/,
  );
  const shownPageSize = await pageSizeControl.inputValue();
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await page.waitForURL((u) => !u.searchParams.has('page'));
  const submittedPageSize = new URL(page.url()).searchParams.get('pageSize');
  for (const k of ['q', 'sort', 'view'])
    assert.equal(new URL(page.url()).searchParams.get(k), query.get(k));
  const resultAfterSubmit =
    submittedPageSize === '17'
      ? expectedFirst
      : products.slice(0, Number(submittedPageSize));
  await expectProducts(resultAfterSubmit);

  // Actual terminal product page with no following link, and reverse navigation.
  const finalQuery = new URLSearchParams(query);
  finalQuery.set('page', '8');
  await open(finalQuery);
  await expectProducts(products.slice(119));
  assert.equal(
    await pagination.getByRole('link', { name: /Далее/ }).count(),
    0,
  );
  await pagination.getByRole('link', { name: /Назад/ }).click();
  await page.waitForURL((u) => u.searchParams.get('page') === '7');
  await expectProducts(products.slice(102, 119));
  for (const [k, v] of query)
    assert.equal(new URL(page.url()).searchParams.get(k), v);

  async function stale(
    original: URLSearchParams,
    last: string,
    total: number,
    expected: string[],
  ) {
    await open(original);
    assert.deepEqual(await slugs(), []);
    const found = await page
      .locator('section[aria-labelledby="products-heading"]')
      .innerText();
    assert.match(found, new RegExp('Найдено: ' + total + '(?:\\s|$)'));
    const staleHeading = await page
      .getByRole('heading', { name: 'Страница недоступна', exact: true })
      .count();
    const falseEmptyHeading = await page
      .getByRole('heading', { name: 'Ничего не найдено', exact: true })
      .count();
    const link = page.getByRole('link', {
      name: 'Перейти на последнюю страницу',
      exact: true,
    });
    const recoveryHref =
      (await link.count()) === 1 ? await link.getAttribute('href') : null;
    let recovered = false;
    let preservesQuery = false;
    if (recoveryHref) {
      const expectedParams = new URLSearchParams(original);
      expectedParams.set('page', last);
      const target = new URL(recoveryHref, base);
      target.searchParams.sort();
      expectedParams.sort();
      preservesQuery =
        target.origin === base &&
        target.pathname === path &&
        target.searchParams.toString() === expectedParams.toString();
      if (preservesQuery) {
        await link.click();
        await page.waitForURL(
          (u) => u.pathname === path && u.searchParams.get('page') === last,
        );
        await expectProducts(expected);
        recovered = true;
      }
    }
    return {
      requestedPage: original.get('page'),
      expectedLastPage: last,
      total,
      staleHeading,
      falseEmptyHeading,
      recoveryHref,
      preservesQuery,
      recovered,
    };
  }
  // Existing query returns two legitimate products; page 2 may become stale
  // after a publication is withdrawn. It is not an empty filtered result.
  const singleQuery = new URLSearchParams(query);
  singleQuery.set('pageSize', '100');
  singleQuery.set('page', '2');
  singleQuery.set('brandSlug', lateBrand);
  singleQuery.set('includeDescendants', 'false');
  singleQuery.append('filter', 'm2_scale_current:gte:15');
  singleQuery.append('filter', 'm2_scale_current:lte:16');
  const staleSingle = await stale(singleQuery, '1', 2, products.slice(123));
  const multiQuery = new URLSearchParams(query);
  multiQuery.set('page', '20');
  const staleMulti = await stale(multiQuery, '8', 125, products.slice(119));

  // A genuinely empty query remains the original empty-state UX.
  const emptyQuery = new URLSearchParams(query);
  emptyQuery.set('q', prefix + '-definitely-no-hit');
  await open(emptyQuery);
  await expectProducts([]);
  const genuineEmpty = await page
    .getByRole('heading', { name: 'Ничего не найдено', exact: true })
    .count();
  assert.equal(genuineEmpty, 1);
  assert.equal(
    await page
      .getByRole('link', { name: 'Перейти на последнюю страницу', exact: true })
      .count(),
    0,
  );
  return {
    shownPageSize,
    submittedPageSize,
    firstCount: expectedFirst.length,
    secondCount: expectedSecond.length,
    terminalCount: products.slice(119).length,
    staleSingle,
    staleMulti,
    genuineEmpty,
  };
}

// Production-built UI in an owned loopback process. Public SSR reads the same
// anonymous Nest/PG fixture as the API assertions; no mocked API or interception.
export async function assertM2ScaleDirectoryUi(
  apiOrigin: string,
  port: number,
  category: string,
  prefix: string,
  products: string[],
  brands: string[],
  dir: string,
  consumeReads: () => Record<string, number>,
) {
  assert.equal(new URL(apiOrigin).hostname, '127.0.0.1');
  const app = fileURLToPath(
    new URL('../../../../apps/web/.next/standalone/apps/web/', import.meta.url),
  );
  await access(resolve(app, 'server.js'));
  await access(resolve(app, '.next/static'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: app,
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH,
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      NODE_ENV: 'production',
      APP_ENV: 'development',
      PUBLIC_WEB_ORIGIN: 'https://m2-catalog.invalid',
      PUBLIC_SITE_INDEXING_ENABLED: 'false',
      API_INTERNAL_URL: apiOrigin,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  });
  const exited = once(child, 'close');
  const base = `http://127.0.0.1:${port}`;
  const proof: {
    viewport: number;
    filtered: string[];
    compared: string[];
    numericCells: string[];
    commonCells: string[];
    comparisonApi: Record<string, number>;
    listing: { lcpMs: number | null; cls: number; navigation: string };
    listingApi: Record<string, number>;
    interactiveApi: Record<string, number>;
    pagination: Awaited<ReturnType<typeof assertPaginationAndObserveStale>>;
    paginationApi: Record<string, number>;
  }[] = [];
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let actualBrowser: string | undefined;
  try {
    let ready = false;
    for (let n = 0; n < 100 && child.exitCode === null; n++) {
      const r = await fetch(base + '/robots.txt', {
        signal: AbortSignal.timeout(2000),
      }).catch(() => undefined);
      if (r?.ok) {
        assert.match(await r.text(), /Disallow: \/(?:\s|$)/);
        ready = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ready, 'Owned production-built Next did not start');
    const sitemap = await fetch(base + '/sitemap.xml');
    assert.equal(sitemap.status, 200);
    assert.doesNotMatch(await sitemap.text(), /<loc>/);
    browser = await chromium.launch({ env: m2ScaleBrowserEnvironment() });
    actualBrowser = browser.version();
    await mkdir(dir, { recursive: true });
    for (const width of [360, 1280]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        reducedMotion: 'reduce',
      });
      try {
        await context.addInitScript(() => {
          type Shift = PerformanceEntry & {
            value: number;
            hadRecentInput: boolean;
          };
          let lcpMs: number | null = null,
            max = 0,
            sum = 0,
            first = 0,
            previous = 0;
          const reportPaint = (entries: PerformanceEntry[]) => {
            for (const item of entries) lcpMs = item.startTime;
          };
          const reportShifts = (entries: PerformanceEntry[]) => {
            for (const item of entries as Shift[]) {
              if (item.hadRecentInput) continue;
              if (
                !sum ||
                item.startTime - previous >= 1000 ||
                item.startTime - first >= 5000
              ) {
                first = item.startTime;
                sum = 0;
              }
              sum += item.value;
              previous = item.startTime;
              max = Math.max(max, sum);
            }
          };
          const paints = new PerformanceObserver((list) =>
            reportPaint(list.getEntries()),
          );
          paints.observe({ type: 'largest-contentful-paint', buffered: true });
          const shifts = new PerformanceObserver((list) =>
            reportShifts(list.getEntries()),
          );
          shifts.observe({ type: 'layout-shift', buffered: true });
          Object.defineProperty(window, '__m2ReadPerf', {
            value: () => {
              reportPaint(paints.takeRecords());
              reportShifts(shifts.takeRecords());
              return { lcpMs, cls: max, navigation: location.pathname };
            },
          });
        });
        consumeReads();
        const page = await context.newPage();
        const errors: string[] = [];
        const external: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('request', (req) => {
          if (new URL(req.url()).origin !== base) external.push(req.url());
        });
        const path = '/catalog/category/' + category;
        const search = new URLSearchParams({
          q: prefix,
          sort: 'name_desc',
          view: 'list',
          page: '2',
        });
        const response = await page.goto(base + path + '?' + search, {
          waitUntil: 'networkidle',
        });
        assert.equal(response?.status(), 200);
        const listing = await page.evaluate(() =>
          (
            window as unknown as {
              __m2ReadPerf: () => {
                lcpMs: number | null;
                cls: number;
                navigation: string;
              };
            }
          ).__m2ReadPerf(),
        );
        const listingApi = consumeReads();
        assert.equal(listing.navigation, path);
        assert.ok(listing.lcpMs === null || listing.lcpMs > 0);
        assert.ok(
          (listingApi['products/list'] ?? 0) > 0,
          'Product grid must read the real API',
        );
        assert.equal(
          listingApi['products/detail'] ?? 0,
          0,
          'No speculative product detail reads on arrival',
        );

        const openFilters = async () => {
          const button = page.getByRole('button', { name: /^Фильтры/ });
          if (
            (await button.isVisible()) &&
            (await button.getAttribute('aria-expanded')) === 'false'
          )
            await button.click();
          const details = page.locator('#catalog-search-options');
          if ((await details.getAttribute('open')) === null)
            await details.locator('summary').click();
        };
        await openFilters();
        const select = page.getByLabel('Бренд', { exact: true });
        assert.equal(await select.locator('option').count(), 25);
        assert.equal(
          await select.locator(`option[value="${brands[24]}"]`).count(),
          0,
        );
        const more = page.getByRole('button', { name: 'Загрузить ещё бренды' });
        await more.focus();
        await page.keyboard.press('Enter');
        await page
          .getByRole('button', { name: 'Все бренды загружены' })
          .waitFor();
        assert.equal(await select.locator('option').count(), 26);
        await select.selectOption(brands[24]!);
        await page.getByRole('button', { name: 'Найти', exact: true }).click();
        await page.waitForURL(
          (u) => u.searchParams.get('brandSlug') === brands[24],
        );
        await page.waitForLoadState('networkidle');
        const url = new URL(page.url());
        assert.equal(url.searchParams.get('q'), prefix);
        assert.equal(url.searchParams.get('sort'), 'name_desc');
        assert.equal(url.searchParams.get('view'), 'list');
        assert.equal(url.searchParams.has('page'), false);
        const found = [
          ...new Set(
            await page
              .locator('a[href^="/catalog/product/"]')
              .evaluateAll((links) =>
                links.map((a) =>
                  new URL((a as HTMLAnchorElement).href).pathname
                    .split('/')
                    .at(-1)!,
                ),
              ),
          ),
        ];
        assert.deepEqual(found, products.slice(120).reverse());
        assert.equal(
          await page.locator('link[rel="canonical"]').getAttribute('href'),
          'https://m2-catalog.invalid' + path,
        );
        assert.match(
          (await page.locator('meta[name="robots"]').getAttribute('content')) ??
            '',
          /noindex/,
        );
        assert.equal(
          await page.locator('script[type="application/ld+json"]').count(),
          0,
        );
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        await page.screenshot({
          path: resolve(dir, `late-brand-${width}.png`),
        });
        const interactiveApi = consumeReads();
        assert.equal(
          interactiveApi['products/detail'] ?? 0,
          0,
          'A filter must not open details',
        );
        const compared = found.slice(0, 4);
        for (const slug of compared) {
          const choose = page.getByRole('button', {
            name: 'Сравнить: ' + slug,
            exact: true,
          });
          await choose.click();
          assert.equal(await choose.getAttribute('aria-pressed'), 'true');
        }
        assert.equal(
          await page
            .getByRole('button', { name: 'Сравнить: ' + found[4], exact: true })
            .isDisabled(),
          true,
        );
        await page
          .getByRole('link', { name: 'К сравнению (4)', exact: true })
          .first()
          .click();
        await page.waitForURL((u) => u.pathname === '/catalog/compare');
        await page.waitForLoadState('networkidle');
        assert.deepEqual(
          new URL(page.url()).searchParams.getAll('item'),
          compared,
        );
        const shown = await page
          .locator('main a[href^="/catalog/product/"]')
          .evaluateAll((links) => [
            ...new Set(
              links.map((a) =>
                new URL((a as HTMLAnchorElement).href).pathname
                  .split('/')
                  .at(-1),
              ),
            ),
          ]);
        assert.deepEqual(shown, compared);
        const values = await page
          .getByRole('row')
          .filter({
            has: page.getByRole('rowheader', {
              name: /Fixture nominal current/,
            }),
          })
          .locator('td')
          .allTextContents();
        assert.deepEqual(
          values.map((v) => v.replace(/\s+/g, ' ')),
          ['16 A', '16 A', '32 A', '—'],
        );
        const sharedRow = page.getByRole('row').filter({
          has: page.getByRole('rowheader', {
            name: 'Fixture shared property',
            exact: true,
          }),
        });
        const common = await sharedRow.locator('td').allTextContents();
        assert.equal(common.length, 4);
        assert.equal(new Set(common).size, 1);
        assert.ok(!['', '—'].includes(common[0]!));

        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        const comparisonApi = consumeReads();
        const pagination = await assertPaginationAndObserveStale(
          page,
          base,
          path,
          prefix,
          products,
          brands[24]!,
          openFilters,
        );
        const paginationApi = consumeReads();
        assert.ok(
          (paginationApi['products/list'] ?? 0) > 0,
          'Pagination must read the real API',
        );
        assert.equal(paginationApi['products/detail'] ?? 0, 0);
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        proof.push({
          viewport: width,
          filtered: found,
          compared,
          numericCells: values,
          commonCells: common,
          comparisonApi,
          listing,
          listingApi,
          interactiveApi,
          pagination,
          paginationApi,
        });
      } finally {
        await context.close();
      }
    }
    const observations = proof.map(({ viewport, pagination }) => ({
      viewport,
      ...pagination,
    }));
    const failed = observations.flatMap((p) => {
      const wrong: string[] = [];
      if (p.shownPageSize !== '17' || p.submittedPageSize !== '17')
        wrong.push('page-size-roundtrip');
      for (const [label, stale] of [
        ['single', p.staleSingle],
        ['multi', p.staleMulti],
      ] as const) {
        if (
          stale.staleHeading !== 1 ||
          stale.falseEmptyHeading !== 0 ||
          !stale.preservesQuery ||
          !stale.recovered
        )
          wrong.push('stale-' + label);
      }
      return wrong.map((label) => p.viewport + ':' + label);
    });
    console.log('M2_PAGINATION_OBSERVED ' + JSON.stringify(observations));
    assert.deepEqual(
      failed,
      [],
      'Real pagination observations: ' + JSON.stringify(observations),
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
      const stopped = await Promise.race([
        exited.then(() => true),
        sleep(5000, false, { ref: false }),
      ]);
      if (!stopped) {
        child.kill('SIGKILL');
        const killed = await Promise.race([
          exited.then(() => true),
          sleep(5000, false, { ref: false }),
        ]);
        assert.ok(killed, 'Owned production Next process did not close');
      }
    }
  }
  // The browser observations are published only after local closure. The
  // native supervisor owns descendant and infrastructure cleanup separately.
  assert.ok(actualBrowser);
  await writeFile(
    resolve(dir, 'scale-browser.json'),
    JSON.stringify(
      {
        actualBrowser,
        fixtureProducts: 125,
        fixtureBrands: 25,
        firstSelectorBrands: 24,
        indexing: false,
        canonicalHost: 'm2-catalog.invalid',
        scope: 'loopback-synthetic',
        proof,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
}
