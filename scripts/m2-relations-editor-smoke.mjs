import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { m23CleanDirectEnv } from '../apps/api/scripts/m23-acceptance-stand.mjs';
import { browserCloser } from './m2-final/owned-process.mjs';

// Browser proof against the actual staff workspace with a synthetic route
// fixture. No catalog service, real user, publication or external request.
// Start the web app with NEXT_PUBLIC_API_BASE_URL=/fixture and use a local port.
const origin = new URL(
  process.env.M2_RELATIONS_ORIGIN ?? 'http://127.0.0.1:38628',
);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.pathname, '/');
assert.equal(
  origin.username + origin.password + origin.search + origin.hash,
  '',
);
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const targetId = uuid(3);
const sourceId = uuid(1);
const targetOld = uuid(103);
const targetNew = uuid(203);
const staffRights = [
  'catalog.products.read',
  'catalog.products.relations.write',
  'catalog.products.submit',
];
const row = (revision = targetOld, type = 'ACCESSORY', order = 0) => ({
  targetProductId: targetId,
  targetRevisionId: revision,
  relationType: type,
  sortOrder: order,
});
function product(n, state = 'PUBLISHED') {
  return {
    id: uuid(n),
    slug: `synthetic-${n}`,
    publicationState: state,
    brandId: null,
    manufacturerName: 'Synthetic',
    originalPartNumber: `SYN-${n}`,
    modification: null,
    publishedRevisionId: state === 'PUBLISHED' ? uuid(100 + n) : null,
    pendingRevisionId: null,
    currentDraftRevisionId: null,
    version: 1,
  };
}
function revision(id, state, revNo) {
  return {
    id,
    state,
    revisionNo: revNo,
    displayName: 'Синтетический исходный товар',
    categoryNameSnapshot: 'Тестовая категория',
    brandNameSnapshot: null,
    manufacturerNameSnapshot: 'Synthetic',
    originalPartNumberSnapshot: 'SYN-1',
    summary: null,
    description: null,
    createdAt: '2026-01-01T00:00:00Z',
    createdByUserId: uuid(20),
    attributes: [],
  };
}
function fixture(options = {}) {
  const published = revision(uuid(101), 'PUBLISHED', 1);
  const draft = revision(uuid(2), 'DRAFT', 2);
  const source = {
    ...product(1),
    version: 7,
    currentDraftRevisionId: draft.id,
    editorRevision: draft,
    publishedRevision: published,
    pendingRevision: null,
    revisionHistory: [draft, published],
  };
  if (options.noDraft) {
    source.editorRevision = null;
    source.currentDraftRevisionId = null;
    source.revisionHistory = [revision(uuid(6), 'RETURNED', 2), published];
  }
  const state = {
    source,
    targets: [source, product(3), product(4, 'ARCHIVED'), product(5, 'DRAFT')],
    items: [],
    actor: uuid(20),
    token: 'staff-fixture-a',
    permissions: options.permissions ?? staffRights,
    passwordChangeRequired: options.temporary ?? false,
    mode: 'normal',
    denyInitial: options.denyInitial ?? false,
    details: 0,
    reads: 0,
    writes: [],
    unexpected: [],
    readbackFail: false,
  };
  if (options.race) {
    state.authGate = Promise.withResolvers();
    state.commandGate = Promise.withResolvers();
    state.legacyStarted = Promise.withResolvers();
  }
  state.switchActor = () => {
    state.actor = uuid(21);
    state.token = 'staff-fixture-b';
  };
  state.republish = () => {
    state.targets[1] = { ...state.targets[1], publishedRevisionId: targetNew };
  };
  return state;
}
const browser = await chromium.launch({ env: m23CleanDirectEnv() });
const results = [];
async function scenario(name, options, action) {
  const state = fixture(options);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin.origin) return route.abort();
    if (!url.pathname.startsWith('/fixture/')) {
      if (
        !['GET', 'HEAD'].includes(req.method()) ||
        /^\/v[12](?:\/|$)/.test(url.pathname)
      ) {
        state.unexpected.push(req.method() + ' ' + url.pathname);
        return route.abort();
      }
      return route.continue();
    }
    const path = url.pathname.slice('/fixture'.length);
    const reply = (data) =>
      route.fulfill({ json: { data, meta: { nextCursor: null } } });
    const fail = (status, code) => route.fulfill({ status, json: { code } });
    if (path.endsWith('/me/permissions'))
      return reply({
        permissions: state.permissions,
        passwordChangeRequired: state.passwordChangeRequired,
      });
    if (path.endsWith('/me') && state.authGate) {
      await state.authGate.promise;
      return fail(403, 'FORBIDDEN');
    }
    if (path.endsWith('/me'))
      return state.denyInitial
        ? fail(403, 'FORBIDDEN')
        : reply({
            id: state.actor,
            state: 'ACTIVE',
            passwordChangeRequired: state.passwordChangeRequired,
          });
    if (path.endsWith('/csrf'))
      return reply({ context: 'STAFF', token: state.token });
    if (path.endsWith('/products')) return reply(state.targets);
    if (path.endsWith('/products/' + sourceId)) {
      state.details++;
      if (state.readbackFail) {
        state.readbackFail = false;
        return fail(400, 'READBACK_FIXTURE_FAILURE');
      }
      return reply(state.source);
    }
    if (
      path.endsWith('/products/' + sourceId + '/submit') &&
      state.commandGate
    ) {
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers()['x-csrf-token'], state.token);
      assert.deepEqual(req.postDataJSON(), {
        expectedVersion: state.source.version,
      });
      state.legacyStarted.resolve();
      await state.commandGate.promise;
      return reply({ id: sourceId, version: state.source.version + 1 });
    }
    if (path.endsWith('/products/' + sourceId + '/relations')) {
      if (req.method() === 'GET') {
        state.reads++;
        return reply(state.items);
      }
      assert.equal(req.method(), 'PUT');
      assert.equal(req.headers()['x-csrf-token'], state.token);
      const body = req.postDataJSON();
      state.writes.push(body);
      assert.deepEqual(Object.keys(body).sort(), [
        'expectedVersion',
        'relations',
      ]);
      assert.equal(body.expectedVersion, state.source.version);
      for (const relation of body.relations) {
        assert.deepEqual(Object.keys(relation).sort(), [
          'relationType',
          'sortOrder',
          'targetProductId',
          'targetRevisionId',
        ]);
        assert.equal(relation.targetProductId, targetId);
        assert.ok(
          ['ACCESSORY', 'COMPATIBLE_EQUIPMENT'].includes(relation.relationType),
        );
      }
      if (state.mode === 'conflict') return fail(409, 'REFERENCE_IN_USE');
      for (const relation of body.relations)
        assert.equal(
          relation.targetRevisionId,
          state.targets[1].publishedRevisionId,
        );
      state.items = body.relations;
      state.source.version++;
      const updated = revision(
        uuid(300 + state.source.version),
        'DRAFT',
        state.source.version,
      );
      state.source.editorRevision = updated;
      state.source.currentDraftRevisionId = updated.id;
      state.source.revisionHistory = [updated, ...state.source.revisionHistory];
      if (state.mode === 'unknown')
        return fail(503, 'SYNTHETIC_UNKNOWN_RECEIPT');
      if (state.mode === 'readback400') state.readbackFail = true;
      if (state.mode === 'switchAfter') state.switchActor();
      return reply({ id: sourceId, version: state.source.version });
    }
    state.unexpected.push(req.method() + ' ' + path);
    return fail(500, 'UNEXPECTED_FIXTURE_ROUTE');
  });
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const relationPanel = () =>
    page.locator('details').filter({
      has: page.getByText('Аксессуары и совместимое оборудование черновика', {
        exact: true,
      }),
    });
  const save = () => btn('Сохранить связи в черновике');
  const select = () => page.getByLabel('Опубликованный товар и редакция');
  const choose = async (targetRevision, type = 'ACCESSORY') => {
    await select().selectOption(targetId + ':' + targetRevision);
    await page.getByLabel('Тип ручной связи').selectOption(type);
  };
  const add = async (targetRevision, type) => {
    await choose(targetRevision, type);
    await btn('Добавить связь').click();
  };
  const open = async () => {
    await page.goto(origin.origin + '/staff/catalog/products');
    await page.getByRole('button', { name: /SYN-1/ }).click();
  };
  const ready = async () => {
    await open();
    await save().waitFor();
  };
  const discardLatest = async () => {
    await btn('Обновить карточку').click();
    const discard = btn('Сбросить правки и открыть актуальную редакцию');
    await discard.waitFor();
    page.once('dialog', (dialog) => dialog.accept());
    await discard.click();
    await save().waitFor();
  };
  try {
    await action({
      page,
      state,
      btn,
      relationPanel,
      save,
      select,
      choose,
      add,
      open,
      ready,
      discardLatest,
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(state.unexpected, []);
    results.push({ name, writes: state.writes.length, reads: state.reads });
  } finally {
    state.authGate?.resolve();
    state.commandGate?.resolve();
    await page.close();
  }
}
try {
  await scenario(
    'manual exact pin, no publication, stale 409 preserve and explicit reselect',
    {},
    async ({
      page,
      state,
      btn,
      relationPanel,
      save,
      select,
      choose,
      add,
      ready,
      discardLatest,
    }) => {
      await ready();
      assert.equal(await save().isEnabled(), false);
      assert.deepEqual(
        await select()
          .locator('option')
          .evaluateAll((options) => options.map((x) => x.value)),
        ['', targetId + ':' + targetOld],
      );
      await choose(targetOld);
      assert.equal(await btn('Отправить на проверку').isEnabled(), false);
      await btn('Добавить связь').click();
      assert.equal(await save().isEnabled(), true);
      await save().click();
      await page
        .getByText('Ручные связи сохранены в черновике.', { exact: true })
        .waitFor();
      await save().waitFor();
      assert.deepEqual(state.writes, [
        { expectedVersion: 7, relations: [row()] },
      ]);
      await choose(targetOld);
      assert.equal(await btn('Добавить связь').isEnabled(), false);
      await page
        .getByLabel('Тип ручной связи')
        .selectOption('COMPATIBLE_EQUIPMENT');
      await btn('Добавить связь').click();
      state.republish();
      state.mode = 'conflict';
      await save().click();
      await page
        .getByText(/Конфликт версий или состояния\. Ваш ввод сохранён/)
        .waitFor();
      assert.equal(await relationPanel().locator('ol li').count(), 2);
      assert.equal(await save().isEnabled(), false);
      assert.deepEqual(state.writes[1], {
        expectedVersion: 8,
        relations: [row(), row(targetOld, 'COMPATIBLE_EQUIPMENT', 1)],
      });
      await discardLatest();
      await page
        .getByText(/Целевая редакция больше не является текущей/)
        .waitFor();
      assert.equal(await relationPanel().locator('ol li').count(), 1);
      assert.equal(await save().isEnabled(), false);
      await btn('Удалить связь 1').click();
      await add(targetNew, 'COMPATIBLE_EQUIPMENT');
      state.mode = 'normal';
      await save().click();
      await page
        .getByText('Ручные связи сохранены в черновике.', { exact: true })
        .waitFor();
      await save().waitFor();
      assert.deepEqual(state.writes[2], {
        expectedVersion: 8,
        relations: [row(targetNew, 'COMPATIBLE_EQUIPMENT')],
      });
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        0,
      );
    },
  );
  await scenario(
    'current target choice is not automatically retargeted on refresh',
    {},
    async ({ state, btn, save, select, choose, ready }) => {
      await ready();
      await choose(targetOld);
      state.republish();
      await btn('Обновить список целевых товаров').click();
      await select()
        .locator('option')
        .filter({ hasText: 'Выбранная редакция больше не доступна' })
        .waitFor({ state: 'attached' });
      assert.equal(await select().inputValue(), targetId + ':' + targetOld);
      assert.equal(await btn('Добавить связь').isEnabled(), false);
      assert.equal(await save().isEnabled(), false);
      assert.equal(state.writes.length, 0);
    },
  );
  for (const mode of ['unknown', 'readback400'])
    await scenario(
      'no replay after ' + mode,
      {},
      async ({
        page,
        state,
        save,
        add,
        ready,
        discardLatest,
        relationPanel,
      }) => {
        await ready();
        await add(targetOld);
        state.mode = mode;
        await save().click();
        await page
          .getByText(/Конфликт версий или состояния\. Ваш ввод сохранён/)
          .waitFor();
        assert.equal(await save().isEnabled(), false);
        assert.equal(await relationPanel().locator('ol li').count(), 1);
        assert.equal(state.writes.length, 1);
        if (mode === 'readback400')
          await page
            .getByText('Ручные связи сохранены в черновике.', { exact: true })
            .waitFor();
        state.mode = 'normal';
        await discardLatest();
        assert.equal(await relationPanel().locator('ol li').count(), 1);
        assert.equal(await save().isEnabled(), false);
        assert.equal(state.writes.length, 1);
      },
    );
  await scenario(
    'actor/session changed before PUT; old intent cleared without dispatch',
    {},
    async ({ page, state, save, add, ready }) => {
      await ready();
      await add(targetOld);
      state.switchActor();
      await save().click();
      await page.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
      assert.equal(state.writes.length, 0);
      assert.equal(await save().count(), 0);
    },
  );
  await scenario(
    'actor/session changed after confirmed PUT; no cross-actor private readback',
    {},
    async ({ page, state, save, add, ready }) => {
      await ready();
      const details = state.details;
      await add(targetOld);
      state.mode = 'switchAfter';
      await save().click();
      await page.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
      assert.equal(state.writes.length, 1);
      assert.equal(state.details, details);
      assert.equal(await save().count(), 0);
    },
  );
  await scenario(
    'initial session invalidation clears previous workspace',
    { denyInitial: true },
    async ({ page, state, save, open }) => {
      await open();
      await page.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
      assert.equal(state.reads, 0);
      assert.equal(state.writes.length, 0);
      assert.equal(await save().count(), 0);
    },
  );
  await scenario(
    'initial relation authority loss invalidates a late sibling command receipt',
    { race: true },
    async ({ page, state, btn, save, open }) => {
      await open();
      const details = state.details;
      await btn('Отправить на проверку').click();
      let timer;
      try {
        await Promise.race([
          state.legacyStarted.promise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Sibling command did not start')),
              15000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      state.authGate.resolve();
      await page.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
      const receipt = page.waitForResponse(
        (response) =>
          response.url().endsWith('/submit') && response.status() === 200,
      );
      state.commandGate.resolve();
      await receipt;
      await btn('Войти').waitFor();
      // Wait for the owner's in-flight command finally block, not a sleep.
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (b) => b.textContent.trim() === 'Войти' && !b.disabled,
        ),
      );
      assert.equal(state.details, details);
      assert.equal(await save().count(), 0);
      assert.equal(
        await page
          .getByText('Редакция отправлена на проверку.', { exact: true })
          .count(),
        0,
      );
      assert.equal(
        await page.getByRole('heading', { name: 'Карточка товара' }).count(),
        0,
      );
    },
  );
  for (const [name, opts] of [
    ['read-only', { permissions: ['catalog.products.read'] }],
    ['returned base', { noDraft: true }],
  ])
    await scenario(name, opts, async ({ page, state, save, open }) => {
      await open();
      await page.getByRole('heading', { name: 'Карточка товара' }).waitFor();
      assert.equal(await save().count(), 0);
      assert.equal(state.reads, 0);
      assert.equal(state.writes.length, 0);
    });
  await scenario(
    'temporary password cannot enter editor',
    { temporary: true },
    async ({ page, state, save }) => {
      await page.goto(origin.origin + '/staff/catalog/products');
      await page
        .getByText('Для доступа сначала смените пароль сотрудника.')
        .waitFor();
      assert.equal(await save().count(), 0);
      assert.equal(state.reads, 0);
      assert.equal(state.writes.length, 0);
    },
  );
} finally {
  await browserCloser(browser, () => undefined)();
}
console.log(
  JSON.stringify(
    { scope: 'synthetic browser fixture, no real API/DB/publication', results },
    null,
    2,
  ),
);
