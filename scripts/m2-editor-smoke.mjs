import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Local UI fixture only. No requests reach a catalog service.
const origin = 'http://127.0.0.1:38471';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
page.setDefaultTimeout(7500);
const refs = { categories: [], brands: [], attributes: [] };
const products = [];
const writes = [];
const permissions = [
  'products.read',
  'products.write',
  'products.submit',
  'products.publish',
  'products.archive',
  'references.read',
  'brands.write',
  'categories.write',
  'attributes.write',
].map((key) => 'catalog.' + key);
function fixture(path, method, body) {
  if (path.endsWith('/permissions'))
    return { permissions, passwordChangeRequired: false };
  if (path.endsWith('/csrf')) return { token: 'fixture' };
  const [kind, id, action] = path.split('/catalog/')[1].split('/');
  const list = refs[kind] ?? products;
  if (method === 'GET') return id ? list.find((x) => x.id === id) : list;
  writes.push({ path, body });
  if (kind !== 'products') {
    const item = {
      id: kind + (list.length + 1),
      version: 1,
      state: 'ACTIVE',
      ...body,
    };
    list.push(item);
    return item;
  }
  let product = list.find((x) => x.id === id);
  if (!id) {
    product = {
      id: 'p' + (list.length + 1),
      version: 0,
      publicationState: 'DRAFT',
      revisionHistory: [],
      slug: body.slug,
      originalPartNumber: body.originalPartNumber,
      manufacturerName: body.manufacturerName,
      modification: body.modification,
    };
    list.push(product);
  } else assert.equal(body.expectedVersion, product.version);
  product.version++;
  const pending = product.pendingRevision;
  if (action === 'archive') {
    product.publishedRevision = null;
    product.publicationState = 'ARCHIVED';
  } else if (action === 'submit') {
    product.pendingRevision = product.editorRevision;
    Object.assign(product.pendingRevision, {
      state: 'PENDING_REVIEW',
      submittedAt: '2026-01-03T00:00:00Z',
    });
    product.editorRevision = null;
    if (!product.publishedRevision) product.publicationState = 'PENDING_REVIEW';
  } else if (action === 'review') {
    assert.equal(body.revisionId, pending.id);
    product.pendingRevision = null;
    if (body.decision === 'PUBLISH') {
      pending.state = 'PUBLISHED';
      product.publishedRevision = pending;
      product.publicationState = 'PUBLISHED';
    } else {
      assert.equal(body.decision, 'RETURN_FOR_CHANGES');
      pending.state = 'RETURNED';
      pending.decisionReason = body.reason;
      product.publicationState = 'DRAFT';
    }
  } else {
    const base = product.revisionHistory[0];
    if (id) assert.equal(body.baseRevisionId, base.id);
    const revision = {
      id: 'rev' + product.id + product.version,
      state: 'DRAFT',
      revisionNo: product.revisionHistory.length + 1,
      createdAt: new Date().toISOString(),
      createdByUserId: 'staff-demo',
      displayName: body.displayName,
      summary: body.summary,
      description: body.description,
      categoryId: body.categoryId,
      categoryNameSnapshot: refs.categories[1].name,
      brandId: body.brandId ?? base?.brandId,
      brandNameSnapshot: refs.brands[0].name,
      manufacturerNameSnapshot: product.manufacturerName,
      originalPartNumberSnapshot: product.originalPartNumber,
      modificationSnapshot: product.modification,
      attributes:
        body.attributes?.map((a) => ({
          attributeCode: refs.attributes[0].code,
          label: refs.attributes[0].label,
          unitLabel: refs.attributes[0].unitLabel,
          value: a.value,
        })) ?? base.attributes,
    };
    product.editorRevision = revision;
    product.revisionHistory.unshift(revision);
  }
  return { id: product.id, version: product.version };
}
await page.route('**/*', (route) => {
  const req = route.request(),
    url = new URL(req.url());
  if (url.origin !== origin) return route.abort();
  if (!url.pathname.startsWith('/fixture/')) return route.continue();
  const data = fixture(url.pathname, req.method(), req.postDataJSON());
  return route.fulfill({ json: { data, meta: { nextCursor: null } } });
});
const button = (name) => page.getByRole('button', { name, exact: true });
const field = (name) => page.locator('form [name="' + name + '"]');
const click = async (name) => button(name).click();
const fill = async (name, value) => field(name).fill(value);
const shots = async (section) => {
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 940 });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
      0,
    );
    if (process.env.M2_SCREENSHOTS)
      await page.screenshot({
        style: 'nextjs-portal {display:none!important}',
        fullPage: true,
        path: process.env.M2_SCREENSHOTS + '/' + section + '-' + width + '.png',
      });
  }
};
async function reference(name, slug, setup) {
  await click('Новая запись');
  await page.getByLabel('Название', { exact: true }).fill(name);
  await page.getByLabel(/^(URL-идентификатор|Код$)/).fill(slug);
  if (setup) await setup();
  await click('Создать');
  await page.getByText('Запись сохранена.').waitFor();
  await button('Архивировать').waitFor();
}
try {
  await page.goto(origin + '/staff/catalog/references');
  await click('Бренды');
  await reference('Тест Электро', 'test-electro');
  await click('Категории');
  await reference('Автоматика', 'automation');
  await reference('Реле контроля', 'relays', () =>
    page.getByLabel('Родительская категория').selectOption('categories1'),
  );
  assert.equal(refs.categories[1].parentId, 'categories1');
  await click('Характеристики');
  await page
    .getByRole('combobox', { name: 'Категория' })
    .selectOption('categories2');
  await reference('Напряжение питания', 'voltage', async () => {
    await page
      .getByRole('combobox', { name: 'Тип значения' })
      .selectOption('INTEGER');
    await page.getByLabel('Код единицы').fill('v');
    await page.getByLabel('Обозначение единицы').fill('В');
  });
  assert.equal(refs.attributes[0].unitLabel, 'В');
  await shots('attribute');
  await page.getByRole('link', { name: 'Товары' }).click();
  await click('Новый товар');
  await field('categoryId').selectOption('categories2');
  const volts = page.getByLabel('Напряжение питания, В');
  await volts.fill('24');
  await click('Создать черновик');
  assert.equal(products.length, 0);
  assert.equal(
    await field('slug').evaluate((el) => el.validity.valueMissing),
    true,
  );
  await fill('slug', 'relay-24');
  await fill('displayName', 'Реле контроля напряжения');
  await field('brandId').selectOption('brands1');
  await fill('manufacturerName', 'Тест Электро');
  await fill('originalPartNumber', 'TEST-24');
  await fill('modification', '24 В');
  await fill('summary', 'Для установки на DIN-рейку');
  await shots('editor');
  await click('Создать черновик');
  await click('Отправить на проверку');
  assert.ok(await button('Вернуть на исправление').isDisabled());
  await page.getByLabel('Причина возврата').fill('Уточните описание');
  await click('Вернуть на исправление');
  await page.getByText(/Замечание проверяющего/).waitFor();
  assert.ok(await field('originalPartNumber').isDisabled());
  await fill('description', 'Модуль контроля напряжения для шкафа автоматики');
  await click('Сохранить изменения');
  await click('Отправить на проверку');
  await click('Опубликовать редакцию 2');
  const live = page.getByRole('link', { name: 'Публичная карточка' });
  assert.equal(await live.getAttribute('href'), '/catalog/product/relay-24');
  await page.getByText('Редактировать опубликованный товар').click();
  await fill('summary', 'Монтаж на рейку 35 мм');
  await click('Сохранить изменения');
  await page.getByText(/На витрине остаётся редакция 2/).waitFor();
  await click('Отправить на проверку');
  await button('Опубликовать редакцию 3').waitFor();
  assert.equal(
    products[0].publishedRevision.summary,
    'Для установки на DIN-рейку',
  );
  await shots('review');
  await click('Опубликовать редакцию 3');
  await page.getByText('Редактировать опубликованный товар').waitFor();
  await click('Создать на основе');
  for (const key of ['slug', 'originalPartNumber', 'modification'])
    assert.equal(await field(key).inputValue(), '');
  assert.equal(await volts.inputValue(), '24');
  await fill('slug', 'relay-48');
  await fill('originalPartNumber', 'TEST-48');
  await fill('modification', '48 В');
  await volts.fill('48');
  await shots('copy');
  await click('Создать черновик');
  await button('Отправить на проверку').waitFor();
  const payload = writes.at(-1).body;
  assert.deepEqual(Object.keys(payload).sort(), [
    'attributes',
    'brandId',
    'categoryId',
    'description',
    'displayName',
    'manufacturerName',
    'modification',
    'originalPartNumber',
    'slug',
    'summary',
  ]);
  assert.deepEqual(payload.attributes, [
    { attributeDefinitionId: 'attributes1', valueType: 'INTEGER', value: 48 },
  ]);
  assert.equal(payload.originalPartNumber, 'TEST-48');
  assert.equal(products[1].publicationState, 'DRAFT');
  await page.getByText('TEST-24', { exact: true }).click();
  await live.waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await click('Архивировать');
  await page.getByText('Товар архивирован.').waitFor();
  assert.equal(await live.count(), 0);
  assert.equal(products[0].publicationState, 'ARCHIVED');
  console.log('PASS', writes.length, 'fixture writes');
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(-900));
  throw error;
} finally {
  await browser.close();
}
