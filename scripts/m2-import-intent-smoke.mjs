import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// Real Next/Chromium, intercepted synthetic HTTP only. Never upload real sources.
const origin = new URL(
  process.env.M2_IMPORT_UI_ORIGIN ?? 'http://127.0.0.1:3100',
);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.pathname, '/');
assert.ok(
  origin.port &&
    !origin.username &&
    !origin.password &&
    !origin.search &&
    !origin.hash,
);
const base = origin.origin;
const importsPath = '/v1/staff/catalog/imports';
const actorA = '10000000-0000-4000-8000-000000000001';
const actorB = '10000000-0000-4000-8000-000000000002';
const tokenA = Buffer.alloc(32, 1).toString('base64url');
const tokenB = Buffer.alloc(32, 2).toString('base64url');
const aId = '20000000-0000-4000-8000-000000000001';
const bId = '20000000-0000-4000-8000-000000000002';
const permissions = [
  'catalog.products.read',
  'catalog.products.write',
  'catalog.references.read',
];
const csvA = Buffer.from('Название;Артикул\nУчебный;QA-1\n');
const csvB = Buffer.from('Название;Артикул\nУчебный;QA-2\n');
const xlsxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x11, 0x22]);
const xlsxMime =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const sha = (v) => createHash('sha256').update(v).digest('hex');
const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));
function deferred() {
  let release;
  const promise = new Promise((ok) => {
    release = ok;
  });
  return { promise, release };
}
async function until(check, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + label);
}
function run(id, name, extra = {}) {
  const csv = name.toLowerCase().endsWith('.csv');
  return {
    id,
    originalFilename: name,
    state: 'SOURCE_READY',
    sourceFormat: csv ? 'CSV' : 'XLSX',
    sourceEncoding: csv ? 'UTF-8' : null,
    sourceDelimiter: csv ? ';' : null,
    parserVersion: '1.0.0',
    sourceParseIssues: [],
    version: 1,
    mappingVersion: 0,
    uploadedAt: '2026-01-02T03:04:05.000Z',
    sourceSha256: 'a'.repeat(64),
    rowCounts: {
      total: 2,
      sourceInvalid: 0,
      header: 1,
      ignored: 1,
      invalid: 0,
      ready: 0,
      applied: 0,
      held: 0,
      rejected: 0,
    },
    ...extra,
  };
}
function decodeUpload(req) {
  const type = req.headers()['content-type'] ?? '';
  const match = /boundary=(?:"([^"]+)"|([^; ]+))/.exec(type);
  assert.ok(match, 'multipart boundary');
  const boundary = Buffer.from('--' + (match[1] ?? match[2]));
  const body = req.postDataBuffer();
  assert.ok(body && body.subarray(0, boundary.length).equals(boundary));
  const out = {};
  let pos = boundary.length;
  while (!body.subarray(pos, pos + 2).equals(Buffer.from('--'))) {
    assert.equal(body.subarray(pos, pos + 2).toString(), '\r\n');
    pos += 2;
    const endHeaders = body.indexOf('\r\n\r\n', pos);
    assert.ok(endHeaders >= 0);
    const header = body.subarray(pos, endHeaders).toString();
    const m = /name="([^"]+)"(?:; filename="([^"]*)")?/.exec(header);
    assert.ok(m);
    const dataStart = endHeaders + 4,
      next = body.indexOf(boundary, dataStart);
    assert.ok(next >= 2);
    assert.equal(body.subarray(next - 2, next).toString(), '\r\n');
    const data = body.subarray(dataStart, next - 2);
    assert.equal(out[m[1]], undefined, 'duplicate multipart part');
    out[m[1]] =
      m[2] === undefined
        ? data.toString('utf8')
        : {
            filename: m[2],
            sha256: sha(data),
            bytes: data.length,
            mime: /content-type:\s*([^\r\n]+)/i.exec(header)?.[1],
          };
    pos = next + boundary.length;
  }
  assert.ok(
    out.file &&
      Object.keys(out).every((k) =>
        ['file', 'csvEncoding', 'csvDelimiter'].includes(k),
      ),
  );
  return out;
}

const browser = await chromium.launch({
  headless: true,
  ...(process.env.M2_IMPORT_UI_CHROMIUM
    ? { executablePath: process.env.M2_IMPORT_UI_CHROMIUM }
    : {}),
});
const witnesses = [];
async function scenario(label, test) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const state = {
    actor: actorA,
    token: tokenA,
    permissions: [...permissions],
    uploads: [],
    mutations: [],
    reads: [],
    external: [],
    pageErrors: [],
    dialogs: [],
    accept: true,
    runs: new Map([
      [aId, run(aId, 'A.csv')],
      [bId, run(bId, 'B.csv')],
    ]),
    ledger: new Map(),
    nextMode: 'success',
    holdRows: null,
    holdDetail: null,
    holdCsrf: null,
    holdPermissions: null,
    holdReceipt: null,
    failNextList: false,
  };
  page.on('pageerror', (err) => state.pageErrors.push(err.message));
  page.on('dialog', async (dialog) => {
    state.dialogs.push({
      type: dialog.type(),
      message: dialog.message(),
      accepted: state.accept,
    });
    if (state.accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== base) {
      if (['http:', 'https:'].includes(url.protocol))
        state.external.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith('/fixture/')) return route.continue();
    const path = url.pathname.slice('/fixture'.length),
      method = req.method();
    const respond = (data, status = 200, meta = {}) =>
      route.fulfill({
        status,
        json: {
          data,
          meta: { requestId: '00000000-0000-4000-8000-000000000001', ...meta },
        },
      });
    if (path === '/v1/staff/auth/me')
      return respond({
        id: state.actor,
        email: 'synthetic@example.invalid',
        displayName: 'Учебный сотрудник',
        state: 'ACTIVE',
        passwordChangeRequired: false,
      });
    if (path === '/v1/staff/auth/me/permissions') {
      if (state.holdPermissions) {
        const barrier = state.holdPermissions;
        state.holdPermissions = null;
        barrier.started.release();
        await barrier.wait.promise;
      }
      return respond({
        permissions: state.permissions,
        passwordChangeRequired: false,
      });
    }
    if (path === '/v1/staff/auth/csrf') {
      const token = state.token;
      if (state.holdCsrf) {
        const barrier = state.holdCsrf;
        state.holdCsrf = null;
        barrier.started.release();
        await barrier.wait.promise;
      }
      return respond({ token, context: 'STAFF' });
    }
    if (path === '/v1/staff/auth/login' || path === '/v1/staff/auth/logout')
      return respond({ success: true });
    if (path.endsWith('/categories') || path.endsWith('/brands'))
      return respond([], 200, { nextCursor: null });
    if (path === importsPath && method === 'GET') {
      if (state.failNextList) {
        state.failNextList = false;
        return route.fulfill({
          status: 503,
          json: { code: 'DEPENDENCY_UNAVAILABLE' },
        });
      }
      return respond([...state.runs.values()], 200, { nextCursor: null });
    }
    if (path === importsPath && method === 'POST') {
      const key = req.headers()['idempotency-key'];
      assert.match(key ?? '', /^[0-9a-f-]{36}$/i);
      const payload = decodeUpload(req),
        identity = state.actor + ':' + key;
      const input = {
        key,
        payload,
        actor: state.actor,
        session: state.token === tokenA ? 'first' : 'second',
      };
      state.uploads.push(input);
      if (req.headers()['x-csrf-token'] !== state.token)
        return route.fulfill({ status: 403, json: { code: 'CSRF_INVALID' } });
      const mode = state.nextMode;
      state.nextMode = 'success';
      if (mode === 'definite-reject')
        return route.fulfill({
          status: 400,
          json: { code: 'INVALID_ENCODING' },
        });
      if (mode === 'drop-before') return route.abort('timedout');
      if (mode === 'key-conflict')
        return route.fulfill({
          status: 409,
          json: { code: 'IDEMPOTENCY_KEY_REUSED' },
        });
      let receipt = state.ledger.get(identity);
      if (receipt) {
        if (JSON.stringify(receipt.payload) !== JSON.stringify(payload))
          return route.fulfill({
            status: 409,
            json: { code: 'IDEMPOTENCY_KEY_REUSED' },
          });
      } else {
        const id =
          '30000000-0000-4000-8000-' +
          String(state.ledger.size + 1).padStart(12, '0');
        receipt = {
          payload,
          run: run(id, payload.file.filename, {
            sourceSha256: payload.file.sha256,
            ...(payload.file.filename.toLowerCase().endsWith('.csv')
              ? {
                  sourceEncoding: payload.csvEncoding,
                  sourceDelimiter: payload.csvDelimiter ?? ';',
                }
              : {}),
          }),
        };
        state.ledger.set(identity, receipt);
        state.runs.set(id, receipt.run);
      }
      if (mode === 'commit-timeout') return route.abort('timedout');
      if (mode === 'malformed-receipt')
        return respond({ ...receipt.run, sourceSha256: '0'.repeat(64) }, 201);
      if (mode === 'partial-receipt')
        return respond(
          {
            id: receipt.run.id,
            state: receipt.run.state,
            version: receipt.run.version,
            mappingVersion: receipt.run.mappingVersion,
            sourceSha256: receipt.run.sourceSha256,
          },
          201,
        );
      if (mode === 'unknown-state-receipt')
        return respond({ ...receipt.run, state: 'NOT_A_FROZEN_STATE' }, 201);
      if (mode === 'missing-meta-receipt')
        return route.fulfill({ status: 201, json: { data: receipt.run } });
      if (mode === 'wrong-format-receipt')
        return respond(
          {
            ...receipt.run,
            sourceFormat: 'XLSX',
            sourceEncoding: null,
            sourceDelimiter: null,
            originalFilename: 'other.xlsx',
          },
          201,
        );
      if (mode === 'wrong-encoding-receipt')
        return respond({ ...receipt.run, sourceEncoding: 'WINDOWS-1251' }, 201);
      if (mode === 'wrong-delimiter-receipt')
        return respond({ ...receipt.run, sourceDelimiter: ',' }, 201);
      if (mode === 'progressed-receipt') {
        receipt.run = {
          ...receipt.run,
          state: 'COMPLETED_WITH_ISSUES',
          version: 8,
          mappingVersion: 2,
        };
        state.runs.set(receipt.run.id, receipt.run);
      }
      if (mode === 'held-success') await delay(350);
      if (mode === 'held-receipt') {
        const hold = state.holdReceipt;
        assert.ok(hold);
        state.holdReceipt = null;
        hold.started.release();
        await hold.wait.promise;
      }
      if (mode === 'success-list-failure') state.failNextList = true;
      return respond(receipt.run, 201);
    }
    const parts = path.startsWith(importsPath + '/')
      ? path.slice(importsPath.length + 1).split('/')
      : [];
    if (parts.length) {
      const [id, resource] = parts,
        selected = state.runs.get(id);
      if (!selected)
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
      state.reads.push({ id, resource: resource ?? 'detail', method });
      if (!resource && method === 'GET') {
        if (state.holdDetail?.id === id) {
          const hold = state.holdDetail;
          state.holdDetail = null;
          hold.started.release();
          await hold.wait.promise;
        }
        return respond(selected);
      }
      if (resource === 'rows' && method === 'GET') {
        const second = url.searchParams.get('cursor') === 'second';
        if (state.holdRows?.id === id) {
          const hold = state.holdRows;
          state.holdRows = null;
          hold.started.release();
          await hold.wait.promise;
        }
        const header =
          id === aId
            ? 'НазваниеА'
            : id === bId
              ? 'АртикулБ'
              : 'Учебная колонка';
        const sheetIndex = second ? 1 : 0;
        const data = [1, 2].map((n) => ({
          id: id + '-' + sheetIndex + '-' + n,
          sourceRowNumber: n,
          sheetIndex,
          sheetName: second ? 'Лист два' : null,
          version: 1,
          candidateState: n === 1 ? 'HEADER' : 'IGNORED',
          sourceCells: [
            { columnIndex: 0, rawValue: n === 1 ? header : 'synthetic' },
          ],
          normalizedCandidate: null,
        }));
        return respond(data, 200, { nextCursor: null });
      }
      if (resource === 'mapping' && method === 'PUT') {
        const body = req.postDataJSON();
        state.mutations.push({ id, resource, method, body });
        const updated = {
          ...selected,
          state: 'MAPPED',
          version: selected.version + 1,
          mappingVersion: selected.mappingVersion + 1,
        };
        state.runs.set(id, updated);
        return respond(updated);
      }
    }
    state.mutations.push({ path, method, unexpected: true });
    return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
  });
  try {
    await page.goto(base + '/staff/catalog/imports', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await page.getByRole('heading', { name: 'Ручной импорт' }).waitFor();
    await page.getByRole('button', { name: /^A\.csv/ }).waitFor();
    const storageBefore = await page.evaluate(() => ({
      local: localStorage.length,
      session: sessionStorage.length,
    }));
    const extra = await test(page, state);
    assert.deepEqual(
      await page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
      })),
      storageBefore,
      'no browser storage added for upload identity',
    );
    assert.deepEqual(state.external, [], 'no external requests');
    assert.deepEqual(state.pageErrors, [], 'no page exceptions');
    assert.ok(
      state.mutations.every((m) => !m.unexpected),
      'no unexpected write, apply or publication',
    );
    witnesses.push({ label, pass: true, ...(extra ?? {}) });
  } catch (error) {
    // Never print file bytes, CSRF, user data or actual idempotency keys.
    witnesses.push({
      label,
      pass: false,
      reason: String(error.message)
        .replace(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
          '[uuid]',
        )
        .replace(/[A-Za-z0-9_-]{43}/g, '[token]')
        .slice(0, 350),
      uploads: state.uploads.length,
      distinctKeys: new Set(state.uploads.map((x) => x.key)).size,
      logicalRuns: state.ledger.size,
    });
  } finally {
    await context.close();
  }
}
const selectFile = async (page, bytes = csvA, name = 'retry.csv') =>
  page
    .getByTestId('import-file')
    .setInputFiles({ name, mimeType: 'text/csv', buffer: bytes });
const uploadButton = (page) =>
  page.getByRole('button', { name: 'Загрузить приватно', exact: true });
async function ready(page) {
  await until(() => uploadButton(page).isEnabled(), 'upload available');
}
async function submit(page, state, expectCount) {
  await ready(page);
  await uploadButton(page).click();
  await until(() => state.uploads.length >= expectCount, 'upload HTTP');
}
async function unknown(page) {
  await page.getByRole('alert').first().waitFor({ state: 'visible' });
  await ready(page);
}
async function successful(page) {
  await page
    .getByText(
      'Источник сохранён приватно; его статус безопасности остался UNCHECKED.',
      { exact: true },
    )
    .waitFor();
  await until(
    async () => !(await page.getByTestId('import-file').inputValue()),
    'reset file after definite receipt',
  );
}
function payloadEquals(
  input,
  bytes,
  encoding = 'UTF-8',
  delimiter = undefined,
  name = 'retry.csv',
) {
  assert.deepEqual(input.payload, {
    file: {
      filename: name,
      sha256: sha(bytes),
      bytes: bytes.length,
      mime: 'text/csv',
    },
    csvEncoding: encoding,
    ...(delimiter ? { csvDelimiter: delimiter } : {}),
  });
}

try {
  await scenario(
    'A03 different-run cancel, retain A, deliberate B reset and exact mapping',
    async (page, s) => {
      const a = page.getByRole('button', { name: /^A\.csv/ }),
        b = page.getByRole('button', { name: /^B\.csv/ });
      const column = page.getByLabel('Назначение колонки 1', { exact: true });
      await a.click();
      await page
        .getByText(/НазваниеА/)
        .first()
        .waitFor();
      await column.selectOption('displayName');
      s.accept = false;
      await b.click();
      assert.equal(await column.inputValue(), 'displayName');
      assert.equal(s.reads.filter((r) => r.id === bId).length, 0);
      await a.click();
      await page.getByText(/Версия не изменилась/).waitFor();
      assert.equal(await column.inputValue(), 'displayName');
      s.accept = true;
      await b.click();
      await page
        .getByText(/АртикулБ/)
        .first()
        .waitFor();
      assert.equal(await column.inputValue(), '');
      await column.selectOption('originalPartNumber');
      await page.getByRole('button', { name: 'Сохранить mapping' }).click();
      await page.getByText('Mapping сохранён с контролем версии.').waitFor();
      assert.equal(s.mutations.length, 1);
      assert.equal(s.mutations[0].id, bId);
      assert.equal(
        s.mutations[0].body.sheetMappings[0].columnMappings[0].target,
        'originalPartNumber',
      );
      return { cancelledPreserved: true, bMapping: 'originalPartNumber' };
    },
  );
  await scenario(
    'A03 delayed run response cannot overwrite later selection',
    async (page, s) => {
      const wait = deferred(),
        started = deferred();
      s.holdDetail = { id: aId, wait, started };
      // Two real DOM clicks in the same event-loop turn, before React's busy render.
      await page.evaluate(() => {
        const buttons = [...document.querySelectorAll('button')];
        buttons.find((b) => b.textContent?.startsWith('A.csv'))?.click();
        buttons.find((b) => b.textContent?.startsWith('B.csv'))?.click();
      });
      await Promise.race([
        started.promise,
        delay(8000).then(() => {
          throw Error('A detail request was not observed');
        }),
      ]);
      try {
        await delay(200);
        const bReached = s.reads.some((r) => r.id === bId);
        if (bReached) {
          await page
            .getByText(/АртикулБ/)
            .first()
            .waitFor();
          wait.release();
          await delay(700);
          assert.equal(
            await page.getByText(/НазваниеА/).count(),
            0,
            'late A cannot overwrite B',
          );
          assert.equal(
            await page
              .getByRole('heading', { name: 'B.csv', exact: true })
              .count(),
            1,
          );
        } else {
          assert.ok(
            await page.getByRole('button', { name: /^B\.csv/ }).isDisabled(),
            'busy guard serializes delayed A',
          );
          wait.release();
          await page
            .getByText(/НазваниеА/)
            .first()
            .waitFor();
          await page.getByRole('button', { name: /^B\.csv/ }).click();
          await page
            .getByText(/АртикулБ/)
            .first()
            .waitFor();
        }
        assert.equal(
          await page
            .getByLabel('Назначение колонки 1', { exact: true })
            .inputValue(),
          '',
        );
        return { overlappingRequests: bReached, lateResponseSafe: true };
      } finally {
        wait.release();
      }
    },
  );
  await scenario(
    'A08 actual browser lost response after synthetic commit/reselect/retry',
    async (page, s) => {
      await selectFile(page);
      await page
        .locator('form')
        .filter({ has: page.getByTestId('import-file') })
        .locator('label')
        .filter({ hasText: 'Разделитель' })
        .locator('select')
        .selectOption(';');
      s.nextMode = 'commit-timeout';
      await submit(page, s, 1);
      await unknown(page);
      await page.setViewportSize({ width: 360, height: 900 });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        'mobile pending state fits',
      );
      if (process.env.M2_IMPORT_UI_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.M2_IMPORT_UI_SCREENSHOTS,
            'pending-upload-360.png',
          ),
          fullPage: true,
          animations: 'disabled',
        });
      await page.setViewportSize({ width: 1280, height: 900 });
      if (process.env.M2_IMPORT_UI_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.M2_IMPORT_UI_SCREENSHOTS,
            'pending-upload-1280.png',
          ),
          fullPage: true,
          animations: 'disabled',
        });
      await selectFile(page);
      await submit(page, s, 2);
      await successful(page);
      assert.equal(s.uploads.length, 2);
      assert.equal(
        s.uploads[0].key,
        s.uploads[1].key,
        'same intent must reuse key',
      );
      assert.equal(s.ledger.size, 1, 'one logical import after replay');
      for (const x of s.uploads) payloadEquals(x, csvA, 'UTF-8', ';');
      assert.deepEqual(s.mutations, []);
      return { uploads: 2, uniqueKeys: 1, logicalRuns: 1 };
    },
  );
  await scenario(
    'A08 synchronous double-submit dispatches exactly one upload',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'held-success';
      await page.evaluate(() => {
        const form = document
          .querySelector('[data-testid="import-file"]')
          ?.closest('form');
        form.requestSubmit();
        form.requestSubmit();
      });
      await until(() => s.uploads.length > 0, 'first POST');
      await successful(page);
      await delay(200);
      assert.equal(s.uploads.length, 1);
      assert.equal(s.ledger.size, 1);
      return { uploads: 1 };
    },
  );
  await scenario(
    'A08 different bytes or CSV options/new confirmed intent => new key',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'drop-before';
      await submit(page, s, 1);
      await unknown(page);
      await selectFile(page, csvB);
      s.nextMode = 'drop-before';
      await submit(page, s, 2);
      await unknown(page);
      await page
        .locator('form')
        .filter({ has: page.getByTestId('import-file') })
        .locator('label')
        .filter({ hasText: 'Кодировка' })
        .locator('select')
        .selectOption('WINDOWS-1251');
      await page
        .locator('form')
        .filter({ has: page.getByTestId('import-file') })
        .locator('label')
        .filter({ hasText: 'Разделитель' })
        .locator('select')
        .selectOption(';');
      await submit(page, s, 3);
      await successful(page);
      await selectFile(page, csvB);
      await submit(page, s, 4);
      await successful(page);
      assert.equal(new Set(s.uploads.map((x) => x.key)).size, 4);
      assert.equal(s.ledger.size, 2);
      payloadEquals(s.uploads[0], csvA);
      payloadEquals(s.uploads[1], csvB);
      payloadEquals(s.uploads[2], csvB, 'WINDOWS-1251', ';');
      return { uploads: 4, uniqueKeys: 4, logicalRuns: 2 };
    },
  );
  await scenario(
    'A08 same actor new session does not replay old key or selected bytes',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'commit-timeout';
      await submit(page, s, 1);
      await unknown(page);
      s.token = tokenB;
      await uploadButton(page).click();
      await until(
        async () => !(await page.getByTestId('import-file').inputValue()),
        'new session clears old selected file',
      );
      assert.equal(
        s.uploads.length,
        1,
        'no stale upload in a different session',
      );
      await selectFile(page);
      await submit(page, s, 2);
      await successful(page);
      assert.notEqual(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 2);
      return { noImplicitReplay: true, newExplicitIntent: true };
    },
  );
  await scenario(
    'A08 delayed CSRF then actor switch cannot dispatch previous actor file',
    async (page, s) => {
      await selectFile(page);
      const started = deferred(),
        wait = deferred();
      s.holdCsrf = { started, wait };
      await uploadButton(page).click();
      await Promise.race([
        started.promise,
        delay(7000).then(() => {
          throw Error('CSRF not reached');
        }),
      ]);
      s.actor = actorB;
      s.token = tokenB;
      wait.release();
      await page.getByRole('alert').first().waitFor();
      await delay(300);
      assert.equal(s.uploads.length, 0);
      assert.equal(s.ledger.size, 0);
      return { noCrossActorDispatch: true };
    },
  );
  await scenario(
    'A08 initial bound session rejects same actor switched before first upload',
    async (page, s) => {
      await selectFile(page);
      s.token = tokenB;
      await uploadButton(page).click();
      await until(
        async () => !(await page.getByTestId('import-file').inputValue()),
        'first old session file cleared',
      );
      assert.equal(s.uploads.length, 0);
      assert.equal(s.ledger.size, 0);
      await selectFile(page);
      await submit(page, s, 1);
      await successful(page);
      assert.equal(s.ledger.size, 1);
      return { initialScopeBound: true, explicitNewFileRequired: true };
    },
  );
  for (const changedActor of [true, false]) {
    await scenario(
      changedActor
        ? 'A08 actor switch between profile and effective rights is rejected before upload'
        : 'A08 same actor session switch between profile and effective rights is rejected before upload',
      async (page, s) => {
        await selectFile(page);
        const started = deferred(),
          wait = deferred();
        s.holdPermissions = { started, wait };
        await uploadButton(page).click();
        try {
          await Promise.race([
            started.promise,
            delay(7000).then(() => {
              throw Error('Profile completed, permissions not reached');
            }),
          ]);
          if (changedActor) s.actor = actorB;
          s.token = tokenB;
          wait.release();
          await page
            .getByRole('alert')
            .filter({ hasText: 'Сессия изменилась' })
            .waitFor();
          await page.getByTestId('import-file').waitFor({ state: 'hidden' });
          assert.equal(s.uploads.length, 0);
          assert.equal(s.ledger.size, 0);
          assert.equal(
            await page.getByRole('button', { name: /^A\.csv/ }).count(),
            0,
          );
          return {
            profilePermissionsBracket: true,
            noStalePost: true,
            privateWorkspaceCleared: true,
          };
        } finally {
          wait.release();
        }
      },
    );
  }
  await scenario(
    'A08 definite receipt even if refresh fails, new intent gets fresh key',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'success-list-failure';
      await submit(page, s, 1);
      await until(
        async () => !(await page.getByTestId('import-file').inputValue()),
        'reset file after valid receipt',
      );
      await page.getByRole('alert').first().waitFor();
      await selectFile(page);
      await submit(page, s, 2);
      await successful(page);
      assert.notEqual(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 2);
      return { definitiveReceiptNotRetried: true };
    },
  );
  await scenario(
    'A08 definite initial 400 rejection may start a corrected explicit attempt',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'definite-reject';
      await submit(page, s, 1);
      await unknown(page);
      await page
        .locator('form')
        .filter({ has: page.getByTestId('import-file') })
        .locator('label')
        .filter({ hasText: 'Разделитель' })
        .locator('select')
        .selectOption(';');
      await submit(page, s, 2);
      await successful(page);
      assert.notEqual(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 1);
      return { noRunOnRejection: true };
    },
  );
  await scenario(
    'A08 XLSX byte-identical replay ignores CSV options',
    async (page, s) => {
      const pick = () =>
        page.getByTestId('import-file').setInputFiles({
          name: 'synthetic.xlsx',
          mimeType: xlsxMime,
          buffer: xlsxBytes,
        });
      await pick();
      s.nextMode = 'commit-timeout';
      await submit(page, s, 1);
      await unknown(page);
      await pick();
      await submit(page, s, 2);
      await successful(page);
      assert.equal(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 1);
      for (const x of s.uploads)
        assert.deepEqual(x.payload, {
          file: {
            filename: 'synthetic.xlsx',
            sha256: sha(xlsxBytes),
            bytes: xlsxBytes.length,
            mime: xlsxMime,
          },
        });
      return {
        uploads: 2,
        uniqueKeys: 1,
        logicalRuns: 1,
        xlsxOptionsOmitted: true,
      };
    },
  );
  await scenario(
    'A08 canceled new intent retains unresolved prior key',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'commit-timeout';
      await submit(page, s, 1);
      await unknown(page);
      await selectFile(page, csvB);
      s.accept = false;
      const dialog = page.waitForEvent('dialog');
      await uploadButton(page).click({ noWaitAfter: true });
      await dialog;
      await ready(page);
      assert.equal(s.uploads.length, 1);
      s.accept = true;
      await selectFile(page);
      await submit(page, s, 2);
      await successful(page);
      assert.equal(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 1);
      return { newIntentCancelled: true, logicalRuns: 1 };
    },
  );
  await scenario(
    'A08 malformed success receipt remains unresolved, exact replay',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'malformed-receipt';
      await submit(page, s, 1);
      await unknown(page);
      await submit(page, s, 2);
      await successful(page);
      assert.equal(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 1);
      return { malformedNotTreatedAsSuccess: true, logicalRuns: 1 };
    },
  );
  await scenario(
    'A08 incomplete or wrong-intent full receipts retain one key; progressed valid replay resolves',
    async (page, s) => {
      await selectFile(page);
      await page
        .locator('form')
        .filter({ has: page.getByTestId('import-file') })
        .locator('label')
        .filter({ hasText: 'Разделитель' })
        .locator('select')
        .selectOption(';');
      const invalid = [
        'partial-receipt',
        'unknown-state-receipt',
        'missing-meta-receipt',
        'wrong-format-receipt',
        'wrong-encoding-receipt',
        'wrong-delimiter-receipt',
      ];
      for (const [index, mode] of invalid.entries()) {
        s.nextMode = mode;
        await submit(page, s, index + 1);
        await unknown(page);
        assert.ok(await page.getByTestId('import-file').inputValue());
        assert.equal(s.ledger.size, 1);
        assert.equal(new Set(s.uploads.map((x) => x.key)).size, 1);
        assert.equal(
          s.reads.filter((r) => r.id.startsWith('30000000-')).length,
          0,
        );
      }
      s.nextMode = 'progressed-receipt';
      await submit(page, s, invalid.length + 1);
      await successful(page);
      assert.equal(s.uploads.length, invalid.length + 1);
      assert.equal(new Set(s.uploads.map((x) => x.key)).size, 1);
      assert.equal(s.ledger.size, 1);
      await page
        .getByText(/COMPLETED_WITH_ISSUES · версия 8 · mapping 2/)
        .first()
        .waitFor();
      return {
        rejectedIncompleteAndWrongIntentReceipts: invalid.length,
        progressedReplayAccepted: true,
        uploads: invalid.length + 1,
        uniqueKeys: 1,
        logicalRuns: 1,
      };
    },
  );
  await scenario(
    'A08 frozen key collision cannot silently rotate unchanged intent',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'key-conflict';
      await submit(page, s, 1);
      await unknown(page);
      await uploadButton(page).click();
      await page.getByRole('alert').first().waitFor();
      await ready(page);
      await delay(200);
      assert.equal(s.uploads.length, 1);
      await selectFile(page, csvB);
      await submit(page, s, 2);
      await successful(page);
      assert.notEqual(s.uploads[0].key, s.uploads[1].key);
      assert.equal(s.ledger.size, 1);
      return { unchangedConflictBlocked: true, newIntentExplicit: true };
    },
  );
  await scenario(
    'A08 current role no longer writes, no second POST',
    async (page, s) => {
      await selectFile(page);
      s.nextMode = 'drop-before';
      await submit(page, s, 1);
      await unknown(page);
      s.permissions = s.permissions.filter(
        (p) => p !== 'catalog.products.write',
      );
      await uploadButton(page).click();
      await page.getByRole('alert').first().waitFor();
      await page.getByTestId('import-file').waitFor({ state: 'hidden' });
      assert.equal(s.uploads.length, 1);
      assert.equal(s.ledger.size, 0);
      // Revoked write in the same scope does not resolve the prior ambiguous
      // POST: even without a selected file, navigation still protects intent.
      s.accept = false;
      const dialog = page.waitForEvent('dialog');
      await page
        .getByRole('navigation', { name: 'Разделы каталога' })
        .getByRole('link', { name: 'Товары' })
        .click({ noWaitAfter: true });
      assert.equal((await dialog).type(), 'beforeunload');
      assert.equal(new URL(page.url()).pathname, '/staff/catalog/imports');
      return {
        reauthorizedBeforeDispatch: true,
        unresolvedNavigationProtected: true,
      };
    },
  );
  for (const changedActor of [true, false]) {
    await scenario(
      changedActor
        ? 'A08 actor switch after actual dispatch with committed synthetic receipt'
        : 'A08 same actor new session after actual dispatch with committed synthetic receipt',
      async (page, s) => {
        await selectFile(page);
        const started = deferred(),
          wait = deferred();
        s.holdReceipt = { started, wait };
        s.nextMode = 'held-receipt';
        await uploadButton(page).click();
        await Promise.race([
          started.promise,
          delay(8000).then(() => {
            throw Error('Committed receipt not reached');
          }),
        ]);
        try {
          assert.equal(s.ledger.size, 1);
          assert.equal(s.uploads.length, 1);
          if (changedActor) s.actor = actorB;
          s.token = tokenB;
          wait.release();
          await page
            .getByRole('alert')
            .filter({ hasText: 'Сервер подтвердил загрузку' })
            .waitFor();
          await page
            .getByRole('heading', { name: 'Импорт каталога', exact: true })
            .waitFor();
          await delay(200);
          assert.equal(s.uploads.length, 1);
          assert.equal(s.ledger.size, 1);
          assert.equal(
            await page.getByText('retry.csv', { exact: true }).count(),
            0,
            'previous receipt private file not rendered',
          );
          assert.equal(
            s.reads.filter((r) => r.id.startsWith('30000000-')).length,
            0,
            'no private readback in new scope',
          );
          return {
            definiteReceipt: true,
            staleReceiptNotRendered: true,
            noAutoReplay: true,
          };
        } finally {
          wait.release();
        }
      },
    );
  }
  await scenario(
    'A08 actor switch between post-receipt profile and effective rights never displays committed private run',
    async (page, s) => {
      await selectFile(page);
      const receiptStarted = deferred(),
        receiptWait = deferred();
      const started = deferred(),
        wait = deferred();
      s.holdReceipt = { started: receiptStarted, wait: receiptWait };
      s.nextMode = 'held-receipt';
      await uploadButton(page).click();
      try {
        await Promise.race([
          receiptStarted.promise,
          delay(8000).then(() => {
            throw Error('Committed receipt not reached');
          }),
        ]);
        assert.equal(s.ledger.size, 1);
        s.holdPermissions = { started, wait };
        receiptWait.release();
        await Promise.race([
          started.promise,
          delay(8000).then(() => {
            throw Error('Post-dispatch permission barrier not reached');
          }),
        ]);
        s.actor = actorB;
        s.token = tokenB;
        wait.release();
        await page
          .getByRole('alert')
          .filter({ hasText: 'Сервер подтвердил загрузку' })
          .waitFor();
        await page.getByTestId('import-file').waitFor({ state: 'hidden' });
        assert.equal(s.uploads.length, 1);
        assert.equal(s.ledger.size, 1);
        assert.equal(
          await page.getByText('retry.csv', { exact: true }).count(),
          0,
        );
        assert.equal(
          s.reads.filter((r) => r.id.startsWith('30000000-')).length,
          0,
        );
        return {
          definiteReceipt: true,
          postReceiptBracket: true,
          noPrivateReadback: true,
          noAutoReplay: true,
        };
      } finally {
        receiptWait.release();
        wait.release();
      }
    },
  );
} finally {
  await browser.close();
}
const pass = witnesses.every((w) => w.pass);
console.log(JSON.stringify({ syntheticOnly: true, witnesses, pass }, null, 2));
if (!pass) process.exitCode = 1;
