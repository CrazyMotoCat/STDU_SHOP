import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Real Next/Chromium with isolated synthetic HTTP. No backend/RBAC grant
// changes; denied/authorized responses emulate frozen endpoints by role.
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
const args = process.argv.slice(2);
const baseline = args.includes('--baseline');
assert.deepEqual(args, baseline ? ['--baseline'] : []);
const base = origin.origin;
const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const actor = id(1),
  sid = id(10),
  rid = id(11),
  oid = id(12),
  bid = id(13),
  requestId = id(999);
const supplier = {
  id: sid,
  legalName: 'Synthetic permitted profile',
  state: 'ACTIVE',
  version: 1,
  email: 'fixture@example.invalid',
};
const revision = {
  id: rid,
  revisionNo: 7,
  recordedAt: '2026-01-03T00:00:00.000Z',
};
const offer = {
  id: oid,
  supplierId: sid,
  supplierName: 'Synthetic permitted offer',
  state: 'ACTIVE',
  version: 1,
  currentMatchProposalId: null,
  freshness: 'UNKNOWN',
  matchStatus: 'UNMATCHED',
  currentRevision: {
    manufacturerName: 'Maker QA',
    originalPartNumber: 'QA-12',
    purchaseCost: '12.34',
    currency: 'RUB',
  },
};
const brand = { id: bid, name: 'Synthetic brand to revoke', state: 'ACTIVE' };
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
const envelope = (data, nextCursor = null) => ({
  data,
  meta: { requestId, limit: 50, nextCursor },
});
const witnesses = [];
async function scenario(label, permissions, run) {
  const context = await browser.newContext({
      viewport: { width: 1280, height: 940 },
      reducedMotion: 'reduce',
    }),
    page = await context.newPage();
  page.setDefaultTimeout(12000);
  const state = {
    actor,
    token: 'fixture-token',
    permissions,
    reads: [],
    writes: [],
    errors: [],
    external: [],
    deny: new Set(),
    fail: new Set(),
    gate: null,
    delayPath: null,
  };
  page.on('pageerror', (e) => state.errors.push(e.message));
  const has = (...codes) =>
    codes.every((code) => state.permissions.includes(code));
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
      route.fulfill({ status, json: data });
    if (req.method() === 'POST' && path === '/v1/staff/auth/logout')
      return respond({ data: { success: true } });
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
    state.reads.push(path + u.search);
    if (state.delayPath === path && state.gate) await state.gate.promise;
    if (state.fail.has(path))
      return respond(
        {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Fixture section unavailable: ' + path,
          requestId,
        },
        503,
      );
    const denied = () =>
      respond(
        {
          code: 'PERMISSION_DENIED',
          message: 'Fixture denied section: ' + path,
          requestId,
        },
        403,
      );
    if (state.deny.has(path)) return denied();
    if (path === '/v1/staff/auth/csrf')
      return respond({ data: { token: state.token } });
    if (path === '/v1/staff/auth/me')
      return respond({
        data: { id: state.actor, displayName: 'Fixture employee' },
      });
    if (path === '/v1/staff/auth/me/permissions')
      return respond({
        data: { permissions: state.permissions, passwordChangeRequired: false },
      });
    if (path === '/v1/staff/suppliers')
      return has('suppliers.read') ? respond(envelope([supplier])) : denied();
    if (path === '/v1/staff/suppliers/' + sid)
      return has('suppliers.read')
        ? respond({ data: supplier, meta: { requestId } })
        : denied();
    if (path === '/v1/staff/suppliers/' + sid + '/revisions')
      return has('suppliers.read') ? respond(envelope([revision])) : denied();
    if (
      path === '/v1/staff/suppliers/' + sid + '/offers' ||
      path === '/v1/staff/supplier-offers'
    )
      return has('suppliers.read', 'suppliers.offers.read')
        ? respond(envelope([offer]))
        : denied();
    if (path === '/v1/staff/suppliers/' + sid + '/audit')
      return has('suppliers.read', 'audit.read')
        ? respond(envelope([]))
        : denied();
    if (path === '/v1/staff/catalog/brands')
      return has('catalog.references.read')
        ? respond(envelope([brand]))
        : denied();
    return respond(
      { code: 'NOT_FOUND', message: 'fixture unhandled ' + path, requestId },
      404,
    );
  });
  const contains = async (text) =>
    (await page.locator('main').innerText()).includes(text);
  const denied = async (path) =>
    await contains('Fixture denied section: ' + path);
  try {
    await run({ page, state, contains, denied });
    assert.deepEqual(state.writes, [], label + ' no mutations');
    assert.deepEqual(state.errors, [], label + ' no page errors');
    assert.deepEqual(state.external, [], label + ' no external requests');
    witnesses.push({
      label,
      reads: state.reads,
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
    'supplier reader sees profile/history despite denied offers/audit',
    ['suppliers.read'],
    async ({ page, contains, denied }) => {
      await page.goto(base + '/staff/suppliers/' + sid);
      await until(
        () => denied('/v1/staff/suppliers/' + sid + '/offers'),
        'offers denial on detail',
      );
      if (baseline) {
        assert.equal(await contains('Synthetic permitted profile'), false);
        assert.equal(await contains('Редакция 7'), false);
      } else {
        await until(
          () => contains('Synthetic permitted profile'),
          'authorized profile',
        );
        await until(() => contains('Редакция 7'), 'authorized profile history');
        await until(
          () => denied('/v1/staff/suppliers/' + sid + '/audit'),
          'separate audit denial',
        );
        assert.equal(await contains('Предложений пока нет.'), false);
        assert.equal(
          await page
            .getByRole('button', { name: 'Сохранить новую редакцию' })
            .count(),
          0,
        );
        assert.equal(
          await page
            .getByRole('button', { name: 'Архивировать', exact: true })
            .count(),
          0,
        );
      }
    },
  );
  await scenario(
    'offer reader without catalog references still sees authorized registry',
    ['suppliers.read', 'suppliers.offers.read'],
    async ({ page, contains, denied }) => {
      await page.goto(base + '/staff/suppliers/offers');
      await until(
        () => denied('/v1/staff/catalog/brands'),
        'brand read denied',
      );
      if (baseline) {
        assert.equal(await contains('Synthetic permitted offer'), false);
        assert.equal(await contains('Предложений пока нет.'), true);
      } else {
        await until(
          () => contains('Synthetic permitted offer'),
          'authorized offer visible',
        );
        assert.equal(await contains('Предложений пока нет.'), false);
        assert.equal(
          await page
            .getByRole('button', { name: 'Сохранить предложение' })
            .count(),
          0,
        );
        assert.equal(
          await page
            .getByRole('button', { name: 'Архив', exact: true })
            .count(),
          0,
        );
      }
    },
  );
  if (!baseline) {
    await scenario(
      'authorized editor retains sibling offer registry after live brand denial; no stale brand options',
      [
        'suppliers.read',
        'suppliers.offers.read',
        'suppliers.offers.write',
        'catalog.references.read',
      ],
      async ({ page, state, contains, denied }) => {
        await page.goto(base + '/staff/suppliers/offers');
        await until(
          () => contains('Synthetic permitted offer'),
          'authorized offer before refresh',
        );
        const select = page.locator('select[name=brandId]');
        await until(
          () =>
            select
              .locator('option')
              .count()
              .then((n) => n === 2),
          'brand before refresh',
        );
        await page.locator('input[name=offerName]').fill('Typed draft remains');
        state.permissions = state.permissions.filter(
          (code) => code !== 'catalog.references.read',
        );
        await page
          .getByRole('button', { name: 'Обновить', exact: true })
          .click();
        await until(
          () => denied('/v1/staff/catalog/brands'),
          'live permission denial',
        );
        await until(
          () => contains('Synthetic permitted offer'),
          'authorized offer after refresh',
        );
        assert.equal(await select.locator('option').count(), 1);
        assert.equal(await select.isDisabled(), true);
        assert.equal(
          await page.locator('input[name=offerName]').inputValue(),
          'Typed draft remains',
        );
      },
    );
    await scenario(
      'late profile response after logout cannot repopulate prior session',
      ['suppliers.read', 'suppliers.offers.read'],
      async ({ page, state, contains }) => {
        state.gate = deferred();
        state.delayPath = '/v1/staff/suppliers/' + sid;
        await page.goto(base + '/staff/suppliers/' + sid);
        await until(
          () => contains('Редакция 7'),
          'independent revision before delayed profile',
        );
        await page.getByRole('button', { name: 'Выйти', exact: true }).click();
        await until(
          () => contains('Рабочее пространство поставщиков'),
          'logged out',
        );
        state.gate.release();
        await delay(250);
        assert.equal(await contains('Synthetic permitted profile'), false);
        assert.equal(await contains('Редакция 7'), false);
      },
    );
    await scenario(
      'external session token changes during independent profile read: do not publish under old identity',
      ['suppliers.read', 'suppliers.offers.read'],
      async ({ page, state, contains }) => {
        state.gate = deferred();
        state.delayPath = '/v1/staff/suppliers/' + sid;
        await page.goto(base + '/staff/suppliers/' + sid);
        await until(
          () => contains('Редакция 7'),
          'independent revision before cross-tab switch',
        );
        state.actor = id(2);
        state.token = 'fixture-other-session-token';
        state.gate.release();
        await until(
          () => contains('Рабочее пространство поставщиков'),
          'changed token rejected during read',
        );
        assert.equal(await contains('Synthetic permitted profile'), false);
        assert.equal(await contains('Редакция 7'), false);
      },
    );
    await scenario(
      'permissions endpoint unavailable: keep current authorized read but disable writes',
      [
        'suppliers.read',
        'suppliers.offers.read',
        'suppliers.offers.write',
        'catalog.references.read',
      ],
      async ({ page, state, contains }) => {
        state.fail.add('/v1/staff/auth/me/permissions');
        await page.goto(base + '/staff/suppliers/offers');
        await until(
          () =>
            contains(
              'Fixture section unavailable: /v1/staff/auth/me/permissions',
            ),
          'permission read failure',
        );
        await until(
          () => contains('Synthetic permitted offer'),
          'independent authorized offer after permissions outage',
        );
        assert.equal(
          await page
            .getByRole('button', { name: 'Сохранить предложение' })
            .count(),
          0,
        );
      },
    );
  }
  console.log(
    JSON.stringify(
      {
        profile: baseline ? 'baseline-known-defects' : 'candidate',
        scope:
          'B03 independent supplier sections synthetic HTTP browser fixture',
        witnesses,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
