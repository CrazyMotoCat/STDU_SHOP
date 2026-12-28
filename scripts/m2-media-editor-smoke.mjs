import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Start Next with NEXT_PUBLIC_API_BASE_URL=/fixture. All catalog responses are synthetic.
const origin = process.env.M2_MEDIA_ORIGIN ?? 'http://127.0.0.1:38627';
const screenshots = process.env.M2_MEDIA_SCREENSHOTS;
const first = {
  fileVersionId: '00000000-0000-4000-8000-000000000001',
  altText: 'Вид спереди',
  caption: null,
  sortOrder: 10,
  isPrimary: true,
};
const second = {
  fileVersionId: '00000000-0000-4000-8000-000000000002',
  altText: 'Маркировка и клеммы',
  caption: 'Обозначения на корпусе',
  sortOrder: 30,
  isPrimary: false,
};
const product = {
  id: '00000000-0000-4000-8000-000000000010',
  slug: 'fixture-switch',
  originalPartNumber: 'ТЕСТ-24',
  publicationState: 'DRAFT',
  version: 3,
  revisionHistory: [],
  editorRevision: {
    id: '00000000-0000-4000-8000-000000000011',
    revisionNo: 1,
    displayName: 'Выключатель 24 В',
    categoryNameSnapshot: 'Автоматика',
    brandNameSnapshot: 'Тестовый бренд',
    attributes: [],
  },
};
let items = [first, second];
let canReadFiles = true;
let conflict = false;
let mediaReads = 0;
const writes = [];
const errors = [];
const browser = await chromium.launch();

try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (!path.startsWith('/fixture/')) return route.continue();
    const reply = (data) =>
      route.fulfill({ json: { data, meta: { nextCursor: null } } });
    if (path.endsWith('/permissions')) {
      const permissions = [
        'catalog.products.read',
        'catalog.products.media.write',
        'catalog.products.submit',
      ];
      if (canReadFiles) permissions.push('files.metadata.read');
      return reply({ permissions, passwordChangeRequired: false });
    }
    if (path.endsWith('/csrf')) return reply({ token: 'fixture-only' });
    if (path.endsWith('/products')) return reply([product]);
    if (path.endsWith('/products/' + product.id)) return reply(product);
    if (path.endsWith('/products/' + product.id + '/media')) {
      if (req.method() === 'GET') {
        mediaReads++;
        return reply(items);
      }
      assert.equal(req.method(), 'PUT');
      assert.equal(req.headers()['x-csrf-token'], 'fixture-only');
      const body = req.postDataJSON();
      writes.push(body);
      if (conflict)
        return route.fulfill({
          status: 409,
          json: { code: 'VERSION_CONFLICT' },
        });
      assert.equal(body.expectedVersion, product.version);
      product.version++;
      items = body.items;
      return reply({ id: product.id, version: product.version });
    }
    throw new Error('Unexpected fixture request ' + req.method() + ' ' + path);
  });

  const button = (name) => page.getByRole('button', { name, exact: true });
  const open = async () => {
    await page.goto(origin + '/staff/catalog/products');
    await page.getByRole('button', { name: /ТЕСТ-24/ }).click();
    await page.getByRole('heading', { name: 'Выключатель 24 В' }).waitFor();
  };
  const photos = page.locator('details').filter({ hasText: 'Фото черновика' });
  const save = button('Сохранить фото в черновике');

  await open();
  await save.waitFor();
  assert.equal(await save.isEnabled(), false);
  await button('Выбрать обложкой фото 2').focus();
  await page.keyboard.press('Enter');
  await button('Переместить фото 2 выше').click();
  assert.equal(await button('Отправить на проверку').isEnabled(), false);
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await photos.scrollIntoViewIfNeeded();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    if (screenshots)
      await photos.screenshot({
        path: join(screenshots, 'draft-photos-' + width + '.png'),
      });
  }
  await save.click();
  await page
    .getByRole('status')
    .filter({ hasText: 'Обложка и порядок фото сохранены' })
    .waitFor();
  await photos
    .getByRole('listitem')
    .first()
    .getByText(second.altText)
    .waitFor();
  assert.deepEqual(writes, [
    {
      expectedVersion: 3,
      items: [
        { ...second, sortOrder: 10, isPrimary: true },
        { ...first, sortOrder: 30, isPrimary: false },
      ],
    },
  ]);
  assert.equal(await save.isEnabled(), false);

  conflict = true;
  await button('Переместить фото 2 выше').click();
  await save.click();
  await page
    .getByRole('alert')
    .filter({ hasText: 'VERSION_CONFLICT' })
    .waitFor();
  assert.match(
    await photos.getByRole('listitem').first().innerText(),
    /Вид спереди/,
  );
  assert.equal(await save.isEnabled(), false);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].expectedVersion, 4);

  items = [];
  await open();
  await photos.getByText('К черновику ещё не привязаны фото.').waitFor();
  const previousReads = mediaReads;
  canReadFiles = false;
  await open();
  assert.equal(await photos.count(), 0);
  assert.equal(mediaReads, previousReads);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: cover, order, keyboard, 409, empty state, permission guard, 360/1440 px',
  );
} finally {
  await browser.close();
}
