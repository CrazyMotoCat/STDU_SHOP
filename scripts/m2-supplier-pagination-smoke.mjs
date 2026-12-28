import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Real Next/Chromium, frozen wire-shaped synthetic responses. All continuation
// values are issued by the fixture, opaque to the UI; no DB or API proof.
const origin = new URL(
  process.env.M2_SUPPLIER_UI_ORIGIN ?? 'http://127.0.0.1:3100',
);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.ok(
  origin.port &&
    origin.pathname === '/' &&
    !origin.username &&
    !origin.password &&
    !origin.search &&
    !origin.hash,
);
const args = process.argv.slice(2),
  baseline = args.includes('--baseline');
assert.deepEqual(args, baseline ? ['--baseline'] : []);
const base = origin.origin,
  id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const actor = id(1),
  requestId = id(99999),
  sid = id(1001);
const title = (n) => 'Supplier ' + String(n).padStart(3, '0');
const part = (n) => 'Offer article ' + String(n).padStart(3, '0');
const offers = Array.from({ length: 101 }, (_, i) => ({
  id: id(3000 + i + 1),
  supplierId: sid,
  supplierName: 'Offer supplier ' + (i + 1),
  state: 'ACTIVE',
  version: 1,
  currentMatchProposalId: null,
  freshness: 'UNKNOWN',
  matchStatus: 'UNMATCHED',
  currentRevision: {
    manufacturerName: 'Synthetic maker',
    originalPartNumber: part(i + 1),
    purchaseCost: '12.34',
    currency: 'RUB',
    availabilityText: null,
    leadTimeText: null,
  },
}));
const suppliers = Array.from({ length: 101 }, (_, i) => ({
  id: id(1000 + i + 1),
  legalName: i === 100 ? 'Supplier 101 ' + 'Ж'.repeat(200) : title(i + 1),
  state: 'ACTIVE',
  version: 1,
}));
const brands = Array.from({ length: 101 }, (_, i) => ({
  id: id(2000 + i + 1),
  name: 'Brand ' + String(i + 1).padStart(3, '0'),
  state: 'ACTIVE',
}));
const revisions = Array.from({ length: 51 }, (_, i) => ({
  id: id(4000 + i + 1),
  revisionNo: i + 1,
  recordedAt: '2026-01-03T00:00:00.000Z',
}));
const audit = Array.from({ length: 51 }, (_, i) => ({
  id: id(5000 + i + 1),
  action: 'Audit event ' + (i + 1),
  createdAt: '2026-01-03T00:00:00.000Z',
  changedFieldNames: [],
}));
const pending = Array.from({ length: 101 }, (_, i) => ({
  id: id(6000 + i + 1),
  offerId: offers[i].id,
  productId: id(7000 + i + 1),
  state: 'PENDING',
  version: 1,
  currentForOffer: false,
}));
const retired = {
  id: id(6800),
  offerId: offers[0].id,
  productId: id(7800),
  state: 'REJECTED',
  version: 2,
  currentForOffer: false,
  decisionReasonCode: 'STAFF_REJECTED',
};
const permissions = [
  'suppliers.read',
  'suppliers.write',
  'suppliers.offers.read',
  'suppliers.offers.write',
  'catalog.references.read',
  'catalog.products.read',
  'suppliers.matches.decide',
  'audit.read',
];
const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));
function deferred() {
  let release;
  const promise = new Promise((ok) => {
    release = ok;
  });
  return { promise, release };
}
async function until(check, label, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(50);
  }
  throw Error('Timed out waiting for ' + label);
}
const browser = await chromium.launch({
  headless: true,
  ...(process.env.M2_SUPPLIER_UI_CHROMIUM
    ? { executablePath: process.env.M2_SUPPLIER_UI_CHROMIUM }
    : {}),
});
const witnesses = [];
const cursor = (scope, offset) => 'opaque_' + scope + '_' + offset + '_z9';
function pageRows(rows, scope, u) {
  const limit = Number(u.searchParams.get('limit'));
  assert.ok([50, 100].includes(limit));
  const supplied = u.searchParams.get('cursor');
  const offset = supplied ? Number(supplied.split('_').at(-2)) : 0;
  if (supplied)
    assert.equal(
      supplied,
      cursor(scope, offset),
      'cursor must be passed unchanged for its own collection',
    );
  assert.ok(Number.isInteger(offset) && offset >= 0 && offset < rows.length);
  return {
    data: rows.slice(offset, offset + limit),
    meta: {
      requestId,
      limit,
      nextCursor:
        offset + limit < rows.length ? cursor(scope, offset + limit) : null,
    },
  };
}
async function scenario(label, run) {
  const context = await browser.newContext({
      viewport: { width: 1280, height: 940 },
      reducedMotion: 'reduce',
    }),
    page = await context.newPage();
  page.setDefaultTimeout(12000);
  const state = {
    reads: [],
    writes: [],
    errors: [],
    external: [],
    size: 101,
    fail: null,
    denied: null,
    cycle: null,
    gate: null,
  };
  page.on('pageerror', (e) => state.errors.push(e.message));
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== base) {
      state.external.push(u.origin);
      return route.abort('blockedbyclient');
    }
    const path = u.pathname.replace(/^\/api(?=\/v1\/staff\/)/, '');
    if (!path.startsWith('/v1/staff/')) return route.continue();
    const respond = (data, status = 200) =>
        route.fulfill({ status, json: data }),
      p = u.searchParams;
    if (req.method() !== 'GET') {
      state.writes.push({ path, method: req.method() });
      return respond(
        {
          code: 'PERMISSION_DENIED',
          message: 'fixture unexpected mutation',
          requestId,
        },
        403,
      );
    }
    state.reads.push({ path, query: Object.fromEntries(p) });
    if (path === '/v1/staff/catalog/brands' && state.gate)
      await state.gate.promise;
    if (path === '/v1/staff/auth/csrf')
      return respond({ data: { token: 'fixture-token' } });
    if (path === '/v1/staff/auth/me')
      return respond({ data: { id: actor, displayName: 'Fixture employee' } });
    if (path === '/v1/staff/auth/me/permissions')
      return respond({ data: { permissions, passwordChangeRequired: false } });
    const first = (data) => respond({ data, meta: { requestId } });
    if (path === '/v1/staff/suppliers/' + sid) return first(suppliers[0]);
    if (
      path.startsWith('/v1/staff/supplier-offers/') &&
      path.endsWith('/match-candidates')
    ) {
      return first({ identityComplete: true, candidates: [] });
    }
    if (path.startsWith('/v1/staff/supplier-offers/')) {
      const row = offers.find((x) => x.id === path.split('/').at(-1));
      return row
        ? first(row)
        : respond(
            {
              code: 'NOT_FOUND',
              message: 'Requested fixture offer not found',
              requestId,
            },
            404,
          );
    }
    let rows, scope;
    if (path === '/v1/staff/suppliers') {
      assert.equal(p.get('state'), 'ACTIVE');
      rows = suppliers.slice(0, state.size);
      scope = 'suppliers';
    } else if (path === '/v1/staff/catalog/brands') {
      rows = brands.slice(0, state.size);
      scope = 'brands';
    } else if (path === '/v1/staff/suppliers/' + sid + '/offers') {
      rows = offers.slice(0, 51);
      scope = 'detailoffers';
    } else if (path === '/v1/staff/suppliers/' + sid + '/revisions') {
      rows = revisions;
      scope = 'revisions';
    } else if (path === '/v1/staff/suppliers/' + sid + '/audit') {
      rows = audit;
      scope = 'audit';
    } else if (path === '/v1/staff/supplier-offers') {
      rows = offers.slice(0, p.get('limit') === '50' ? 51 : 101);
      scope = p.get('limit') === '50' ? 'registryoffers' : 'matchoffers';
    } else if (path === '/v1/staff/supplier-match-proposals') {
      const queue = p.get('state') === 'PENDING';
      rows = queue ? pending : [retired, ...pending];
      scope = queue ? 'pending' : 'history';
    }
    if (!rows)
      return respond(
        { code: 'NOT_FOUND', message: 'fixture unhandled ' + path, requestId },
        404,
      );
    if (p.has('cursor') && state.fail === scope) {
      state.fail = null;
      return respond(
        {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Fixture continuation temporarily unavailable',
          requestId,
        },
        503,
      );
    }
    if (p.has('cursor') && state.denied === scope)
      return respond(
        {
          code: 'PERMISSION_DENIED',
          message: 'Fixture continuation denied: ' + scope,
          requestId,
        },
        403,
      );
    const result = pageRows(rows, scope, u);
    if (p.has('cursor') && state.cycle === scope)
      result.meta.nextCursor = p.get('cursor');
    return respond(result);
  });
  const contains = async (text) =>
    (await page.locator('main').innerText()).includes(text);
  const more = (label) =>
    page.getByRole('button', { name: 'Загрузить ещё ' + label, exact: true });
  const calls = (path) => state.reads.filter((r) => r.path === path);
  const cursors = (path) => calls(path).map((r) => r.query.cursor ?? null);
  try {
    await run({ page, state, contains, more, calls, cursors });
    assert.deepEqual(state.writes, [], label + ' no writes');
    assert.deepEqual(state.errors, [], label + ' no page errors');
    assert.deepEqual(state.external, [], label + ' no external requests');
    witnesses.push({
      label,
      reads: state.reads.filter((r) => !r.path.startsWith('/v1/staff/auth/')),
      writes: state.writes.length,
      pageErrors: state.errors.length,
    });
  } finally {
    state.gate?.release();
    await context.close();
  }
}
try {
  await scenario(
    'directory 51: lazy continuation, exact opaque cursor and double click single flight',
    async ({ page, state, contains, more, cursors }) => {
      state.size = 51;
      await page.goto(base + '/staff/suppliers');
      await until(() => contains('Supplier 050'), 'first directory page');
      assert.equal(await contains('Supplier 051'), false);
      assert.deepEqual(cursors('/v1/staff/suppliers'), [null]);
      if (baseline) {
        assert.equal(await more('поставщиков').count(), 0);
        return;
      }
      await more('поставщиков').evaluate((el) => {
        el.click();
        el.click();
      });
      await until(() => contains('Supplier 051'), 'directory last item');
      assert.deepEqual(cursors('/v1/staff/suppliers'), [
        null,
        cursor('suppliers', 50),
      ]);
      assert.equal(await more('поставщиков').count(), 0);
    },
  );
  await scenario(
    'detail 51 each: independent revisions/offers/audit, 403 next page evicts only denied rows',
    async ({ page, state, contains, more, cursors }) => {
      await page.goto(base + '/staff/suppliers/' + sid);
      await until(() => contains('Редакция 50'), 'history page');
      await until(() => contains(part(50)), 'offer first page');
      await until(() => contains('Audit event 50'), 'audit first page');
      assert.equal(await contains('Редакция 51'), false);
      if (baseline) {
        assert.equal(await more('редакций').count(), 0);
        return;
      }
      await more('редакций').click();
      await until(() => contains('Редакция 51'), 'last history');
      assert.deepEqual(cursors('/v1/staff/suppliers/' + sid + '/offers'), [
        null,
      ]);
      assert.deepEqual(cursors('/v1/staff/suppliers/' + sid + '/audit'), [
        null,
      ]);
      await more('предложений').click();
      await until(() => contains(part(51)), 'last offer');
      state.denied = 'audit';
      await more('событий').click();
      await until(
        () => contains('Fixture continuation denied: audit'),
        'audit denial',
      );
      assert.equal(await contains('Audit event 1'), false);
      assert.equal(await contains('Редакция 51'), true);
      assert.equal(await contains(part(51)), true);
      assert.deepEqual(cursors('/v1/staff/suppliers/' + sid + '/revisions'), [
        null,
        cursor('revisions', 50),
      ]);
      assert.deepEqual(cursors('/v1/staff/suppliers/' + sid + '/offers'), [
        null,
        cursor('detailoffers', 50),
      ]);
      assert.deepEqual(cursors('/v1/staff/suppliers/' + sid + '/audit'), [
        null,
        cursor('audit', 50),
      ]);
    },
  );
  await scenario(
    'offers: 101 suppliers and brands, 51 offers independent; explicit selection not silently cleared',
    async ({ page, state, contains, more, cursors }) => {
      await page.goto(base + '/staff/suppliers/offers');
      const supplier = page.locator('select[name=supplierId]'),
        brand = page.locator('select[name=brandId]'),
        save = page.getByRole('button', { name: 'Сохранить предложение' });
      await until(
        () =>
          supplier
            .locator('option')
            .count()
            .then((n) => n === 101),
        'first 100 suppliers',
      );
      await until(
        () =>
          brand
            .locator('option')
            .count()
            .then((n) => n === 101),
        'first 100 brands',
      );
      await until(() => contains(part(50)), 'offers preview');
      if (baseline) {
        assert.equal(await more('поставщиков').count(), 0);
        assert.equal(await more('брендов').count(), 0);
        return;
      }
      await more('поставщиков').click();
      await until(
        () =>
          supplier
            .locator('option')
            .count()
            .then((n) => n === 102),
        'supplier 101 reached',
      );
      assert.deepEqual(cursors('/v1/staff/catalog/brands'), [null]);
      assert.deepEqual(cursors('/v1/staff/supplier-offers'), [null]);
      await more('брендов').click();
      await until(
        () =>
          brand
            .locator('option')
            .count()
            .then((n) => n === 102),
        'brand 101 reached',
      );
      await more('предложений').click();
      await until(() => contains(part(51)), 'offer 51 reached');
      await supplier.selectOption(suppliers[100].id);
      await brand.selectOption(brands[100].id);
      await page
        .locator('input[name=offerName]')
        .fill('Typed draft survives refresh');
      await page.getByRole('button', { name: 'Обновить', exact: true }).click();
      await until(
        () => contains('Выбор не подтверждён: загрузите страницу'),
        'unconfirmed supplier after refresh',
      );
      await until(
        () => contains('Выбор бренда не подтверждён'),
        'unconfirmed brand after refresh',
      );
      assert.equal(await supplier.inputValue(), suppliers[100].id);
      assert.equal(await brand.inputValue(), brands[100].id);
      assert.equal(
        await page.locator('input[name=offerName]').inputValue(),
        'Typed draft survives refresh',
      );
      assert.equal(await save.isDisabled(), true);
      await more('поставщиков').click();
      await until(
        () =>
          supplier
            .locator(
              'option[value="' + suppliers[100].id + '"]:not([disabled])',
            )
            .count()
            .then((n) => n === 1),
        'supplier selection revalidated',
      );
      state.denied = 'brands';
      await more('брендов').click();
      await until(
        () => contains('Fixture continuation denied: brands'),
        'brand continuation denied',
      );
      assert.equal(await save.isDisabled(), true);
      await page.getByRole('button', { name: 'Не указывать бренд' }).click();
      await until(() => save.isEnabled(), 'explicit choice no brand');
      assert.equal(await brand.inputValue(), '');
    },
  );
  await scenario(
    'matches 101: exact deep link beyond page, server PENDING queue, independent history mode and cursor loop',
    async ({ page, state, contains, more, calls, cursors }) => {
      await page.goto(
        base + '/staff/suppliers/matches?offerId=' + offers[100].id,
      );
      const selector = page.locator('select').first();
      await until(
        () =>
          selector
            .locator('option')
            .count()
            .then((n) => n >= 101),
        'match selector first page',
      );
      if (baseline) {
        assert.equal(await selector.inputValue(), offers[0].id);
        await until(
          () => calls('/v1/staff/supplier-match-proposals').length > 0,
          'old proposals request',
        );
        assert.equal(
          calls('/v1/staff/supplier-match-proposals')[0].query.state,
          undefined,
        );
        assert.equal(await more('решений').count(), 0);
        return;
      }
      await until(() => contains(part(101)), 'exact requested offer detail');
      assert.equal(await selector.inputValue(), offers[100].id);
      assert.equal(
        calls('/v1/staff/supplier-offers/' + offers[100].id).length,
        1,
      );
      assert.equal(
        calls('/v1/staff/supplier-match-proposals')[0].query.state,
        'PENDING',
      );
      await until(() => contains(pending[99].id), 'first pending queue 100');
      assert.equal(await contains(pending[100].id), false);
      assert.equal(await contains(retired.id), false);
      await more('решений').click();
      await until(() => contains(pending[100].id), 'last pending row');
      assert.deepEqual(cursors('/v1/staff/supplier-offers'), [null]);
      assert.deepEqual(cursors('/v1/staff/supplier-match-proposals'), [
        null,
        cursor('pending', 100),
      ]);
      await more('предложений').click();
      await until(
        () =>
          selector
            .locator('option')
            .count()
            .then((n) => n === 102),
        'all offers options',
      );
      assert.equal(await selector.inputValue(), offers[100].id);
      await page
        .getByRole('button', { name: 'Все решения', exact: true })
        .click();
      await until(() => contains(retired.id), 'history mode');
      assert.equal(
        calls('/v1/staff/supplier-match-proposals').at(-1).query.state,
        undefined,
      );
      assert.deepEqual(cursors('/v1/staff/supplier-offers'), [
        null,
        cursor('matchoffers', 100),
      ]);
      state.cycle = 'history';
      await more('решений').click();
      await until(() => contains('Сервер повторил курсор'), 'cycle rejected');
      assert.equal(await more('решений').count(), 0);
    },
  );
  if (!baseline) {
    await scenario(
      'selected brand stays explicit and no POST during delayed brand refresh',
      async ({ page, state, contains }) => {
        await page.goto(base + '/staff/suppliers/offers');
        const supplier = page.locator('select[name=supplierId]'),
          brand = page.locator('select[name=brandId]'),
          save = page.getByRole('button', { name: 'Сохранить предложение' });
        await until(
          () =>
            supplier
              .locator('option')
              .count()
              .then((n) => n === 101),
          'supplier choices',
        );
        await until(
          () =>
            brand
              .locator('option')
              .count()
              .then((n) => n === 101),
          'brand choices',
        );
        await supplier.selectOption(suppliers[0].id);
        await brand.selectOption(brands[0].id);
        await page
          .locator('input[name=offerName]')
          .fill('Brand remains selected');
        await until(
          () => save.isEnabled(),
          'valid selected brand before refresh',
        );
        state.gate = deferred();
        await page
          .getByRole('button', { name: 'Обновить', exact: true })
          .click();
        await until(
          async () =>
            (await brand.isDisabled()) && !(await supplier.isDisabled()),
          'supplier/permission ready but brand still loading',
        );
        assert.equal(await brand.inputValue(), brands[0].id);
        assert.equal(await save.isDisabled(), true);
        await page.locator('form').evaluate((el) => el.requestSubmit());
        await delay(200);
        assert.deepEqual(state.writes, []);
        state.gate.release();
        state.gate = null;
        await until(
          () => save.isEnabled(),
          'same brand confirmed after refresh',
        );
        assert.equal(await brand.inputValue(), brands[0].id);
        assert.equal(
          await page.locator('input[name=offerName]').inputValue(),
          'Brand remains selected',
        );
        assert.equal(await contains('Выбор бренда не подтверждён'), false);
      },
    );
    await scenario(
      'missing deep link is explicit and never defaults to a different offer',
      async ({ page, state, contains, calls }) => {
        const missing = id(98765);
        await page.goto(base + '/staff/suppliers/matches?offerId=' + missing);
        await until(
          () => contains('Requested fixture offer not found'),
          'explicit lookup404',
        );
        assert.equal(
          await page.locator('select').first().inputValue(),
          missing,
        );
        assert.equal(
          state.reads.some((r) => r.path.endsWith('/match-candidates')),
          false,
        );
        assert.equal(calls('/v1/staff/supplier-offers/' + missing).length, 1);
      },
    );
    await scenario(
      'continuation transient failure retains first page and retries identical cursor',
      async ({ page, state, contains, more, cursors }) => {
        state.size = 51;
        state.fail = 'suppliers';
        await page.goto(base + '/staff/suppliers');
        await until(() => contains('Supplier 050'), 'first page');
        await more('поставщиков').click();
        await until(
          () => contains('Fixture continuation temporarily unavailable'),
          'transient continuation error',
        );
        assert.equal(await contains('Supplier 050'), true);
        assert.equal(await contains('Supplier 051'), false);
        await more('поставщиков').click();
        await until(() => contains('Supplier 051'), 'successful exact retry');
        assert.deepEqual(cursors('/v1/staff/suppliers'), [
          null,
          cursor('suppliers', 50),
          cursor('suppliers', 50),
        ]);
      },
    );
  }
  console.log(
    JSON.stringify(
      {
        profile: baseline ? 'baseline-known-defects' : 'candidate',
        scope:
          'B04 independent opaque pagination and deep-link synthetic HTTP browser fixture',
        witnesses,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
