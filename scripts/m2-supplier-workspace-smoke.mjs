import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

// Real browser/Next UI contract fixture. HTTP responses are synthetic and
// controlled, not evidence of database commit or supplier permission grants.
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
const actorA = id(1),
  actorB = id(2),
  supplierId = id(100),
  requestId = id(999);
const token = (actor) =>
  actor === actorA ? 'fixture-token-A' : 'fixture-token-B';
const sha = (v) => createHash('sha256').update(v).digest('hex');
const storageKey = 'stdu.staff.suppliers.create.v1:offer:' + actorA;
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
const legalName = 'Synthetic supplier';
const offerName = 'Synthetic exact offer';
const sourceUrl = 'https://supplier.example.invalid/fixture';
const json = (route, value, status = 200) =>
  route.fulfill({ status, json: value });
const envelope = (data, nextCursor = null) => ({
  data,
  meta: { requestId, limit: 50, nextCursor },
});
const receipt = (n = 1) => ({
  data: { id: id(200 + n), version: 1, revisionId: id(400 + n) },
  meta: { requestId },
});
const offerRow = (n, body = {}) => ({
  id: id(200 + n),
  supplierId,
  supplierName: legalName,
  state: 'ACTIVE',
  version: 1,
  currentMatchProposalId: null,
  freshness: 'UNKNOWN',
  matchStatus: 'UNMATCHED',
  currentRevision: {
    id: id(400 + n),
    recordedAt: '2026-01-03T00:00:00.000Z',
    sourceObservedAt: null,
    manufacturerName: body.manufacturerName ?? 'Synthetic maker',
    originalPartNumber: body.originalPartNumber ?? 'QA-' + n,
    purchaseCost: body.purchaseCost ?? null,
    currency: body.currency ?? null,
    offerName: body.offerName ?? offerName,
  },
});
async function scenario(label, run) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 940 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const state = {
    actor: actorA,
    suppliers: [{ id: supplierId, legalName, state: 'ACTIVE', version: 1 }],
    offers: [],
    posts: [],
    reads: [],
    errors: [],
    external: [],
    commits: new Map(),
    handlePost: null,
    failMe: false,
    failList: false,
    gate: null,
  };
  page.on('pageerror', (error) => state.errors.push(error.message));
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== base) {
      state.external.push(u.origin);
      return route.abort('blockedbyclient');
    }
    const path = u.pathname.replace(/^\/api(?=\/v1\/staff\/)/, '');
    if (!path.startsWith('/v1/staff/')) return route.continue();
    if (req.method() === 'GET') state.reads.push(path + u.search);
    if (path === '/v1/staff/auth/csrf')
      return json(route, { data: { token: token(state.actor) } });
    if (path === '/v1/staff/auth/me' && state.failMe)
      return json(
        route,
        {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Fixture me failed',
          requestId,
        },
        503,
      );
    if (path === '/v1/staff/auth/me')
      return json(route, {
        data: {
          id: state.actor,
          displayName: state.actor === actorA ? 'Fixture A' : 'Fixture B',
        },
      });
    if (path === '/v1/staff/auth/me/permissions')
      return json(route, {
        data: {
          permissions: [
            'suppliers.read',
            'suppliers.offers.read',
            'suppliers.offers.write',
            'catalog.references.read',
          ],
          passwordChangeRequired: false,
        },
      });
    if (path === '/v1/staff/auth/logout')
      return json(route, { data: { success: true } });
    if (path === '/v1/staff/suppliers')
      return json(route, envelope(state.suppliers));
    if (path === '/v1/staff/catalog/brands') return json(route, envelope([]));
    if (path === '/v1/staff/supplier-offers' && req.method() === 'GET') {
      if (state.failList)
        return json(
          route,
          {
            code: 'SERVICE_UNAVAILABLE',
            message: 'fixture unavailable',
            requestId,
          },
          503,
        );
      return json(route, envelope(state.offers));
    }
    if (path === '/v1/staff/supplier-offers' && req.method() === 'POST') {
      const body = req.postData(),
        key = req.headers()['idempotency-key'];
      assert.ok(
        key && typeof body === 'string',
        'frozen key and body required',
      );
      assert.equal(req.headers()['x-csrf-token'], token(state.actor));
      const call = { key, body, values: JSON.parse(body), actor: state.actor };
      state.posts.push(call);
      const publish = async () => {
        const prior = state.commits.get(key);
        if (prior) {
          assert.equal(prior.body, body);
          return prior.receipt;
        }
        const n = state.commits.size + 1;
        const result = receipt(n);
        state.commits.set(key, { body, receipt: result });
        state.offers.push(offerRow(n, call.values));
        return result;
      };
      if (state.handlePost) return state.handlePost({ route, call, publish });
      return json(route, await publish(), 201);
    }
    return json(
      route,
      { code: 'NOT_FOUND', message: 'fixture unexpected ' + path, requestId },
      404,
    );
  });
  const form = page.locator('form').filter({
    has: page.getByRole('heading', { name: 'Добавить предложение' }),
  });
  const formFields = async (name = offerName) => {
    await form.locator('select[name=supplierId]').selectOption(supplierId);
    await form.locator('input[name=offerName]').fill(name);
    await form.locator('input[name=manufacturerName]').fill('Synthetic maker');
    await form.locator('input[name=sourceUrl]').fill(sourceUrl);
    await form.locator('input[name=purchaseCost]').fill('12.34');
    await form.locator('select[name=currency]').selectOption('RUB');
  };
  const submit = () => form.evaluate((el) => el.requestSubmit());
  const readStorage = () =>
    page.evaluate((k) => sessionStorage.getItem(k), storageKey);
  const offersReads = () =>
    state.reads.filter((p) => p.startsWith('/v1/staff/supplier-offers?'))
      .length;
  async function open() {
    await page.goto(base + '/staff/suppliers/offers');
    await form.getByRole('button', { name: 'Сохранить предложение' }).waitFor();
    await until(
      () =>
        form
          .locator('select[name=supplierId] option')
          .count()
          .then((n) => n > 1),
      'supplier directory',
    );
  }
  async function idle() {
    await until(async () => {
      const fieldset = form.locator('fieldset');
      // When all fields are reset the current editor deliberately prevents
      // save until a supplier is selected. Wait for editability, not that button.
      if (await fieldset.count()) return !(await fieldset.isDisabled());
      return form
        .getByRole('button', { name: 'Сохранить предложение' })
        .isEnabled();
    }, 'offer editor idle');
  }
  function assertUnknownDate() {
    for (const p of state.posts) {
      assert.equal(p.values.sourceObservedAt, null);
      assert.equal('recordedAt' in p.values, false);
    }
  }
  try {
    await run({
      page,
      form,
      state,
      open,
      formFields,
      submit,
      readStorage,
      offersReads,
      idle,
      assertUnknownDate,
    });
    assert.deepEqual(state.errors, [], label + ' browser page errors');
    assert.deepEqual(
      state.external,
      [],
      label + ' unexpected external requests',
    );
    witnesses.push({
      label,
      posts: state.posts.length,
      distinctKeys: new Set(state.posts.map((p) => p.key)).size,
      commits: state.commits.size,
      offerReads: offersReads(),
      bodyHashes: state.posts.map((p) => sha(p.body)),
      pageErrors: state.errors.length,
    });
  } finally {
    state.gate?.release();
    await context.close();
  }
}
try {
  await scenario(
    'synchronous double submit, confirmed receipt, form reset, refresh, absent observation date',
    async (t) => {
      await t.open();
      await t.formFields();
      const before = t.offersReads();
      const gate = deferred();
      t.state.gate = gate;
      t.state.handlePost = async ({ route, publish }) => {
        const result = await publish();
        await gate.promise;
        return json(route, result, 201);
      };
      await t.form.evaluate((el) => {
        el.requestSubmit();
        el.requestSubmit();
      });
      await until(() => t.state.posts.length > 0, 'first create offer');
      await delay(250);
      gate.release();
      await until(
        () =>
          t.page
            .getByRole('status')
            .filter({ hasText: 'Предложение поставщика создано' })
            .count()
            .then((n) => n > 0),
        'confirmed notice',
      );
      await t.idle();
      if (baseline) {
        assert.equal(
          t.state.posts.length,
          2,
          'original double-submit sends two POST',
        );
        assert.equal(
          new Set(t.state.posts.map((p) => p.key)).size,
          2,
          'original rotates keys',
        );
        assert.ok(
          t.state.posts.every(
            (p) => typeof p.values.sourceObservedAt === 'string',
          ),
        );
        assert.equal(t.offersReads(), before, 'original missing readback');
        assert.match(
          await t.page.locator('p[role="alert"]').innerText(),
          /reset|null/i,
        );
        assert.equal(
          await t.form.locator('input[name=offerName]').inputValue(),
          offerName,
        );
      } else {
        assert.equal(t.state.posts.length, 1);
        assert.equal(t.state.commits.size, 1);
        t.assertUnknownDate();
        await until(
          () => t.offersReads() > before,
          'post-commit registry readback',
        );
        assert.equal(
          await t.form.locator('input[name=offerName]').inputValue(),
          '',
        );
        assert.equal(await t.readStorage(), null);
        assert.equal(await t.page.locator('p[role="alert"]').count(), 0);
      }
    },
  );
  if (!baseline) {
    await scenario(
      'commit followed by lost response: exact retry after reload and changed intent rejected',
      async (t) => {
        await t.open();
        await t.formFields();
        t.state.handlePost = async ({ route, publish }) => {
          await publish();
          return route.abort('failed');
        };
        await t.submit();
        await until(
          () =>
            t.page
              .locator('p[role="alert"]')
              .filter({ hasText: 'Результат создания не подтверждён' })
              .count()
              .then((n) => n > 0),
          'ambiguous lost response',
        );
        await t.idle();
        assert.equal(t.state.posts.length, 1);
        assert.equal(
          await t.form.locator('input[name=offerName]').inputValue(),
          offerName,
        );
        const stored = await t.readStorage(),
          saved = JSON.parse(stored);
        assert.deepEqual(Object.keys(saved).sort(), [
          'bodyHash',
          'idempotencyKey',
        ]);
        assert.equal(saved.bodyHash, sha(t.state.posts[0].body));
        assert.equal(saved.idempotencyKey, t.state.posts[0].key);
        assert.ok(
          !stored.includes(sourceUrl) &&
            !stored.includes(offerName) &&
            !stored.includes('12.34'),
        );
        await t.open();
        await t.formFields('Different intent');
        await t.submit();
        await until(
          () =>
            t.page
              .locator('p[role="alert"]')
              .filter({ hasText: 'Изменённые данные не отправлены' })
              .count()
              .then((n) => n > 0),
          'block changed intent',
        );
        await t.idle();
        assert.equal(t.state.posts.length, 1);
        assert.equal(await t.readStorage(), stored);
        await t.formFields();
        t.state.handlePost = null;
        await t.submit();
        await until(
          () =>
            t.page
              .getByRole('status')
              .filter({ hasText: 'Предложение поставщика создано' })
              .count()
              .then((n) => n > 0),
          'same attempt confirmation',
        );
        await t.idle();
        assert.equal(t.state.posts.length, 2);
        assert.equal(t.state.commits.size, 1);
        assert.equal(t.state.posts[1].key, t.state.posts[0].key);
        assert.equal(t.state.posts[1].body, t.state.posts[0].body);
        assert.equal(await t.readStorage(), null);
        t.assertUnknownDate();
      },
    );
    await scenario(
      '503, malformed 201, wrong 200, denied replay, exact valid receipt',
      async (t) => {
        await t.open();
        await t.formFields();
        t.state.handlePost = async ({ route, publish }) => {
          const result = await publish(),
            n = t.state.posts.length;
          if (n === 1)
            return json(
              route,
              {
                code: 'SERVICE_UNAVAILABLE',
                message: 'fixture outage',
                requestId,
              },
              503,
            );
          if (n === 2)
            return json(route, { data: { id: result.data.id } }, 201);
          if (n === 3) return json(route, result, 200);
          if (n === 4)
            return json(
              route,
              {
                code: 'PERMISSION_DENIED',
                message: 'fixture denied',
                requestId,
              },
              403,
            );
          return json(route, result, 201);
        };
        for (let i = 1; i <= 5; i++) {
          await t.submit();
          if (i < 5) {
            await until(
              () =>
                t.state.posts.length === i &&
                t.page
                  .locator('p[role="alert"]')
                  .filter({ hasText: 'Результат создания не подтверждён' })
                  .count()
                  .then((n) => n > 0),
              'ambiguous response ' + i,
            );
            await t.idle();
            assert.equal(
              await t.form.locator('input[name=offerName]').inputValue(),
              offerName,
            );
            assert.equal(
              JSON.parse(await t.readStorage()).idempotencyKey,
              t.state.posts[0].key,
            );
          } else {
            await until(
              () =>
                t.page
                  .getByRole('status')
                  .filter({ hasText: 'Предложение поставщика создано' })
                  .count()
                  .then((n) => n > 0),
              'valid 201',
            );
            await t.idle();
            assert.equal(await t.readStorage(), null);
          }
        }
        assert.equal(t.state.commits.size, 1);
        assert.equal(new Set(t.state.posts.map((p) => p.key)).size, 1);
        assert.equal(new Set(t.state.posts.map((p) => p.body)).size, 1);
        t.assertUnknownDate();
      },
    );
    await scenario(
      'definitive first rejection permits corrected new intent; committed refresh error does not undo success',
      async (t) => {
        await t.open();
        await t.formFields();
        t.state.handlePost = async ({ route, publish }) => {
          if (t.state.posts.length === 1)
            return json(
              route,
              {
                code: 'VALIDATION_ERROR',
                message: 'fixture validation',
                requestId,
              },
              400,
            );
          const result = await publish();
          t.state.failList = true;
          return json(route, result, 201);
        };
        await t.submit();
        await until(
          () =>
            t.page
              .locator('p[role="alert"]')
              .filter({ hasText: 'VALIDATION_ERROR' })
              .count()
              .then((n) => n > 0),
          'definitive error',
        );
        await t.idle();
        assert.equal(await t.readStorage(), null);
        assert.equal(t.state.commits.size, 0);
        await t.formFields('Corrected operation');
        await t.submit();
        await until(
          () =>
            t.page
              .getByRole('status')
              .filter({ hasText: 'Предложение поставщика создано' })
              .count()
              .then((n) => n > 0),
          'committed receipt',
        );
        await until(
          () =>
            t.page
              .locator('p[role="alert"]')
              .filter({
                hasText: 'Предложение создано, но реестр не обновился',
              })
              .count()
              .then((n) => n > 0),
          'readback failure',
        );
        await t.idle();
        assert.equal(await t.readStorage(), null);
        assert.equal(
          await t.form.locator('input[name=offerName]').inputValue(),
          '',
        );
        assert.equal(new Set(t.state.posts.map((p) => p.key)).size, 2);
        assert.equal(t.state.commits.size, 1);
        t.assertUnknownDate();
      },
    );
    await scenario(
      'cross-tab cookie token changes while live identity is unavailable: fail closed',
      async (t) => {
        await t.open();
        await t.formFields();
        const priorMe = t.state.reads.filter(
          (p) => p === '/v1/staff/auth/me',
        ).length;
        t.state.actor = actorB;
        t.state.failMe = true;
        await t.submit();
        await until(
          () =>
            t.page
              .getByRole('heading', {
                name: 'Рабочее пространство поставщиков',
              })
              .count()
              .then((n) => n > 0),
          'changed token invalidates old authenticated page even if me would fail',
        );
        assert.equal(t.state.posts.length, 0);
        // The changed session token is rejected before the failing /me read,
        // never installed. No other old-workspace mutation is available.
        assert.equal(
          t.state.reads.filter((p) => p === '/v1/staff/auth/me').length,
          priorMe,
        );
        assert.equal(
          await t.page
            .getByRole('button', { name: 'Сохранить предложение' })
            .count(),
          0,
        );
        assert.equal(await t.readStorage(), null);
      },
    );
    await scenario(
      'actor switch before dispatch and corrupt attempt are fail-closed',
      async (t) => {
        await t.open();
        await t.formFields();
        await t.page.evaluate(
          (k) => sessionStorage.setItem(k, 'bad-record'),
          storageKey,
        );
        await t.submit();
        await until(
          () =>
            t.page
              .locator('p[role="alert"]')
              .count()
              .then((n) => n > 0),
          'damaged attempt error',
        );
        await t.idle();
        assert.equal(t.state.posts.length, 0);
        assert.equal(await t.readStorage(), 'bad-record');
        t.state.actor = actorB;
        await t.submit();
        await until(
          () =>
            t.page
              .getByRole('heading', {
                name: 'Рабочее пространство поставщиков',
              })
              .count()
              .then((n) => n > 0),
          'actor switch login',
        );
        assert.equal(t.state.posts.length, 0);
        assert.equal(await t.readStorage(), 'bad-record');
      },
    );
  }
  console.log(
    JSON.stringify(
      {
        profile: baseline ? 'baseline-known-defects' : 'candidate',
        scope: 'B01-B02 synthetic HTTP browser fixture',
        witnesses,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
