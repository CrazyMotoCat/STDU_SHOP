import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Start Next on 127.0.0.1:38471 with NEXT_PUBLIC_API_BASE_URL=/fixture.
const origin = 'http://127.0.0.1:38471';
const base = origin + '/staff/catalog/';
const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  let status = 200;
  let denied = false;
  let readOnly = false;
  const run = {
    id: 'demo',
    uploadedAt: '2026-01-01',
    originalFilename: 'demo.csv',
    state: 'SOURCE_READY',
    sourceSha256: 'a1'.repeat(32),
    version: 1,
    mappingVersion: 0,
  };
  const workbook = {
    ...run,
    id: 'book',
    originalFilename: 'demo.xlsx',
    mappingVersion: 1,
    state: 'PREVIEW_PARTIAL',
  };
  let noReferences = false;
  const product = {
    id: 'example',
    revisionHistory: [],
    slug: 'example',
    publicationState: 'PUBLISHED',
    originalPartNumber: 'DEMO',
    publishedRevision: { displayName: 'Образец', attributes: [] },
  };
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (!path.startsWith('/fixture/')) return route.continue();
    if (path.endsWith('/history'))
      return route.fulfill({
        json: {
          data: [
            {
              id: 'review',
              action: 'HOLD',
              outcome: 'HELD',
              createdAt: '2026-01-02',
              mappingVersion: 1,
            },
          ],
          meta: { nextCursor: null },
        },
      });
    const data = path.endsWith('/book')
      ? workbook
      : path.endsWith('/permissions')
        ? {
            permissions: noReferences
              ? ['catalog.products.read', 'catalog.products.write']
              : denied
                ? []
                : readOnly
                  ? ['catalog.products.read', 'catalog.references.read']
                  : [
                      'catalog.products.read',
                      'catalog.products.write',
                      'catalog.references.read',
                      'catalog.categories.write',
                    ],
            passwordChangeRequired: false,
          }
        : path.endsWith('/csrf')
          ? { token: 'fixture' }
          : path.endsWith('/imports')
            ? [run, workbook]
            : path.endsWith('/demo')
              ? run
              : path.endsWith('/rows')
                ? [
                    {
                      id: 'one',
                      candidateState: 'HEADER',
                      sheetName: path.includes('/book/') ? 'Лист 1' : null,
                      sourceRowNumber: 1,
                      sheetIndex: 0,
                      sourceCells: [{ columnIndex: 0, value: 'Название' }],
                      normalizedCandidate: null,
                      version: 1,
                    },
                    {
                      id: 'bad',
                      version: 2,
                      sheetIndex: 0,
                      sourceRowNumber: 2,
                      sheetName: path.includes('/book/') ? 'Лист 1' : null,
                      sourceCells: [{ columnIndex: 0, value: '' }],
                      candidateState: 'INVALID',
                      validationIssues: [
                        { field: 'displayName', code: 'REQUIRED' },
                      ],
                      normalizedCandidate: null,
                    },
                  ]
                : path.endsWith('/products')
                  ? [product]
                  : path.endsWith('/example')
                    ? product
                    : [];
    return route.fulfill({
      status,
      json: { data, meta: { nextCursor: null } },
    });
  });
  let accept = false,
    count = 0;
  page.on('dialog', async (dialog) => {
    count++;
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  const nav = page.getByRole('navigation', { name: 'Разделы каталога' });
  const link = (name) => nav.getByRole('link', { name, exact: true });
  async function check(section) {
    await nav.locator('[aria-current=page]').waitFor();
    assert.equal(page.url(), base + section);
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      console.log(section, width, overflow);
      if (process.env.M2_SCREENSHOTS)
        await page.screenshot({
          style: 'nextjs-portal {display:none!important}',
          fullPage: true,
          path:
            process.env.M2_SCREENSHOTS + '/' + section + '-' + width + '.png',
        });
      assert.equal(overflow, 0);
    }
  }
  async function leave(input, name, target) {
    const value = await input.inputValue();
    assert.ok(value);
    count = 0;
    accept = false;
    const start = page.url();
    const reloadPrompt = page.waitForEvent('dialog');
    await page.evaluate(() => location.reload());
    assert.equal((await reloadPrompt).type(), 'beforeunload');
    assert.equal(await input.inputValue(), value);
    count = 0;
    const prompt = page.waitForEvent('dialog');
    await link(name).click({ noWaitAfter: true });
    assert.equal((await prompt).type(), 'beforeunload');
    assert.equal(count, 1);
    assert.equal(page.url(), start);
    assert.equal(await input.inputValue(), value);
    const popup = context.waitForEvent('page');
    await link(name).click({ modifiers: ['Control'] });
    const tab = await popup;
    await tab.waitForURL(base + target);
    await tab.getByRole('navigation', { name: 'Разделы каталога' }).waitFor();
    await tab.close();
    await page.bringToFront();
    assert.equal(await input.inputValue(), value);
    assert.equal(count, 1);
    accept = true;
    await link(name).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(base + target);
    assert.equal(count, 2);
  }
  try {
    // Warm lazy Next dev routes before testing browser unload dialogs.
    for (const section of ['products', 'imports', 'references']) {
      await page.goto(base + section);
      await page.getByText('Выйти', { exact: true }).waitFor();
    }
    await page.getByText('Новая запись', { exact: true }).click();
    const input = page
      .locator('form input:not([type=hidden]):not([type=checkbox])')
      .first();
    await input.fill('Demo');
    await check('references');
    await leave(input, 'Товары', 'products');
    await page.getByText('Новый товар', { exact: true }).first().click();
    await input.fill('Demo');
    await check('products');
    for (const code of [401, 403]) {
      status = code;
      await page.getByText('Обновить список').click();
      await page
        .getByRole('alert')
        .filter({ hasText: 'HTTP ' + code })
        .waitFor();
      assert.equal(
        await page.getByText('Войдите повторно в новой вкладке').count(),
        code === 401 ? 1 : 0,
      );
      assert.equal(await input.inputValue(), 'Demo');
    }
    status = 200;
    await leave(input, 'Импорт', 'imports');
    await page.getByText('demo.csv').click();
    const column = page.getByLabel('Назначение колонки 1');
    await page.getByText(/REQUIRED/).waitFor();
    await page.getByText('demo.xlsx').click();
    await page.getByText('Лист 1 · Лист 1').waitFor();
    await page.getByText(/REQUIRED/).waitFor();
    assert.equal(await page.getByText('Создать DRAFT').count(), 0);
    await page.getByText('История решений').last().click();
    await page.getByText(/HOLD → HELD/).waitFor();
    await column.selectOption('displayName');
    assert.ok(await page.getByText('Проверить строки').isDisabled());
    assert.equal(await page.getByText('Отклонить строку').count(), 0);
    await page.getByText('demo.csv').click();
    await page.getByText('Лист 1 · CSV').waitFor();
    await column.selectOption('displayName');
    await check('imports');
    await leave(column, 'Товары', 'products');
    await page.getByText('DEMO', { exact: true }).first().click();
    const card = page.locator('a[href="/catalog/product/example"]');
    await context.route(origin + '/catalog/product/example', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Образец</h1>' }),
    );
    const opened = context.waitForEvent('page');
    await card.click();
    const publicPage = await opened;
    await publicPage.waitForURL(origin + '/catalog/product/example');
    await publicPage.close();
    for (const section of ['imports', 'products', 'references']) {
      await page.goto(base + section);
      await nav.locator('[aria-current=page]').waitFor();
      for (
        let i = 0;
        i < 6 && !(await nav.locator('a:focus-visible').count());
        i++
      )
        await page.keyboard.press('Tab');
      assert.ok(await nav.locator('a:focus-visible').count());
    }
    status = 401;
    await link('Товары').click();
    await page.getByText('Вход сотрудника').waitFor();
    status = 403;
    await page.reload();
    await page
      .getByText(/нет доступа к разделу/)
      .first()
      .waitFor();
    assert.equal(await page.getByText('Вход сотрудника').count(), 0);
    assert.equal(await page.getByText('DEMO', { exact: true }).count(), 0);
    status = 200;
    denied = true;
    await page.reload();
    await page.getByText(/нет доступа к просмотру товаров/).waitFor();
    assert.equal(await page.getByText('Новый товар').count(), 0);
    denied = false;
    readOnly = true;
    for (const section of ['products', 'references', 'imports']) {
      await page.goto(base + section);
      await page.getByText('Выйти', { exact: true }).waitFor();
      assert.equal(
        await page.getByText(/Новый товар|Новая запись|Новый источник/).count(),
        0,
      );
    }
    await page.getByText('demo.csv').click();
    assert.ok(await column.isDisabled());
    noReferences = true;
    await page.reload();
    await page.getByText('demo.xlsx').click();
    assert.ok(await column.isDisabled());
    assert.ok(await page.getByText('Проверить строки').isDisabled());
    assert.equal(await page.getByText('Отклонить строку').count(), 0);
    console.log('PASS');
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(0, 600));
    throw error;
  }
} finally {
  await browser.close();
}
