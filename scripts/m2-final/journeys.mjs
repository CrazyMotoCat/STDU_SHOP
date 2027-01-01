import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { WEB, API } from './catalog-fixture.mjs';
import { browserInputs } from './lab-inputs.mjs';
import { browserCloser } from './owned-process.mjs';
import {
  awaitCompareSource,
  faultCompareScript,
  isCompareDocumentScript,
  readComparisonSelection,
} from './compare-journey-source.mjs';

const homeSearch = (page) =>
  page.getByRole('searchbox', { name: 'Поиск оборудования на главной' });
const resultsNav = (page) =>
  page.getByRole('link', { name: /К результатам поиска/ });
const pageHeading = (page, name) =>
  page.getByRole('heading', { level: 1, name });
const compare = (page, item) =>
  page.getByRole('button', { name: 'Сравнить: ' + item.name, exact: true });
const summary = (page) =>
  page.getByRole('complementary', { name: 'Выбранное оборудование' });
const hrefIs = (page, path) => page.waitForURL((u) => u.pathname === path);
const exactProduct = (page, slug) =>
  page.request.get(API + '/v1/public/catalog/products/' + slug, {
    maxRedirects: 0,
  });
async function searchHome(page, query) {
  await page.goto(WEB, { waitUntil: 'domcontentloaded' });
  const field = homeSearch(page);
  await field.fill(query);
  await field.press('Enter');
  await page.waitForURL(
    (u) => u.pathname === '/catalog' && u.searchParams.get('q') === query,
  );
  await pageHeading(page, 'Инженерное оборудование').waitFor();
}
async function toggleFilters(page) {
  const button = page.getByRole('button', { name: /^Фильтры(?: \(\d+\))?$/ });
  if (
    (await button.isVisible()) &&
    (await button.getAttribute('aria-expanded')) === 'false'
  )
    await button.click();
}
async function compareTwo(page, pair) {
  await compare(page, pair.target).click();
  await summary(page).getByText('Выбрано 1 из 4').waitFor();
  await compare(page, pair.survivor).click();
  await summary(page).getByText('Выбрано 2 из 4').waitFor();
  await summary(page).getByRole('link', { name: 'Открыть сравнение' }).click();
  await hrefIs(page, '/catalog/compare');
  assert.deepEqual(new URL(page.url()).searchParams.getAll('item'), [
    pair.target.slug,
    pair.survivor.slug,
  ]);
  await pageHeading(page, 'Сравнение оборудования').waitFor();
  const current = page.getByRole('row', { name: /Номинальный ток/ }),
    frequency = page.getByRole('row', { name: /Частота/ });
  await current.waitFor();
  await frequency.waitFor();
  assert.deepEqual(await current.locator('td').allTextContents(), [
    pair.target.amps + ' А',
    pair.survivor.amps + ' А',
  ]);
  assert.deepEqual(await frequency.locator('td').allTextContents(), [
    '—',
    pair.survivor.hz + ' Гц',
  ]);
  for (const [label, expected] of [
    ['Артикул', [pair.target.sku, pair.survivor.sku]],
    ['Модификация', [pair.target.modification, pair.survivor.modification]],
  ]) {
    const row = page.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: label, exact: true }),
    });
    assert.deepEqual(await row.locator('td').allTextContents(), expected);
  }
  assert.match(await current.innerText(), /≠/);
  assert.doesNotMatch(await frequency.innerText(), /≠/);
  const control = page.getByRole('checkbox', { name: 'Только отличия' });
  await control.check();
  await frequency.waitFor({ state: 'hidden' });
  await current.waitFor();
  await control.uncheck();
  await frequency.waitFor();
}

async function journeyA(page, fixture) {
  await page.goto(WEB, { waitUntil: 'domcontentloaded' });
  const navigation = page.getByRole('navigation', {
    name: 'Основная навигация',
  });
  for (const [path, title] of [
    ['/catalog', 'Инженерное оборудование'],
    ['/panels', /Проектирование и\s+изготовление электрощитов/],
    ['/engineering', /Проектирование и\s+программирование систем управления/],
  ]) {
    await homeSearch(page).waitFor();
    await page
      .getByRole('navigation', { name: 'Быстрый переход' })
      .locator('a[href="' + path + '"]')
      .click();
    await hrefIs(page, path);
    await pageHeading(page, title).waitFor();
    await page
      .getByRole('link', { name: 'STDU SHOP — на главную', exact: true })
      .click();
    await hrefIs(page, '/');
    await pageHeading(page, /Оборудование\s+и электрощиты/).waitFor();
  }
  for (const name of ['panels', 'engineering']) {
    const mobile = page.locator('.mobile-menu-toggle');
    if (await mobile.isVisible()) await mobile.click();
    const trigger = navigation.locator('[data-menu-trigger="' + name + '"]');
    await trigger.focus();
    await trigger.press('ArrowDown');
    await navigation
      .locator('[data-menu-link="' + name + '"][data-menu-index="0"]:focus')
      .waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await navigation
      .locator('[data-menu-trigger="' + name + '"]:focus')
      .waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    if (await mobile.isVisible()) {
      await page.keyboard.press('Escape');
      await page.locator('.mobile-menu-toggle:focus').waitFor();
      assert.equal(await mobile.getAttribute('aria-expanded'), 'false');
    }
  }
  // Same tab: submit a real search from the home screen and assert the seeded
  // product is present in the returned catalogue, then use its visible return.
  const field = homeSearch(page);
  await field.fill(fixture.target.sku);
  await field.press('Enter');
  await page.waitForURL(
    (u) =>
      u.pathname === '/catalog' &&
      u.searchParams.get('q') === fixture.target.sku,
  );
  await pageHeading(page, 'Инженерное оборудование').waitFor();
  await compare(page, fixture.target).waitFor();
  await page
    .getByRole('link', { name: 'STDU SHOP — на главную', exact: true })
    .click();
  await hrefIs(page, '/');
  await pageHeading(page, /Оборудование\s+и электрощиты/).waitFor();
  return {
    destinations: 3,
    visibleReturns: 3,
    focusRestorations: 2,
    actualSearchRoundTrip: true,
  };
}
async function archive(browser, credentials, product, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  ctx.setDefaultTimeout(20000);
  ctx.setDefaultNavigationTimeout(40000);
  try {
    const page = await ctx.newPage();
    await page.goto(WEB + '/staff/catalog/products', {
      waitUntil: 'domcontentloaded',
    });
    await page
      .getByRole('textbox', { name: 'Email', exact: true })
      .fill(credentials.email);
    await page.getByLabel('Пароль', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    const field = page.getByRole('searchbox', {
      name: /Артикул, производитель/,
    });
    await field.fill(product.slug);
    const row = page
      .locator('li button')
      .filter({ has: page.getByText(product.sku, { exact: true }) });
    await row.click();
    const archive = page.getByRole('button', {
      name: 'Архивировать',
      exact: true,
    });
    const response = page.waitForResponse(
      (r) =>
        r.url() ===
          API + '/v1/staff/catalog/products/' + product.id + '/archive' &&
        r.request().method() === 'POST',
    );
    const confirmation = page.waitForEvent('dialog').then(async (d) => {
      const ok =
        d.type() === 'confirm' &&
        d.message().includes('«' + product.slug + '»');
      if (ok) await d.accept();
      else await d.dismiss();
      assert.ok(ok, 'Wrong archive confirmation target');
    });
    const [r] = await Promise.all([response, confirmation, archive.click()]);
    assert.equal(r.status(), 200);
    await page.getByText('Товар архивирован.', { exact: true }).waitFor();
  } finally {
    await ctx.close();
  }
}
// Exercise the actual click before React can run. A delayed or failed asset is
// a negative transport condition, not a substitute successful response. Only
// a fresh document opened by "Убрать" can complete the tab-state assertion.
async function reopenAndRemoveWithoutReact(
  page,
  notice,
  fixture,
  mode,
  source,
  destination,
  inspect,
) {
  const items = [fixture.target.slug, fixture.survivor.slug];
  const openLink = await awaitCompareSource(page, source, destination, items);
  const pattern = /\/_next\/static\/[^?#]+\.js(?:\?.*)?$/;
  let unblock, signalOpening, signalRemoval;
  const held = new Promise((ok) => {
    unblock = ok;
  });
  const openingScript = new Promise((ok) => {
    signalOpening = ok;
  });
  const removalScript = new Promise((ok) => {
    signalRemoval = ok;
  });
  const waitForScript = async (observed, label) => {
    let timer;
    try {
      await Promise.race([
        observed,
        new Promise((_, no) => {
          timer = setTimeout(
            () => no(Error('No actual ' + label + ' document JS request')),
            15000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  let releasing = false,
    openingScriptRequests = 0,
    removalScriptRequests = 0,
    removalDestination;
  const routeProblems = [];
  const handler = async (route) => {
    const request = route.request();
    let mainFrame = false;
    try {
      mainFrame = request.frame() === page.mainFrame();
    } catch {
      // Requests with no document frame cannot witness a destination fault.
    }
    const metadata = {
      url: request.url(),
      referer: request.headers().referer,
      resourceType: request.resourceType(),
      mainFrame,
    };
    try {
      const opening = isCompareDocumentScript(metadata, destination);
      if (!opening && !isCompareDocumentScript(metadata, removalDestination)) {
        // Never block a late catalog script or credit it as a comparison fault.
        await route.continue();
        return;
      }
      await faultCompareScript(route, mode, held, () => {
        if (releasing) return;
        if (opening) {
          openingScriptRequests++;
          signalOpening();
        } else {
          removalScriptRequests++;
          signalRemoval();
        }
      });
    } catch (e) {
      // Navigation cancels still-held old document requests. Treat an
      // earlier routing failure, or any unrelated release error, as a failure.
      if (
        !releasing ||
        !/cancel|abort|no resource|no such request|invalid interception|target.*closed/i.test(
          String(e),
        )
      )
        routeProblems.push(String(e));
    }
  };
  await page.route(pattern, handler);
  try {
    await Promise.all([
      page.waitForURL((u) => u.href === destination.href, {
        waitUntil: 'commit',
      }),
      openLink.click({ noWaitAfter: true }),
    ]);
    await notice.waitFor();
    await waitForScript(openingScript, 'opening comparison');
    assert.deepEqual(await readComparisonSelection(page), items);
    const link = notice.getByRole('link', { name: 'Убрать', exact: true });
    assert.equal(
      await link.getAttribute('data-stdu-early-compare-remove'),
      '',
      'client handler must not have hydrated',
    );
    await inspect();
    const href = await link.getAttribute('href');
    assert.ok(href);
    removalDestination = new URL(href, destination);
    const expectedRemoval = new URL(destination);
    expectedRemoval.searchParams.delete('item');
    expectedRemoval.searchParams.append('item', fixture.survivor.slug);
    assert.equal(removalDestination.href, expectedRemoval.href);
    assert.equal(
      await link.getAttribute('data-stdu-early-compare-remove'),
      '',
      'client handler must remain unhydrated at the native click',
    );
    await Promise.all([
      page.waitForURL((u) => u.href === removalDestination.href, {
        waitUntil: 'commit',
      }),
      link.click({ noWaitAfter: true }),
    ]);
    await waitForScript(removalScript, 'post-removal comparison');
    assert.deepEqual(
      await readComparisonSelection(page),
      [fixture.survivor.slug],
      'native navigation and tab selection must agree before the destination hydrates',
    );
  } finally {
    releasing = true;
    unblock();
    await page.unrouteAll({ behavior: 'wait' });
  }
  assert.deepEqual(routeProblems, []);
  assert.ok(openingScriptRequests > 0 && removalScriptRequests > 0);
  // A deliberately offline destination is not proof of normal recovery:
  // reload the real destination after lifting the failure, then continue B.
  await page.reload({ waitUntil: 'domcontentloaded' });
  return {
    mode,
    scriptRequests: openingScriptRequests + removalScriptRequests,
    openingScriptRequests,
    removalScriptRequests,
  };
}
async function assertNoScriptFallback(browser, url, fixture) {
  const noJs = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await noJs.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page
      .locator('p')
      .filter({ hasText: 'Товар недоступен · ' + fixture.target.slug })
      .getByRole('link', { name: 'Убрать' })
      .click();
    assert.deepEqual(new URL(page.url()).searchParams.getAll('item'), [
      fixture.survivor.slug,
    ]);
    await page.getByText(/Для сравнения добавьте/).waitFor();
  } finally {
    await noJs.close();
  }
}
async function journeyB(browser, page, fixture, staff, shot, repeat) {
  await searchHome(page, fixture.query);
  await compareTwo(page, fixture);
  assert.equal((await exactProduct(page, fixture.target.slug)).status(), 200);
  const tabUrl = page.url();
  await archive(browser, staff, fixture.target, page.viewportSize().width);
  assert.equal(page.url(), tabUrl);
  const missing = await exactProduct(page, fixture.target.slug),
    other = await exactProduct(page, fixture.survivor.slug);
  assert.equal(missing.status(), 404);
  assert.equal((await missing.json()).code, 'NOT_FOUND');
  assert.equal(other.status(), 200);
  assert.equal((await other.json()).data.slug, fixture.survivor.slug);
  const backLink = resultsNav(page);
  const backHref = await backLink.getAttribute('href');
  assert.ok(backHref);
  const source = new URL(backHref, tabUrl);
  assert.equal(source.origin, new URL(WEB).origin);
  assert.equal(source.pathname, '/catalog');
  assert.equal(source.searchParams.get('q'), fixture.query);
  await backLink.click();
  const notice = page
    .locator('p')
    .filter({ hasText: 'Товар недоступен · ' + fixture.target.slug });
  const early = await reopenAndRemoveWithoutReact(
    page,
    notice,
    fixture,
    repeat === 1 ? 'delayed' : 'failed',
    source,
    new URL(tabUrl),
    async () => {
      await assertNoScriptFallback(browser, page.url(), fixture);
      await shot(notice);
      await page
        .getByRole('columnheader', { name: new RegExp(fixture.survivor.name) })
        .waitFor();
      assert.equal(
        await page
          .getByRole('columnheader', { name: new RegExp(fixture.target.name) })
          .count(),
        0,
      );
    },
  );
  await page.getByText(/Для сравнения добавьте/).waitFor();
  await resultsNav(page).click();
  await summary(page).getByText('Выбрано 1 из 4').waitFor();
  await summary(page).getByRole('button', { name: 'Очистить список' }).click();
  await summary(page).waitFor({ state: 'detached' });
  assert.equal(
    await compare(page, fixture.survivor).getAttribute('aria-pressed'),
    'false',
  );
  await compareTwo(page, {
    target: fixture.replacement,
    survivor: fixture.survivor,
  });
  assert.ok(
    !new URL(page.url()).searchParams
      .getAll('item')
      .includes(fixture.target.slug),
  );
  return {
    reselected: [fixture.replacement.sku, fixture.survivor.sku],
    archivedSku: fixture.target.sku,
    remainingSku: fixture.survivor.sku,
    earlyRemovalBeforeHydration: early,
    noScriptRemoval: true,
    staffArchive: 200,
    publicAfterArchive: 404,
    survivor: 200,
    distinctContexts: true,
  };
}
async function journeyC(page, fixture, category, passport, fault, shot) {
  await searchHome(page, fixture.query);
  await page
    .locator('main a[href*="/catalog/category/' + category.slug + '"]')
    .first()
    .click();
  await pageHeading(page, category.name).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('q'), fixture.query);
  await toggleFilters(page);
  await page
    .getByText('Расширенные технические фильтры', { exact: true })
    .click();
  const region = page.getByRole('region', { name: 'Технический фильтр' });
  await region.getByRole('button', { name: 'Добавить условие' }).click();
  await region
    .getByLabel('Характеристика', { exact: true })
    .selectOption('rated_current');
  await region.getByLabel('Условие', { exact: true }).selectOption('range');
  await region.getByLabel('От', { exact: true }).fill('20');
  await region.getByLabel('До', { exact: true }).fill('150');
  await region.getByRole('button', { name: /Применить фильтры/ }).click();
  await page.waitForURL((u) => u.searchParams.getAll('filter').length === 2);
  // App Router links are asynchronous: wait for the filtered result and the
  // new table pagination, not merely for the previous click to be dispatched.
  const tableView = page
    .getByRole('navigation', { name: 'Режим отображения товаров' })
    .locator('a[href*="filter="][href*="view=table"]');
  await tableView.click();
  await page.waitForURL(
    (u) =>
      u.searchParams.get('view') === 'table' &&
      u.searchParams.getAll('filter').length === 2,
  );
  await page.locator('[aria-label="Таблица оборудования"] table').waitFor();
  await page
    .getByRole('navigation', { name: 'Режим отображения товаров' })
    .locator('a[aria-current="page"][href*="view=table"]')
    .waitFor();
  await page
    .getByRole('navigation', { name: 'Страницы каталога' })
    .locator('a[href*="view=table"][href*="page=2"]')
    .click();
  await page.waitForURL(
    (u) =>
      u.searchParams.get('page') === '2' &&
      u.searchParams.get('view') === 'table',
  );
  const before = new URL(page.url());
  assert.equal(before.searchParams.get('q'), fixture.query);
  assert.equal(before.searchParams.get('view'), 'table');
  assert.deepEqual(before.searchParams.getAll('filter'), [
    'rated_current:gte:20',
    'rated_current:lte:150',
  ]);
  await compareTwo(page, fixture);
  await page
    .getByRole('columnheader', { name: new RegExp(fixture.target.name) })
    .getByRole('link', { name: fixture.target.name, exact: true })
    .click();
  await hrefIs(page, '/catalog/product/' + fixture.target.slug);
  await pageHeading(page, fixture.target.name).waitFor();
  const identifier = page.getByRole('region', { name: 'Идентификация товара' });
  await identifier.getByText(fixture.target.sku, { exact: true }).waitFor();
  assert.equal(passport.slug, fixture.target.slug);
  assert.equal(passport.sku, fixture.target.sku);
  const doc = page
    .getByRole('list', { name: 'Опубликованные паспорта' })
    .getByRole('link')
    .filter({ hasText: passport.name });
  const href = new URL(await doc.getAttribute('href'), WEB);
  assert.equal(href.origin, API);
  assert.equal(href.pathname, passport.downloadPath);
  await shot(doc);
  const [dl] = await Promise.all([page.waitForEvent('download'), doc.click()]);
  assert.equal(dl.url(), href.href);
  const stream = await dl.createReadStream();
  const buffers = [];
  for await (const chunk of stream) buffers.push(chunk);
  const bytes = Buffer.concat(buffers);
  assert.equal(bytes.length, 475);
  const knownSource = await readFile(
    new URL('../../apps/api/test/cat03-api-http.test.ts', import.meta.url),
    'utf8',
  );
  const fixed = knownSource.match(
    /const pdf = Buffer\.from\(\s*'([A-Za-z0-9+/=]+)'/,
  );
  assert.ok(fixed);
  assert.deepEqual(bytes, Buffer.from(fixed[1], 'base64'));
  assert.equal(passport.sizeBytes, 475);
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(
    digest,
    '25ca442ea9abf316218d3b698478a10c115cb3b3c3e67e079f7dfbdcbe31c408',
  );
  assert.equal(digest, passport.sha256);
  await resultsNav(page).first().click();
  await page.waitForURL(
    (u) => u.pathname === before.pathname && u.searchParams.get('page') === '2',
  );
  const after = new URL(page.url());
  for (const k of [
    'q',
    'view',
    'page',
    'filter',
    'includeDescendants',
    'brandSlug',
    'sort',
    'pageSize',
  ])
    assert.deepEqual(
      after.searchParams.getAll(k),
      before.searchParams.getAll(k),
    );
  await compare(page, fixture.target).waitFor();
  const q = page.getByRole('searchbox', { name: 'Поиск по каталогу' });
  await q.fill('M2-absent-' + fixture.target.id);
  await q.press('Enter');
  await page.getByRole('heading', { name: 'Ничего не найдено' }).waitFor();
  await page.getByRole('link', { name: /Показать без фильтров/ }).click();
  await page.waitForURL(
    (u) => !u.searchParams.has('filter') && !u.searchParams.has('q'),
  );
  const missingSlug = 'unpublished-' + fixture.target.id;
  const absent = await exactProduct(page, missingSlug);
  assert.equal(absent.status(), 404);
  assert.equal((await absent.json()).code, 'NOT_FOUND');
  const absentPage = await page.goto(WEB + '/catalog/product/' + missingSlug, {
    waitUntil: 'domcontentloaded',
  });
  await pageHeading(page, /404.*Такой страницы пока нет/).waitFor();
  // Next can stream its not-found UI with HTTP 200 after headers; real API status above is authoritative.
  assert.ok([200, 404].includes(absentPage.status()));
  fault.arm(fixture.query);
  await searchHome(page, fixture.query);
  await page
    .getByRole('heading', { name: 'Не удалось загрузить каталог' })
    .waitFor();
  assert.equal(fault.remaining(), 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page
    .getByRole('button', { name: /^Сравнить: M2C/ })
    .first()
    .waitFor();
  assert.ok(fault.recovered());
  return {
    productId: fixture.target.id,
    revisionId: passport.revisionId,
    publicPassportId: passport.publicId,
    signatureEpoch: passport.signatureEpoch,
    signatureFingerprint: passport.signatureFingerprint,
    sku: fixture.target.sku,
    downloadBytes: bytes.length,
    downloadSha256: digest,
    page: 2,
    filters: 2,
    publicMissing: 404,
    recovery: 'one-503-then-real-200',
  };
}

export async function runJourneys({
  catalog,
  staff,
  passport,
  fault,
  report,
  beforeC,
  repeat,
  width,
  mode = 'full',
  signal,
  onCleanupUncertain,
}) {
  assert.ok(['navigation', 'full', 'cadence-c'].includes(mode));
  signal?.throwIfAborted();
  const browser = await chromium
    .launch({
      headless: true,
      env: browserInputs(),
      ...(process.env.M2_FINAL_CHROMIUM
        ? { executablePath: process.env.M2_FINAL_CHROMIUM }
        : {}),
    })
    .catch((e) => {
      onCleanupUncertain();
      throw e;
    });
  const closeBrowser = browserCloser(browser, onCleanupUncertain);
  const abort = () => {
    void closeBrowser().catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let handle;
  const evidence = [];
  const journeys =
    mode === 'navigation'
      ? ['A', 'B']
      : mode === 'cadence-c'
        ? ['C']
        : ['A', 'B', 'C'];
  const write = async (row) => {
    await handle.writeFile(JSON.stringify(row) + '\n');
    evidence.push(row);
  };
  try {
    handle = await open(report, 'wx', 0o600);
    assert.ok([1, 2].includes(repeat) && [360, 768, 1440].includes(width));
    for (const scenario of journeys) {
      signal?.throwIfAborted();
      const ctx = await browser.newContext({
        viewport: { width, height: 900 },
        acceptDownloads: true,
      });
      ctx.setDefaultTimeout(15000);
      ctx.setDefaultNavigationTimeout(40000);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('console', (msg) => {
        if (
          msg.type() === 'error' &&
          /hydrat|Minified React error #4(?:18|19|21|22|23|25)/i.test(
            msg.text(),
          )
        )
          errors.push(msg.text());
      });
      const shotFile =
        repeat === 1 && [360, 1440].includes(width) && scenario !== 'A'
          ? report.slice(0, -6) + '-' + scenario + '.png'
          : null;
      const shot = async (locator) => {
        if (shotFile) {
          await locator.scrollIntoViewIfNeeded();
          await page.screenshot({ path: shotFile, animations: 'disabled' });
        }
      };
      const start = performance.now();
      try {
        if (scenario === 'C') await beforeC?.();
        signal?.throwIfAborted();
        const value =
          scenario === 'A'
            ? await journeyA(page, catalog.b)
            : scenario === 'B'
              ? await journeyB(browser, page, catalog.b, staff, shot, repeat)
              : await journeyC(
                  page,
                  catalog.c,
                  catalog.category,
                  passport,
                  fault,
                  shot,
                );
        signal?.throwIfAborted();
        assert.deepEqual(
          errors,
          [],
          'Unexpected browser exception or hydration warning',
        );
        await write({
          scenario,
          width,
          repeat,
          ok: true,
          clientErrors: errors.length,
          browser: browser.version(),
          ms: Math.round(performance.now() - start),
          ...value,
        });
      } catch (e) {
        await write({
          scenario,
          width,
          repeat,
          ok: false,
          path: new URL(page.url()).pathname,
          error: String(e.message).slice(0, 800),
        });
        throw e;
      } finally {
        await ctx.close();
      }
    }
    assert.equal(evidence.length, journeys.length);
    return evidence;
  } finally {
    signal?.removeEventListener('abort', abort);
    try {
      await closeBrowser();
    } finally {
      await handle?.close();
    }
  }
}
