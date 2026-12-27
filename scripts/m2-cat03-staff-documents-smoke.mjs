import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Browser-only synthetic HTTP contract fixture. This does not execute/scanner-admit
// real PDF content, modify a DB, apply any policy, grant permissions, or publish a catalog.
// Start Next with NEXT_PUBLIC_API_BASE_URL=/fixture and an owned loopback port.
const origin = process.env.M2_CAT03_STAFF_UI_ORIGIN ?? 'http://127.0.0.1:38637';
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const screenshots = process.env.M2_CAT03_STAFF_UI_SCREENSHOTS;
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const P = id(401),
  OTHER = id(402),
  A = id(501),
  Q = id(502),
  R = id(503),
  U = id(504),
  X = id(505),
  NEW = id(506);
const requestId = id(900),
  time = '2026-12-27T12:34:56.123456Z';
const PDF = Buffer.from(
  '%PDF-1.4\n% synthetic browser transport test only — not an AV or parser result\n%%EOF\n',
);
const read = ['catalog.products.read', 'catalog.products.documents.v2.read'];
const roles = {
  writer: [
    ...read,
    'catalog.products.documents.v2.write',
    'catalog.products.submit',
  ],
  writerTwin: [
    ...read,
    'catalog.products.documents.v2.write',
    'catalog.products.submit',
  ],
  publisher: [
    ...read,
    'catalog.products.documents.v2.approve',
    'catalog.products.publish',
  ],
  revoker: [...read, 'catalog.products.documents.v2.revoke'],
  viewer: read,
  auditor: [...read, 'audit.read'],
  productOnly: [read[0]],
  docsOnly: [read[1]],
  approveOnly: [...read, 'catalog.products.documents.v2.approve'],
  publishOnly: [...read, 'catalog.products.publish'],
};
const states = [];
const allRequests = [],
  uploads = [],
  writes = [],
  errors = [];
const revision = (n, state, idValue) => ({
  id: idValue,
  revisionNo: n,
  state,
  categoryId: id(101),
  displayName: 'Автоматический выключатель STDU · 24 В',
  summary: 'Синтетическая карточка для проверки интерфейса',
  description: null,
  brandId: null,
  brandNameSnapshot: 'STDU',
  brandSlugSnapshot: 'stdu',
  categoryNameSnapshot: 'Автоматика',
  categorySlugSnapshot: 'automatics',
  manufacturerNameSnapshot: 'STDU TEST',
  originalPartNumberSnapshot: 'ТЕСТ-24',
  modificationSnapshot: null,
  attributes: [],
  createdByUserId: id(700),
  createdAt: time,
});
let product = {
  id: P,
  slug: 'fixture-circuit-breaker-24',
  publicationState: 'PUBLISHED',
  brandId: null,
  manufacturerName: 'STDU TEST',
  originalPartNumber: 'ТЕСТ-24',
  modification: null,
  publishedRevisionId: id(311),
  pendingRevisionId: null,
  currentDraftRevisionId: id(312),
  version: 7,
  publishedRevision: revision(1, 'PUBLISHED', id(311)),
  pendingRevision: null,
  editorRevision: revision(2, 'DRAFT', id(312)),
  revisionHistory: [],
};
const other = {
  ...product,
  id: OTHER,
  slug: 'fixture-other',
  originalPartNumber: 'ТЕСТ-48',
  version: 1,
  publicationState: 'DRAFT',
  publishedRevisionId: null,
  publishedRevision: null,
  currentDraftRevisionId: id(399),
  editorRevision: {
    ...revision(1, 'DRAFT', id(399)),
    displayName: 'Вторая синтетическая карточка',
  },
  pendingRevisionId: null,
  pendingRevision: null,
};
const mkAsset = (assetId, status, ref, sourceKind = 'OWNED') => ({
  assetId,
  status,
  sourceKind,
  sourceRef: 'SRC.' + ref,
  publicationRightsRef: 'RIGHTS.' + ref,
  uploadedAt: time,
  revokedAt: status === 'REVOKED' ? time : null,
});
let assets = [
  mkAsset(A, 'ELIGIBLE', 'PASSPORT.01'),
  mkAsset(Q, 'QUARANTINED', 'PASSPORT.02', 'AUTHORIZED_THIRD_PARTY'),
  mkAsset(U, 'UNAVAILABLE', 'PASSPORT.03'),
  mkAsset(X, 'REJECTED', 'PASSPORT.04'),
  mkAsset(R, 'REVOKED', 'PASSPORT.05'),
];
const bind = (
  assetId,
  displayName,
  sortOrder,
  publicDocumentId = id(600 + sortOrder),
  rights = 'NOT_ATTESTED',
  until = null,
) => ({
  assetId,
  kind: 'PASSPORT',
  displayName,
  sortOrder,
  publicDocumentId,
  status: assets.find((x) => x.assetId === assetId)?.status ?? 'UNAVAILABLE',
  publicationRightsStatus: rights,
  rightsValidUntil: until,
});
const byRevision = new Map([
  [
    id(311),
    [bind(A, 'Паспорт предыдущей редакции', 0, id(611), 'VALID_PERPETUAL')],
  ],
  [id(312), [bind(A, 'Паспорт изделия · версия 2026', 0, id(612))]],
  [id(399), []],
]);
let conflict = true,
  downloadFailure = false,
  uploadReceipt = false;
const button = (page, name) => page.getByRole('button', { name, exact: true });
function currentDocs(revisionId) {
  return (byRevision.get(revisionId) ?? []).map((x) => ({
    ...x,
    status: assets.find((a) => a.assetId === x.assetId)?.status ?? x.status,
    publicationRightsStatus:
      assets.find((a) => a.assetId === x.assetId)?.status === 'REVOKED'
        ? 'REVOKED'
        : x.publicationRightsStatus,
  }));
}
function setDraft(body, version, revisionId) {
  const next = revision(
    product.editorRevision.revisionNo + 1,
    'DRAFT',
    revisionId,
  );
  product = {
    ...product,
    version,
    currentDraftRevisionId: revisionId,
    editorRevision: next,
  };
  byRevision.set(
    revisionId,
    body.items.map((x) =>
      bind(x.assetId, x.displayName, x.sortOrder, id(650 + x.sortOrder)),
    ),
  );
}
function parseUpload(req) {
  const type = req.headers()['content-type'];
  assert.match(type, /^multipart\/form-data; boundary=/);
  const boundary = type.split('boundary=')[1];
  const bytes = req.postDataBuffer();
  assert.ok(bytes);
  const text = bytes.toString('latin1');
  const fields = {};
  for (const part of text.split('--' + boundary).slice(1, -1)) {
    const [head, ...rest] = part.split('\r\n\r\n');
    const name = /name="([^"]+)"/.exec(head)?.[1];
    assert.ok(name && !Object.hasOwn(fields, name));
    const data = rest.join('\r\n\r\n').slice(0, -2);
    fields[name] = name === 'file' ? Buffer.from(data, 'latin1') : data;
    if (name === 'file') {
      assert.match(head, /filename="document.pdf"/);
      assert.match(head, /Content-Type: application\/pdf/i);
    }
  }
  assert.deepEqual(Object.keys(fields).sort(), [
    'file',
    'publicationRightsRef',
    'sourceKind',
    'sourceRef',
  ]);
  assert.deepEqual(fields.file, PDF);
  assert.equal(fields.sourceRef, 'SRC.NEW');
  assert.equal(fields.publicationRightsRef, 'RIGHTS.NEW');
  assert.equal(fields.sourceKind, 'OWNED');
  return { key: req.headers()['idempotency-key'], fields };
}
const browser = await chromium.launch(
  process.env.M2_CAT03_STAFF_UI_CHROMIUM
    ? { executablePath: process.env.M2_CAT03_STAFF_UI_CHROMIUM }
    : {},
);
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function responseBarrier(at) {
  return { at, entered: deferred(), release: deferred() };
}
async function waitBarrier(barrier) {
  let timer;
  try {
    await Promise.race([
      barrier.entered.promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Synthetic visibility response barrier timeout')),
          30_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function open(
  role,
  { deep = true, width = 1440, holdBootstrap = false, holdAt = 2 } = {},
) {
  const state = {
    role,
    permissions: roles[role],
    requests: [],
    page: null,
    productReads: 0,
    meReads: 0,
    bootstrapHold: holdBootstrap ? responseBarrier(holdAt) : null,
    meHold: null,
    csrfReads: 0,
    csrfHold: null,
  };
  states.push(state);
  const ctx = await browser.newContext({
    viewport: { width, height: 1000 },
    acceptDownloads: true,
  });
  const page = await ctx.newPage();
  state.page = page;
  page.setDefaultTimeout(60_000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      /Encountered two children with the same key|Hydration failed|hydration mismatch/i.test(
        m.text(),
      )
    )
      errors.push(m.text());
  });
  page.on('dialog', (d) => d.accept());
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      method = req.method();
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/fixture/')) return route.continue();
    const path = url.pathname.slice('/fixture'.length);
    const record = { role: state.role, method, path, query: url.search };
    state.requests.push(record);
    allRequests.push(record);
    const reply = (data, meta = {}, status = 200) =>
      route.fulfill({ status, json: { data, meta: { requestId, ...meta } } });
    const reject = (status, code) =>
      route.fulfill({
        status,
        json: { code, message: 'Synthetic fixture failure', requestId },
      });
    try {
      if (path === '/v1/staff/auth/me') {
        const profile = {
          id: id(701 + Object.keys(roles).indexOf(state.role)),
          displayName: `Тестовый ${state.role === 'writer' ? 'редактор' : state.role === 'publisher' ? 'публикатор' : state.role === 'revoker' ? 'сотрудник отзыва' : 'наблюдатель'}`,
          email: 'fixture@example.invalid',
          state: 'ACTIVE',
          passwordChangeRequired: false,
        };
        state.meReads++;
        const hold = state.meHold;
        if (hold && state.meReads === hold.at) {
          hold.entered.resolve();
          await hold.release.promise;
        }
        // A held response intentionally preserves the previously authorized actor.
        return reply(profile);
      }
      if (path === '/v1/staff/auth/me/permissions')
        return reply({
          permissions: state.permissions,
          passwordChangeRequired: false,
        });
      if (path === '/v1/staff/auth/csrf') {
        state.csrfReads++;
        const hold = state.csrfHold;
        if (hold && state.csrfReads === hold.at) {
          hold.entered.resolve();
          await hold.release.promise;
        }
        return reply({ token: 'synthetic-fixture-token' });
      }
      if (!read.every((x) => state.permissions.includes(x)))
        throw Error('Unauthorized browser attempted protected data ' + path);
      if (path === '/v1/staff/catalog/products' && method === 'GET')
        return reply([product, other], { nextCursor: null });
      if (path === '/v1/staff/catalog/products/' + P && method === 'GET') {
        const snapshot = structuredClone(product);
        state.productReads++;
        const hold = state.bootstrapHold;
        // Hold either the first detail read (before protected V2 follow-ups)
        // or the second/final authoritative CAS readback (after those reads).
        if (hold && state.productReads === hold.at) {
          hold.entered.resolve();
          await hold.release.promise;
        }
        return reply(snapshot);
      }
      if (path === '/v1/staff/catalog/products/' + OTHER && method === 'GET')
        return reply(other);
      if (
        path.startsWith('/v2/staff/catalog/products/' + OTHER + '/') &&
        method === 'GET'
      )
        return reply([], { nextCursor: null });
      if (path === '/v2/staff/catalog/products/' + P + '/document-files') {
        if (method === 'GET') return reply(assets, { nextCursor: null });
        assert.equal(method, 'POST');
        assert.ok(
          state.permissions.includes('catalog.products.documents.v2.write'),
        );
        assert.equal(req.headers()['x-csrf-token'], 'synthetic-fixture-token');
        const body = parseUpload(req);
        assert.match(body.key, /^[A-Za-z0-9_-]{16,128}$/);
        uploads.push(body);
        if (!uploadReceipt) {
          uploadReceipt = true;
          assets = [mkAsset(NEW, 'QUARANTINED', 'NEW'), ...assets];
          return route.abort('failed');
        }
        assert.equal(body.key, uploads[0].key);
        assert.deepEqual(body.fields, uploads[0].fields);
        return reply({ assetId: NEW, status: 'QUARANTINED' }, {}, 202);
      }
      const docs = path.match(
        new RegExp(
          '^/v2/staff/catalog/products/' + P + '/revisions/([^/]+)/documents$',
        ),
      );
      if (docs && method === 'GET') return reply(currentDocs(docs[1]));
      if (path === '/v2/staff/catalog/products/' + P + '/draft-documents') {
        assert.equal(method, 'PUT');
        assert.ok(
          state.permissions.includes('catalog.products.documents.v2.write'),
        );
        assert.equal(req.headers()['x-csrf-token'], 'synthetic-fixture-token');
        const body = req.postDataJSON();
        writes.push({ op: 'draft', body });
        assert.deepEqual(Object.keys(body).sort(), [
          'baseRevisionId',
          'expectedVersion',
          'items',
        ]);
        assert.equal(body.expectedVersion, product.version);
        assert.equal(body.baseRevisionId, product.currentDraftRevisionId);
        if (conflict) {
          conflict = false;
          setDraft(
            {
              items: currentDocs(product.currentDraftRevisionId).map(
                ({ assetId, kind, displayName, sortOrder }) => ({
                  assetId,
                  kind,
                  displayName,
                  sortOrder,
                }),
              ),
            },
            8,
            id(313),
          );
          return reject(409, 'VERSION_CONFLICT');
        }
        assert.deepEqual(
          body.items.map((x) => x.assetId),
          [A, Q],
        );
        assert.ok(
          body.items.every(
            (x) =>
              x.kind === 'PASSPORT' &&
              Object.keys(x).sort().join(',') ===
                'assetId,displayName,kind,sortOrder',
          ),
        );
        setDraft(body, product.version + 1, id(314));
        return reply({ id: P, version: product.version });
      }
      if (path === '/v1/staff/catalog/products/' + P + '/submit') {
        assert.equal(method, 'POST');
        assert.ok(state.permissions.includes('catalog.products.submit'));
        assert.equal(req.headers()['x-csrf-token'], 'synthetic-fixture-token');
        const body = req.postDataJSON();
        writes.push({ op: 'submit', body });
        assert.deepEqual(body, { expectedVersion: product.version });
        product = {
          ...product,
          version: product.version + 1,
          pendingRevisionId: product.currentDraftRevisionId,
          pendingRevision: {
            ...product.editorRevision,
            state: 'PENDING_REVIEW',
          },
          editorRevision: null,
          currentDraftRevisionId: null,
        };
        return reply({ id: P, version: product.version });
      }
      if (path === '/v2/staff/catalog/products/' + P + '/review-documents') {
        assert.equal(method, 'POST');
        assert.ok(
          state.permissions.includes('catalog.products.publish') &&
            state.permissions.includes('catalog.products.documents.v2.approve'),
        );
        assert.equal(req.headers()['x-csrf-token'], 'synthetic-fixture-token');
        const body = req.postDataJSON();
        writes.push({ op: 'publish', body });
        assert.deepEqual(body, {
          expectedVersion: product.version,
          revisionId: product.pendingRevisionId,
          decision: 'PUBLISH',
          attestations: [
            {
              assetId: A,
              confirmRights: true,
              rightsRef: 'RIGHTS.PASSPORT.01',
              confirmationRef: 'CONFIRM.ONE',
              rightsTerm: 'FINITE',
              rightsValidUntil: '2099-12-31T12:00:00Z',
            },
            {
              assetId: Q,
              confirmRights: true,
              rightsRef: 'RIGHTS.PASSPORT.02',
              confirmationRef: 'CONFIRM.TWO',
              rightsTerm: 'PERPETUAL',
              rightsValidUntil: null,
            },
          ],
        });
        const revisionId = product.pendingRevisionId;
        byRevision.set(
          revisionId,
          currentDocs(revisionId).map((x) => ({
            ...x,
            publicationRightsStatus:
              x.assetId === A ? 'VALID_FINITE' : 'VALID_PERPETUAL',
            rightsValidUntil: x.assetId === A ? '2099-12-31T12:00:00Z' : null,
          })),
        );
        product = {
          ...product,
          version: product.version + 1,
          publishedRevisionId: revisionId,
          publishedRevision: { ...product.pendingRevision, state: 'PUBLISHED' },
          pendingRevision: null,
          pendingRevisionId: null,
        };
        return reply({ id: P, version: product.version });
      }
      const content = path.match(
        new RegExp(
          '^/v2/staff/catalog/products/' +
            P +
            '/document-files/([^/]+)/content$',
        ),
      );
      if (content) {
        assert.equal(method, 'GET');
        assert.ok(
          assets.some(
            (x) => x.assetId === content[1] && x.status === 'ELIGIBLE',
          ),
        );
        if (downloadFailure) return reject(503, 'DEPENDENCY_UNAVAILABLE');
        return route.fulfill({
          status: 200,
          body: PDF,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Length': String(PDF.length),
            'Content-Disposition': `attachment; filename="document-${content[1]}.pdf"`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      const revoke = path.match(
        new RegExp(
          '^/v2/staff/catalog/products/' +
            P +
            '/document-files/([^/]+)/revoke$',
        ),
      );
      if (revoke) {
        assert.equal(method, 'POST');
        assert.ok(
          state.permissions.includes('catalog.products.documents.v2.revoke'),
        );
        assert.equal(req.headers()['x-csrf-token'], 'synthetic-fixture-token');
        assert.equal(revoke[1], A);
        const body = req.postDataJSON();
        assert.deepEqual(body, { reason: 'Синтетическая причина отзыва' });
        writes.push({ op: 'revoke', body });
        assets = assets.map((x) =>
          x.assetId === A ? { ...x, status: 'REVOKED', revokedAt: time } : x,
        );
        return reply({ assetId: A, status: 'REVOKED', revokedAt: time });
      }
      if (path === '/v2/staff/catalog/products/' + P + '/document-audit') {
        assert.equal(method, 'GET');
        assert.ok(state.permissions.includes('audit.read'));
        assert.equal(url.searchParams.get('limit'), '50');
        return reply(
          [
            {
              eventId: id(880),
              occurredAt: time,
              actorKind: 'STAFF',
              actorId: id(710),
              requestId,
              entityType: 'CatalogDocumentAsset',
              entityId: A,
              action: 'catalog.document.revoked',
              outcome: 'SUCCESS',
              reasonCode: 'REVOKED',
              changes: {
                productId: P,
                assetId: A,
                reasonHash: '0'.repeat(64),
                revokedAt: time,
              },
            },
          ],
          { nextCursor: null },
        );
      }
      throw Error('Unexpected fixture ' + method + ' ' + path);
    } catch (e) {
      errors.push(e.message);
      return route.abort('failed');
    }
  });
  await page.goto(
    origin + '/staff/catalog/documents' + (deep ? '?productId=' + P : ''),
    { waitUntil: 'domcontentloaded', timeout: 120_000 },
  );
  if (holdBootstrap) return state;
  if (read.every((x) => state.permissions.includes(x))) {
    if (!deep) await page.getByRole('button', { name: /ТЕСТ-24/ }).click();
    await page
      .getByRole('heading', { name: 'Автоматический выключатель STDU · 24 В' })
      .waitFor();
  } else
    await page.getByRole('heading', { name: 'Раздел недоступен' }).waitFor();
  return state;
}
// The browser uses actual React DOM and deterministic delayed HTTP responses.
// Only visibilityState and the staff identity are synthetic. Observe every
// DOM/hidden-attribute update, not just the final screen, to catch stale flashes.
async function visibilityProbe(page) {
  await page.evaluate(() => {
    let visibility = 'visible';
    const probe = { armed: false, leaked: false };
    function inspect() {
      if (!probe.armed) return;
      for (const selector of [
        '#context-heading',
        '#assets-heading',
        '#products-heading',
      ]) {
        const el = document.querySelector(selector);
        if (el && !el.closest('[hidden]') && el.getClientRects().length > 0)
          probe.leaked = true;
      }
    }
    new MutationObserver(inspect).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    window.cat03VisibilityFixture = {
      probe,
      set: (value) => {
        visibility = value;
        document.dispatchEvent(new Event('visibilitychange'));
      },
      arm: () => {
        probe.armed = true;
        inspect();
      },
    };
  });
}
async function hiddenAndArmed(page) {
  await page.evaluate(() => window.cat03VisibilityFixture.set('hidden'));
  await page
    .getByRole('status')
    .filter({ hasText: 'Проверяем права сотрудника…' })
    .waitFor();
  await page.evaluate(() => window.cat03VisibilityFixture.arm());
}
async function visibleFixture(page) {
  await page.evaluate(() => window.cat03VisibilityFixture.set('visible'));
}
async function expectNoPrivateFlash(state, after) {
  const page = state.page;
  await page.waitForFunction(
    () =>
      window.cat03VisibilityFixture.probe.leaked ||
      [...document.querySelectorAll('h2')].some(
        (el) =>
          el.textContent === 'Раздел недоступен' &&
          el.getClientRects().length > 0,
      ),
    null,
    { timeout: 20_000 },
  );
  assert.equal(
    await page.evaluate(() => window.cat03VisibilityFixture.probe.leaked),
    false,
    'Old private product/asset heading became visible before latest session verification',
  );
  await page.getByRole('heading', { name: 'Раздел недоступен' }).waitFor();
  assert.equal(
    await page
      .locator('#context-heading,#assets-heading,#products-heading')
      .count(),
    0,
  );
  assert.ok(
    state.requests
      .slice(after)
      .some((x) => x.path === '/v1/staff/auth/me/permissions'),
  );
  assert.equal(
    state.requests
      .slice(after)
      .some((x) => x.path.includes('/catalog/products')),
    false,
    'No new protected requests under the unauthorized identity',
  );
}
async function verifyVisibilityRaces() {
  // Initial bootstrap finishes after a hidden-to-visible transition, with a
  // previous actor's response already in flight and role/identity now denied.
  for (const [holdAt, finishHidden] of [
    [1, false],
    [2, false],
    [2, true],
  ]) {
    const state = await open('viewer', { holdBootstrap: true, holdAt });
    const hold = state.bootstrapHold;
    try {
      await waitBarrier(hold);
      await visibilityProbe(state.page);
      await hiddenAndArmed(state.page);
      const after = state.requests.length;
      state.role = 'productOnly';
      state.permissions = roles.productOnly;
      if (!finishHidden) await visibleFixture(state.page);
      hold.release.resolve();
      if (finishHidden) {
        // The held browser response has actually populated a context; it may
        // only exist behind the workbench's hidden wrapper, never appear.
        await state.page.waitForFunction(
          () =>
            window.cat03VisibilityFixture.probe.leaked ||
            Boolean(document.querySelector('#context-heading')),
          null,
          { timeout: 20_000 },
        );
        assert.equal(
          await state.page.evaluate(
            () => window.cat03VisibilityFixture.probe.leaked,
          ),
          false,
          'Bootstrap revealed old context while hidden',
        );
        assert.equal(
          await state.page
            .getByRole('status')
            .filter({ hasText: 'Проверяем права сотрудника…' })
            .isVisible(),
          true,
        );
        await visibleFixture(state.page);
      }
      await expectNoPrivateFlash(state, after);
    } finally {
      hold.release.resolve();
      await state.page.context().close();
    }
  }
  // A second visibility change occurs during an earlier recheck whose final
  // /me response already belongs to the old actor. First verification must
  // not lift the privacy curtain or silently start protected follow-up reads.
  const state = await open('viewer');
  await visibilityProbe(state.page);
  await hiddenAndArmed(state.page);
  const hold = responseBarrier(state.meReads + 2);
  state.meHold = hold;
  try {
    await visibleFixture(state.page);
    await waitBarrier(hold);
    await hiddenAndArmed(state.page);
    const after = state.requests.length;
    state.role = 'docsOnly';
    state.permissions = roles.docsOnly;
    await visibleFixture(state.page);
    hold.release.resolve();
    await expectNoPrivateFlash(state, after);
    assert.ok(
      state.meReads >= hold.at + 2,
      'Latest visible epoch rechecked after the earlier recheck',
    );
  } finally {
    hold.release.resolve();
    await state.page.context().close();
  }
  return 4;
}
// Block a mutation that has not yet been dispatched: one case changes role
// while the CSRF request waits; the other changes actor with IDENTICAL grants
// in a different tab, without any visibility event in this browser fixture.
async function verifyCsrfActorRaces() {
  for (const hide of [true, false]) {
    const state = await open('writer');
    const page = state.page;
    await page
      .getByLabel('Оригинал PDF')
      .setInputFiles({
        name: 'synthetic-fixture.pdf',
        mimeType: 'application/pdf',
        buffer: PDF,
      });
    await page.getByLabel('Происхождение документа').selectOption('OWNED');
    await page.getByLabel('Ссылка на источник (ID)').fill('SRC.NEW');
    await page.getByLabel('Ссылка на основание прав (ID)').fill('RIGHTS.NEW');
    const hold = responseBarrier(state.csrfReads + 1);
    state.csrfHold = hold;
    try {
      await button(page, 'Загрузить в карантин').click();
      await waitBarrier(hold);
      if (hide) {
        await visibilityProbe(page);
        await hiddenAndArmed(page);
      }
      const after = state.requests.length;
      state.role = hide ? 'productOnly' : 'writerTwin';
      state.permissions = roles[state.role];
      if (hide) await visibleFixture(page);
      hold.release.resolve();
      if (hide) await expectNoPrivateFlash(state, after);
      else {
        await page
          .getByRole('alert')
          .filter({ hasText: 'Сотрудник или права доступа изменились' })
          .waitFor();
        assert.equal(
          await page.locator('#context-heading,#assets-heading').count(),
          0,
        );
        assert.ok(
          state.requests
            .slice(after)
            .some((x) => x.path === '/v1/staff/auth/me/permissions'),
        );
        assert.equal(
          state.requests
            .slice(after)
            .some((x) => x.path.includes('/catalog/products')),
          false,
        );
      }
      assert.equal(
        state.requests
          .slice(after)
          .some((x) => x.method === 'POST' || x.method === 'PUT'),
        false,
        'Stale actor command was dispatched after CSRF',
      );
      assert.equal(
        uploads.length,
        2,
        'Only the original deliberate exact upload/replay may reach the fixture',
      );
    } finally {
      hold.release.resolve();
      await page.context().close();
    }
  }
  return 2;
}
async function visual(page, name) {
  for (const width of [1440, 768, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      `Horizontal overflow ${name} ${width}`,
    );
    assert.equal(
      await page.locator('iframe,embed,object').count(),
      0,
      'No document embedding',
    );
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `${name}-${width}.png`),
        fullPage: true,
        animations: 'disabled',
      });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}
const assetCard = (page, ref) =>
  page.getByRole('listitem').filter({ hasText: 'SRC.' + ref });
const fieldset = (page, name) => page.getByRole('group', { name });
try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const w = (await open('writer', { deep: false })).page;
  assert.equal(
    await button(w, 'Опубликовать редакцию с паспортами').count(),
    0,
  );
  assert.equal(await button(w, 'Отозвать…').count(), 0);
  assert.equal(await button(w, 'Показать историю').count(), 0);
  assert.equal(
    await button(w, 'Сохранить состав черновика').isEnabled(),
    false,
  );
  await visual(w, 'writer');
  await w.getByLabel('Оригинал PDF').setInputFiles({
    name: 'synthetic-fixture.pdf',
    mimeType: 'application/pdf',
    buffer: PDF,
  });
  await w.getByLabel('Происхождение документа').selectOption('OWNED');
  await w.getByLabel('Ссылка на источник (ID)').fill('SRC.NEW');
  await w.getByLabel('Ссылка на основание прав (ID)').fill('RIGHTS.NEW');
  await button(w, 'Загрузить в карантин').click();
  await w
    .getByRole('alert')
    .filter({ hasText: 'Не удалось получить подтверждённый ответ' })
    .waitFor();
  await button(w, 'Повторить ту же загрузку').waitFor();
  assert.equal(uploads.length, 1);
  assert.equal(
    await w.getByLabel('Ссылка на источник (ID)').isEnabled(),
    false,
  );
  await visual(w, 'upload-retry');
  await button(w, 'Повторить ту же загрузку').click();
  await w
    .getByRole('status')
    .filter({ hasText: 'принят в карантин' })
    .waitFor();
  assert.equal(uploads.length, 2);
  await assetCard(w, 'NEW').waitFor();
  assert.equal(
    await assetCard(w, 'NEW')
      .getByRole('button', { name: 'Скачать PDF' })
      .count(),
    0,
  );
  await assetCard(w, 'PASSPORT.02')
    .getByRole('button', { name: 'Добавить как паспорт' })
    .focus();
  await w.keyboard.press('Enter');
  assert.equal(await button(w, 'Сохранить состав черновика').isEnabled(), true);
  await button(w, 'Сохранить состав черновика').click();
  await w.getByText('Данные требуют сверки').waitFor();
  assert.equal(writes.length, 1);
  assert.equal(
    await button(w, 'Сохранить состав черновика').isEnabled(),
    false,
  );
  await button(w, 'Обновить карточку').click();
  await w.getByText('Версия 8', { exact: true }).waitFor();
  await assetCard(w, 'PASSPORT.02')
    .getByRole('button', { name: 'Добавить как паспорт' })
    .click();
  await w.getByLabel('Название паспорта').last().fill('Паспорт монтажа');
  await button(w, 'Сохранить состав черновика').click();
  await w
    .getByRole('status')
    .filter({ hasText: 'Состав черновика сохранён' })
    .waitFor();
  await w.getByText('Версия 9', { exact: true }).waitFor();
  await button(w, 'Отправить редакцию на проверку').click();
  await w.getByText('Версия 10', { exact: true }).waitFor();
  assert.equal(writes.filter((x) => x.op === 'publish').length, 0);
  await w.context().close();
  for (const role of ['approveOnly', 'publishOnly']) {
    const denied = await open(role);
    assert.equal(
      await button(denied.page, 'Опубликовать редакцию с паспортами').count(),
      0,
    );
    await denied.page.context().close();
  }
  const pub = (await open('publisher')).page;
  assert.equal(await button(pub, 'Загрузить в карантин').count(), 0);
  assert.equal(await button(pub, 'Сохранить состав черновика').count(), 0);
  assert.equal(await button(pub, 'Отозвать…').count(), 0);
  assert.equal(
    await button(pub, 'Опубликовать редакцию с паспортами').isEnabled(),
    false,
  );
  // Synthetic response advances status only; not a scanner execution or proof of admission.
  assets = assets.map((x) =>
    x.assetId === Q ? { ...x, status: 'ELIGIBLE' } : x,
  );
  await button(pub, 'Обновить карточку').click();
  await pub
    .getByText('Серверное состояние обновлено.', { exact: true })
    .waitFor();
  await visual(pub, 'publisher');
  const first = fieldset(pub, 'Паспорт изделия · версия 2026'),
    second = fieldset(pub, 'Паспорт монтажа');
  await first
    .getByLabel('Ссылка на подтверждение прав (ID)')
    .fill('CONFIRM.ONE');
  await first.getByLabel('Срок действия прав').selectOption('FINITE');
  await first
    .getByLabel('Дата и время окончания (UTC)')
    .fill('2099-12-31T12:00');
  await first.getByRole('checkbox').check();
  await second
    .getByLabel('Ссылка на подтверждение прав (ID)')
    .fill('CONFIRM.TWO');
  await second.getByLabel('Срок действия прав').selectOption('PERPETUAL');
  assert.equal(
    await button(pub, 'Опубликовать редакцию с паспортами').isEnabled(),
    false,
  );
  await second.getByRole('checkbox').check();
  await visual(pub, 'publisher-confirmed');
  await button(pub, 'Опубликовать редакцию с паспортами').click();
  await pub.getByText('Версия 11', { exact: true }).waitFor();
  assert.equal(writes.filter((x) => x.op === 'publish').length, 1);
  await pub.context().close();
  const reader = (await open('viewer')).page;
  assert.equal(await button(reader, 'Загрузить в карантин').count(), 0);
  assert.equal(await button(reader, 'Отозвать…').count(), 0);
  assert.equal(await button(reader, 'Показать историю').count(), 0);
  await visual(reader, 'viewer-published');
  const transfer = reader.waitForEvent('download');
  await assetCard(reader, 'PASSPORT.01')
    .getByRole('button', { name: 'Скачать PDF' })
    .click();
  const downloaded = await transfer;
  assert.equal(downloaded.suggestedFilename(), 'document-' + A + '.pdf');
  assert.deepEqual(await readFile(await downloaded.path()), PDF);
  downloadFailure = true;
  let extraDownload = false;
  reader.on('download', () => {
    extraDownload = true;
  });
  await assetCard(reader, 'PASSPORT.01')
    .getByRole('button', { name: 'Скачать PDF' })
    .click();
  await reader
    .getByRole('alert')
    .filter({ hasText: 'Сервис временно недоступен' })
    .waitFor();
  assert.equal(extraDownload, false);
  downloadFailure = false;
  await reader.context().close();
  const rev = (await open('revoker')).page;
  assert.equal(await button(rev, 'Загрузить в карантин').count(), 0);
  assert.equal(
    await button(rev, 'Опубликовать редакцию с паспортами').count(),
    0,
  );
  await assetCard(rev, 'PASSPORT.01')
    .getByRole('button', { name: 'Отозвать…' })
    .click();
  assert.equal(await button(rev, 'Подтвердить отзыв').isEnabled(), false);
  await rev
    .getByLabel('Причина отзыва (внутренняя)')
    .fill('Синтетическая причина отзыва');
  assert.equal(await button(rev, 'Подтвердить отзыв').isEnabled(), false);
  await rev.getByRole('checkbox').check();
  await visual(rev, 'revoker');
  await button(rev, 'Подтвердить отзыв').click();
  await rev
    .getByRole('status')
    .filter({ hasText: 'Оригинал отозван' })
    .waitFor();
  await assetCard(rev, 'PASSPORT.01')
    .getByText('Отозван', { exact: true })
    .first()
    .waitFor();
  assert.equal(
    await assetCard(rev, 'PASSPORT.01')
      .getByRole('button', { name: 'Скачать PDF' })
      .count(),
    0,
  );
  await rev.context().close();
  const log = (await open('auditor')).page;
  await button(log, 'Показать историю').click();
  await log
    .getByRole('region', { name: 'История документов' })
    .getByText('2026-12-27 12:34:56.123456 UTC', { exact: false })
    .waitFor();
  await log.context().close();
  for (const role of ['productOnly', 'docsOnly']) {
    const denied = await open(role);
    assert.equal(
      denied.requests.some((x) => x.path.includes('/catalog/products')),
      false,
    );
    await denied.page.context().close();
  }
  const recheck = await open('viewer');
  recheck.permissions = roles.productOnly;
  await recheck.page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
  await recheck.page
    .getByRole('heading', { name: 'Раздел недоступен' })
    .waitFor();
  assert.equal(
    await recheck.page
      .getByRole('heading', { name: 'Автоматический выключатель STDU · 24 В' })
      .count(),
    0,
  );
  await recheck.page.context().close();
  const visibilityRaces = await verifyVisibilityRaces();
  const csrfActorRaces = await verifyCsrfActorRaces();
  assert.equal(
    allRequests.some(
      (x) =>
        x.method === 'HEAD' ||
        x.path.includes('/v2/public/') ||
        x.path.endsWith('/review'),
    ),
    false,
  );
  assert.deepEqual(
    writes.map((x) => x.op),
    ['draft', 'draft', 'submit', 'publish', 'revoke'],
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      fixture: 'MOCKED_HTTP_ONLY',
      roles: states.map((x) => x.role),
      uploads: uploads.length,
      exactReplay: true,
      visibilityRaces,
      csrfActorRaces,
      privateFlash: false,
      writes: writes.map((x) => x.op),
      requests: allRequests.length,
      viewport: [1440, 768, 360],
      embedding: false,
      errors,
      verdict: 'PASS',
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      fixture: 'MOCKED_HTTP_ONLY',
      errors,
      requests: allRequests.map((x) => [x.role, x.method, x.path]),
      writes: writes.map((x) => x.op),
    }),
  );
  throw error;
} finally {
  await browser.close();
}
