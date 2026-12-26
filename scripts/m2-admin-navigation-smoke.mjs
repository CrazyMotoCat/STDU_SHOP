import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Start Next on 127.0.0.1:38471 with NEXT_PUBLIC_API_BASE_URL=/fixture.
const origin = 'http://127.0.0.1:38471';
const base = origin + '/staff/catalog/';
const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  let status = 200;
  let denied = false;
  const run = {
    id: 'demo',
    uploadedAt: '2026-01-01',
    originalFilename: 'demo.csv',
    state: 'UPLOADED',
    version: 1,
    mappingVersion: 0,
  };
  const product = {
    id: 'example',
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
    const data = path.endsWith('/permissions')
      ? {
          permissions: denied
            ? []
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
          ? [run]
          : path.endsWith('/demo')
            ? run
            : path.endsWith('/rows')
              ? [
                  {
                    id: 'one',
                    sourceRowNumber: 1,
                    sheetIndex: 0,
                    sourceCells: [{ columnIndex: 0, value: 'Название' }],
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
    await link(name).click();
    assert.equal(count, 1);
    assert.equal(page.url(), start);
    assert.equal(await input.inputValue(), value);
    const popup = context.waitForEvent('page');
    await link(name).click({ modifiers: ['Control'] });
    const tab = await popup;
    await tab.waitForURL(base + target);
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
    await page.goto(base + 'references');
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
    await leave(input, 'Импорт', 'imports');
    await page.getByText('demo.csv').click();
    const column = page.getByLabel('Назначение колонки 1');
    await column.selectOption('displayName');
    await check('imports');
    await leave(column, 'Товары', 'products');
    await page.getByText('DEMO', { exact: true }).first().click();
    await page.locator('a[href="/catalog/product/example"]').waitFor();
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
      .getByText(/Вход сотрудника|нет доступа/)
      .first()
      .waitFor();
    assert.equal(await page.getByText('DEMO', { exact: true }).count(), 0);
    status = 200;
    denied = true;
    await page.reload();
    await page.getByText(/нет доступа к просмотру товаров/).waitFor();
    assert.equal(await page.getByText('Новый товар').count(), 0);
    console.log('PASS');
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(0, 600));
    throw error;
  }
} finally {
  await browser.close();
}
