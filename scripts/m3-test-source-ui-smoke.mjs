import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Run against a local Next instance with NEXT_PUBLIC_API_BASE_URL=/fixture.
// Only synthetic fixtures below are accepted; no live supplier, API or database.
const origin = process.env.M3_SOURCE_UI_ORIGIN ?? 'http://127.0.0.1:38637';
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const output = process.env.M3_SOURCE_UI_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
const supplier = {
  id: '00000000-0000-4000-8000-000000000033',
  legalName: 'Учебный поставщик',
  state: 'ACTIVE',
};
const id = '00000000-0000-4000-8000-000000000034';
const path = '/v1/staff/ingestion';
const results = [];

async function scenario(width, writable) {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 800 : 980 },
  });
  page.setDefaultTimeout(15000);
  const permissions = ['ingestion.read', 'suppliers.read', 'ingestion.run'];
  if (writable) permissions.push('ingestion.sources.write');
  let source;
  const receipts = new Map();
  let runs = 0;
  let creations = 0;
  let replayed = 0;
  let conflict = false;
  const unexpected = [];
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/fixture/')) return route.continue();
    const where = url.pathname.slice('/fixture'.length);
    const method = req.method();
    const reply = (data, status = 200, extra = {}) =>
      route.fulfill({ status, json: { data, ...extra } });
    if (where === '/v1/staff/auth/me/permissions')
      return reply({ permissions, passwordChangeRequired: false });
    if (where === '/v1/staff/auth/csrf') return reply({ token: 'synthetic' });
    if (where === '/v1/staff/suppliers/' + supplier.id) return reply(supplier);
    if (where === '/v1/staff/suppliers')
      return reply([supplier], 200, { meta: { nextCursor: null } });
    if (where === path + '/sources' && method === 'GET')
      return reply(source ? [source] : [], 200, { nextCursor: null });
    if (where === path + '/runs' && method === 'GET')
      return reply([], 200, { nextCursor: null });
    if (where === path + '/runs' && method === 'POST') {
      runs++;
      return reply({ id: 'run-one', state: 'QUEUED' }, 201);
    }
    if (where === path + '/runs/run-one/rows') return reply([]);
    if (where === path + '/sources' && method === 'POST') {
      const key = req.headers()['idempotency-key'];
      assert.ok(key);
      if (receipts.has(key)) {
        replayed++;
        assert.deepEqual(req.postDataJSON(), receipts.get(key).body);
        return reply(receipts.get(key).source, 201);
      }
      const body = req.postDataJSON();
      assert.deepEqual(body, {
        supplierId: supplier.id,
        adapterVersion: 'fixture-json/1',
        fixtureKey: 'mixed-v1',
        maxRows: 50,
        maxAttempts: 1,
        timeoutMs: 3000,
      });
      creations++;
      source = { id, ...body, version: 1, state: 'ENABLED' };
      receipts.set(key, { body, source });
      // Ordinary lost or incomplete response after saving. Retry uses the same receipt.
      if (width === 360) return reply({ id }, 201);
      return route.abort('failed');
    }
    if (where === path + '/sources/' + id && method === 'PATCH') {
      const body = req.postDataJSON();
      assert.ok(req.headers()['idempotency-key']);
      if (conflict || body.expectedVersion !== source.version) {
        conflict = false;
        return route.fulfill({
          status: 409,
          json: { code: 'VERSION_CONFLICT' },
        });
      }
      assert.equal(body.expectedVersion, source.version);
      assert.ok(!('fixtureKey' in body) && !('supplierId' in body));
      const { expectedVersion, ...settings } = body;
      source = { ...source, ...settings, version: expectedVersion + 1 };
      return reply(source);
    }
    unexpected.push(method + ' ' + where);
    return route.fulfill({ status: 404, json: {} });
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  async function capture(name) {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
      'page overflow',
    );
    if (output) {
      // Only remove Next development chrome from screenshots, never the application UI.
      const options = {
        style: 'nextjs-portal { visibility: hidden !important; }',
      };
      await page.screenshot({
        path: join(output, name + '-' + width + '.png'),
        ...options,
      });
      await page
        .getByRole('region', { name: 'Настройки TEST-источников', exact: true })
        .screenshot({
          path: join(output, name + '-form-' + width + '.png'),
          ...options,
        });
    }
  }
  try {
    await page.goto(origin + '/staff/suppliers/ingestion');
    await page
      .getByRole('heading', { name: 'Источники', exact: true })
      .waitFor();
    if (!writable) {
      assert.equal(await button('Создать TEST-источник').count(), 0);
      assert.ok(await button('Запустить выбранный источник').isDisabled());
    } else {
      await button('Создать TEST-источник').click();
      await page.getByLabel('Активный поставщик').selectOption(supplier.id);
      assert.equal(
        await page
          .getByLabel('Активный поставщик')
          .locator('option:checked')
          .innerText(),
        supplier.legalName,
      );
      await page.getByLabel('Набор данных').selectOption('mixed-v1');
      await page
        .getByRole('group', { name: 'Новый TEST-источник' })
        .scrollIntoViewIfNeeded();
      await capture('create');
      await button('Сохранить новый источник').click();
      await button('Повторить ту же команду').waitFor();
      assert.equal(
        await page
          .getByText('TEST-источник создан. Обработка не запускалась.')
          .count(),
        0,
      );
      assert.ok(await button('Запустить выбранный источник').isDisabled());
      await button('Повторить ту же команду').click();
      await page
        .getByText('TEST-источник создан. Обработка не запускалась.')
        .waitFor();
      assert.equal(creations, 1);
      assert.equal(replayed, 1);
      assert.equal(runs, 0);
      await button('Настроить выбранный источник').click();
      assert.ok(await button('Запустить выбранный источник').isDisabled());
      await page
        .getByText('Поставщик: ' + supplier.legalName, { exact: true })
        .waitFor();
      const identifier = page.getByText('Идентификатор поставщика', {
        exact: true,
      });
      await identifier.click();
      assert.equal(
        await page.locator('details[open] code').innerText(),
        supplier.id,
      );
      await identifier.click();
      await page.getByLabel('Максимум строк').fill('42');
      await page
        .getByRole('group', { name: 'Изменение лимитов' })
        .scrollIntoViewIfNeeded();
      await capture('edit');
      source = { ...source, version: source.version + 1, maxRows: 81 };
      conflict = true;
      await button('Сохранить лимиты').click();
      await page.getByText(/Состояние изменилось. Список обновлён/).waitFor();
      assert.equal(source.maxRows, 81);
      assert.ok(await button('Запустить выбранный источник').isDisabled());
      await page
        .getByRole('button', { name: /mixed-v1 · ENABLED.*версия 2/ })
        .click();
      await button('Настроить выбранный источник').click();
      assert.ok(await button('Запустить выбранный источник').isDisabled());
      assert.equal(await page.getByLabel('Максимум строк').inputValue(), '81');
      await page.getByLabel('Максимум строк').fill('42');
      await button('Сохранить лимиты').click();
      await button('Отключить выбранный источник').waitFor();
      assert.equal(source.maxRows, 42);
      assert.equal(source.version, 3);
      assert.equal(runs, 0);
      await button('Отключить выбранный источник').click();
      await button('Включить выбранный источник').waitFor();
      assert.ok(await button('Запустить выбранный источник').isDisabled());
      await button('Включить выбранный источник').click();
      await button('Отключить выбранный источник').waitFor();
      assert.equal(runs, 0);
      await button('Создать TEST-источник').click();
      assert.ok(await button('Запустить выбранный источник').isDisabled());
      await button('Отмена').click();
      assert.ok(await button('Запустить выбранный источник').isEnabled());
      await button('Запустить выбранный источник').click();
      await page.getByText(/Запуск поставлен в очередь/).waitFor();
      assert.equal(runs, 1);
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(pageErrors, []);
    results.push({ width, writable, creations, replayed, manualRuns: runs });
  } finally {
    await page.close();
  }
}

try {
  await scenario(1440, true);
  await scenario(360, true);
  await scenario(1440, false);
  console.log('PASS synthetic TEST source UI:', JSON.stringify(results));
} finally {
  await browser.close();
}
