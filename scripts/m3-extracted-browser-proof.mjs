// M3 positive browser witness in one owner-attested disposable synthetic profile.
// Creates no fixture, permission or plan. No original file reads or HTTP mocks.
// The orchestrator is separately responsible for real scanner/parser provenance,
// a scoped before/after PostgreSQL comparison, and exact resource cleanup.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const WEB = 'http://127.0.0.1:3000';
const API = 'http://127.0.0.1:3001';
const route = '/staff/suppliers/offers';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
export const sources = {
  csv: {
    collection: 'extractions',
    ordinal: 3,
    total: 3,
    page: null,
    line: 3,
    sku: 'MX17',
    quantity: '2.25',
    raw: 'MX17,2.25,pcs\n',
    sourceCell: 'field:1',
    rowHash: 'fd76c437e77965357478e8a3373021c21faa7944bd7b4e34f9873362e890b1be',
    size: 47,
    sha: 'c1ca850f50bcf3f016a450d743ebe2b6817f4eac7175364231b8cb35f17acbb1',
  },
  pdf: {
    collection: 'pdf-extractions',
    ordinal: 4,
    total: 4,
    page: 2,
    line: 2,
    sku: 'MX18-0',
    quantity: '2.125',
    raw: 'MX18-0 | 2.125 | pcs',
    sourceCell: 'P2:L2:C1',
    rowHash: '7197df3819619d800e697ae150dc8f3f1e353464a1d13bc46697b0f352fcc914',
    size: 967,
    sha: '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
  },
};
function keys(value, expected) {
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort());
}
export function fixture(value) {
  keys(value, [
    'format',
    'inquiryId',
    'documentId',
    'runId',
    'planId',
    'offers',
  ]);
  assert.ok(value.format === 'csv' || value.format === 'pdf');
  assert.ok(Array.isArray(value.offers));
  assert.deepEqual(value.offers.map((o) => o.currency).sort(), ['CNY', 'RUB']);
  const ids = [value.inquiryId, value.documentId, value.runId, value.planId];
  for (const offer of value.offers) {
    keys(offer, ['id', 'revisionId', 'currency']);
    ids.push(offer.id, offer.revisionId);
  }
  for (const id of ids) assert.match(id, uuid);
  assert.equal(new Set(ids).size, ids.length);
  return value;
}
export function verifyRun(f, run) {
  const s = sources[f.format];
  assert.equal(run.runId, f.runId);
  assert.equal(run.documentId, f.documentId);
  assert.equal(run.state, 'COMPLETE');
  assert.equal(run.candidateCount, s.total);
  assert.equal(run.result.status, 'CANDIDATES_ONLY');
  assert.deepEqual(run.result.original, {
    sha256: s.sha,
    size_bytes: s.size,
    format: f.format.toUpperCase(),
  });
  assert.equal(run.result.page_count, s.page);
  if (f.format === 'pdf') {
    assert.equal(run.profile, 'PDF-TEXT-1');
    assert.match(run.scanReceiptSha256, hash);
    assert.equal(
      run.manifestSha256,
      '3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd',
    );
  }
}
export function verifyPlan(f, p) {
  assert.equal(p.planId, f.planId);
  assert.equal(p.runId, f.runId);
  assert.equal(p.status, 'PROPOSALS_ONLY');
  assert.equal(p.version, 1); // new manually prepared plan; never refreshed by M3.
  assert.equal(p.isHead, true);
  assert.equal(p.needsRefresh, false);
  assert.equal(p.rowCount, sources[f.format].total);
}
export function verifyRows(f, rows) {
  const s = sources[f.format];
  assert.ok(Array.isArray(rows));
  assert.deepEqual(
    rows.map((r) => r.ref.ordinal),
    Array.from({ length: s.total }, (_, i) => i + 1),
  );
  const row = rows[s.ordinal - 1],
    c = row.candidate;
  assert.equal(c.ordinal, row.ref.ordinal);
  assert.equal(row.status, 'NEEDS_MANUAL_REVIEW');
  assert.equal(row.catalog, null);
  assert.equal(row.rowConfirmationRef, null);
  assert.equal(row.exactSkuCandidateCount, 0);
  assert.deepEqual(row.exactSkuCandidates, []);
  assert.equal(row.manualDecision, null);
  assert.match(row.ref.sourceDigest, hash);
  assert.equal(row.ref.candidateDigest, s.rowHash);
  assert.equal(c.row_kind, 'DATA');
  assert.deepEqual(row.ref.coordinate, {
    page: s.page,
    sheet: null,
    row_start: s.line,
    row_end: s.line,
  });
  assert.deepEqual(c.coordinate, row.ref.coordinate);
  assert.equal(c.original_text, s.raw);
  assert.equal(row.skuCellCoordinate, s.sourceCell);
  const cell = c.original_cells.find((x) => x.coordinate === s.sourceCell);
  assert.equal(cell.kind, 'TEXT');
  assert.equal(cell.value.trim(), s.sku);
  assert.deepEqual(c.parsed_fields, {
    name: null,
    sku: s.sku,
    unit: 'pcs',
    quantity_decimal: s.quantity,
    notes: null,
  });
}
export function verifyOffers(f, rows) {
  // A deliberately empty catalogue and exactly two independently created offers.
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((r) => r.supplierId)).size, 2);
  assert.equal(new Set(rows.map((r) => r.supplierName)).size, 2);
  return f.offers.map((known) => {
    const row = rows.find((x) => x.id === known.id),
      rev = row?.currentRevision;
    assert.ok(row && rev);
    assert.match(row.supplierId, uuid);
    assert.ok(typeof row.supplierName === 'string' && row.supplierName.trim());
    assert.equal(row.state, 'ACTIVE');
    assert.equal(row.catalogProductId, null);
    assert.equal(row.matchStatus, 'UNMATCHED');
    assert.equal(rev.id, known.revisionId);
    assert.equal(rev.origin, 'MANUAL');
    assert.equal(rev.manufacturerName, 'M3 File Test');
    assert.equal(rev.originalPartNumber, sources[f.format].sku);
    assert.equal(rev.modificationEvidence, 'CONFIRMED_NONE');
    assert.equal(rev.modification, null);
    const cny = known.currency === 'CNY';
    assert.equal(rev.currency, known.currency);
    assert.equal(rev.purchaseCost, cny ? '14.25' : '980');
    assert.equal(rev.leadTimeText, cny ? '5 дней' : null);
    assert.equal(row.freshness, cny ? 'CURRENT' : 'STALE');
    assert.equal(rev.sourceObservedAt, '2021-01-02T03:04:05.123456Z');
    return {
      name: row.supplierName,
      price: rev.purchaseCost,
      currency: rev.currency,
      cny,
    };
  });
}
async function data(res) {
  assert.equal(res.status(), 200);
  return (await res.json()).data;
}
export async function inspectPage(page, f) {
  fixture(f);
  assert.equal(page.url(), WEB + route);
  const source = sources[f.format],
    input = (name) => page.getByRole('combobox', { name, exact: true });
  const collection =
    '/v1/staff/specifications/inquiries/' +
    f.inquiryId +
    '/' +
    source.collection;
  const detail = collection + '/' + f.runId,
    head = detail + '/match-plans/current',
    rows = detail + '/match-plans/' + f.planId + '/rows';
  const collected = [],
    violations = [];
  let apiReads = 0;
  const permitted = new Set([
    '/v1/staff/auth/me',
    '/v1/staff/auth/me/permissions',
    '/v1/staff/auth/csrf',
    '/v1/staff/inquiries',
    '/v1/staff/suppliers',
    '/v1/staff/supplier-offers',
    '/v1/staff/catalog/brands',
    collection,
    detail,
    head,
    rows,
  ]);
  const onRequest = (req) => {
    const url = new URL(req.url());
    if (!['http:', 'https:'].includes(url.protocol)) return;
    if (
      ![WEB, API].includes(url.origin) ||
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) ||
      url.search.includes(source.sku)
    ) {
      violations.push('unexpected request');
      return;
    }
    if (url.origin === API) {
      if (!permitted.has(url.pathname)) violations.push('unexpected API route');
      if (req.method() !== 'OPTIONS') apiReads++;
    } else if (
      !url.pathname.startsWith('/_next/') &&
      !['/favicon.ico', '/icon.svg'].includes(url.pathname) &&
      !url.pathname.startsWith('/staff/suppliers') &&
      !url.pathname.startsWith('/staff/inquiries') &&
      url.pathname !== '/staff'
    ) {
      violations.push('unexpected web route');
    }
  };
  const onResponse = (res) => {
    const url = new URL(res.url());
    if (url.origin === API && res.request().method() === 'GET')
      collected.push({ path: url.pathname, res, query: url.searchParams });
  };
  const fail = () => violations.push('unexpected page error or download');
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('pageerror', fail);
  page.on('download', fail);
  try {
    await page
      .getByRole('button', { name: 'По строке заявки', exact: true })
      .click();
    await page.getByRole('button', { name: 'Из файла', exact: true }).click();
    await input('Номер доступной заявки').selectOption(f.inquiryId);
    await input('Профиль источника').selectOption(f.format);
    await input('Завершённый запуск').selectOption(f.runId);
    await input('План сопоставления').selectOption(f.planId);
    await input('Позиция в извлечении').selectOption(String(source.ordinal));
    await page
      .getByText('Наименование в результате не указано', { exact: true })
      .waitFor();
    await page.getByText(source.sku, { exact: true }).waitFor();
    await page.getByText(source.quantity + ' pcs', { exact: true }).waitFor();
    await page
      .getByText(
        source.page
          ? 'Страница ' + source.page + ' · строка ' + source.line
          : 'Строка CSV ' + source.line,
        { exact: true },
      )
      .waitFor();
    await page
      .getByText('0 точных кандидатов в плане', { exact: true })
      .waitFor();
    const begin = collected.length;
    await page
      .getByRole('button', {
        name: 'Сравнить предложения без связи',
        exact: true,
      })
      .click();
    const offers = page.getByRole('region', {
      name: 'Предложения без связи с каталогом',
    });
    await offers.getByText(/^Загружено предложений: 2(?:\s|$)/).waitFor();
    const inScope = collected.slice(begin);
    const i = inScope.findIndex(
      (x) =>
        x.path === '/v1/staff/supplier-offers' &&
        x.query.get('matchStatus') === 'UNMATCHED',
    );
    assert.ok(i >= 0);
    const resp = inScope[i];
    assert.deepEqual(Object.fromEntries(resp.query), {
      limit: '50',
      sortBy: 'purchaseCost',
      sortDirection: 'ASC',
      matchStatus: 'UNMATCHED',
    });
    const found = verifyOffers(f, await data(resp.res));
    // Both sides of the actual offer read must confirm exactly the same retained
    // run/current plan/selected row, not just some unrelated green M4 request.
    const first = new Map();
    for (const range of [inScope.slice(0, i), inScope.slice(i + 1)]) {
      for (const [path, check] of [
        [detail, verifyRun],
        [head, verifyPlan],
        [rows, verifyRows],
      ]) {
        const observed = range.filter((x) => x.path === path);
        assert.ok(observed.length > 0, 'missing retained read');
        for (const x of observed) {
          const value = await data(x.res);
          check(f, value);
          if (first.has(path)) assert.deepEqual(value, first.get(path));
          else first.set(path, value);
        }
      }
    }
    const search = offers.getByRole('searchbox', {
      name: 'Поиск среди загруженных предложений',
    });
    const filterStart = apiReads;
    const visibleNames = () =>
      offers.getByRole('rowheader').locator('strong').allTextContents();
    // Require a genuine local 2→1→0→2 change; just filling a field while both
    // rows stay present would not prove the filter (or no wire fetch).
    for (const [text, expected] of [
      [found[0].name, [found[0].name]],
      ['M3-NO-SUCH-LOCAL-OFFER-998', []],
      [source.sku, found.map((o) => o.name)],
    ]) {
      await search.fill(text);
      await offers
        .getByText('Загружено предложений: 2 · показано: ' + expected.length, {
          exact: true,
        })
        .waitFor();
      assert.deepEqual((await visibleNames()).sort(), [...expected].sort());
      assert.equal(apiReads, filterStart);
    }
    for (const { name, price, currency, cny } of found) {
      const row = offers
        .getByRole('table', { name: 'Предложения: ' + currency })
        .getByRole('row')
        .filter({ hasText: name });
      await row.getByText(price + ' ' + currency, { exact: true }).waitFor();
      await row
        .getByText(cny ? 'Цена актуальна' : 'Цена устарела', { exact: true })
        .waitFor();
      await row
        .getByText('2021-01-02 03:04:05.123456 UTC', { exact: true })
        .waitFor();
      assert.equal(
        (
          await row
            .getByText('Срок поставки', { exact: true })
            .locator('..')
            .innerText()
        )
          .replace(/\s+/gu, ' ')
          .trim(),
        'Срок поставки ' + (cny ? '5 дней' : 'Не указан'),
      );
    }
    assert.equal(await offers.getByRole('table').count(), 2);
    assert.equal(page.url(), WEB + route);
    assert.deepEqual(violations, []);
    return {
      format: f.format,
      ordinal: source.ordinal,
      offers: 2,
      currencies: ['CNY', 'RUB'],
      businessWrites: 0,
    };
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('pageerror', fail);
    page.off('download', fail);
  }
}

async function main() {
  let relay,
    next,
    browser,
    context,
    stage = 'fixture';
  try {
    const f = fixture(JSON.parse(readFileSync(0, 'utf8')));
    assert.equal(process.env.NEXT_PUBLIC_M46_SPECIFICATIONS, 'v1');
    assert.equal(
      process.env.NEXT_PUBLIC_M46_PDF_POSITIVE,
      f.format === 'pdf' ? 'sealed-synthetic-v1' : undefined,
    );
    assert.ok(
      !Object.keys(process.env).some(
        (k) =>
          k.includes('DATABASE_URL') ||
          /M46_.*(TOKEN|PASSWORD|SECRET|KEY)/u.test(k),
      ),
    );
    const password = process.env.M3_FILE_READER_PASSWORD;
    assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: '/tmp',
      TMPDIR: '/tmp',
      LANG: 'C.UTF-8',
      NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1',
      PORT: '3000',
      NEXT_TELEMETRY_DISABLED: '1',
      PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
    };
    stage = 'startup';
    const { startBrowserRelay } = await import('./m46-browser-relay.mjs');
    const { chromium } = await import('playwright');
    relay = await startBrowserRelay('browser');
    next = spawn(
      process.execPath,
      ['/repo/apps/web/.next/standalone/apps/web/server.js'],
      { cwd: '/repo/apps/web/.next/standalone', env, stdio: 'ignore' },
    );
    for (const end = Date.now() + 60000; ;) {
      assert.ok(
        next.exitCode === null && Date.now() < end,
        'next startup failed',
      );
      try {
        if (
          (await fetch(WEB + route, { signal: AbortSignal.timeout(1500) }))
            .status === 200
        )
          break;
      } catch {
        /* only the owned Next listener is retried */
      }
      await delay(200);
    }
    browser = await chromium.launch({ env });
    context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    // Only deny off-origin traffic; real loopback requests are never fulfilled or modified.
    let outside = 0;
    await context.route(
      (url) =>
        ['http:', 'https:'].includes(url.protocol) &&
        ![WEB, API].includes(url.origin),
      async (r) => {
        outside++;
        await r.abort('blockedbyclient');
      },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    stage = 'login';
    const initial = page.waitForResponse(
      (r) => r.url() === API + '/v1/staff/auth/me',
    );
    assert.equal(
      (
        await page.goto(WEB + route, { waitUntil: 'domcontentloaded' })
      ).status(),
      200,
    );
    assert.equal((await initial).status(), 401);
    await page
      .getByLabel('Рабочая почта')
      .fill('m3-file-reader@example.invalid');
    await page.getByLabel('Пароль', { exact: true }).fill(password);
    const granted = page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        r.url() === API + '/v1/staff/auth/me/permissions' &&
        r.status() === 200,
    );
    const login = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url() === API + '/v1/staff/auth/login',
    );
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await data(await login);
    const permissions = await data(await granted);
    assert.deepEqual(
      [...permissions.permissions].sort(),
      [
        'inquiries.documents.read',
        'inquiries.read_all',
        'specifications.read',
        'suppliers.offers.read',
        'suppliers.read',
      ].sort(),
    );
    assert.equal(permissions.passwordChangeRequired, false);
    stage = 'comparison';
    const result = await inspectPage(page, f);
    assert.equal(outside, 0);
    return result;
  } catch (e) {
    // No browser/user content, credentials, IDs or authenticated response bodies in CI logs.
    throw new Error(
      stage + ':' + (e?.name === 'TimeoutError' ? 'TIMEOUT' : 'FAILED'),
      { cause: e },
    );
  } finally {
    try {
      await context?.close();
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          if (next && next.exitCode === null && next.signalCode === null) {
            const stopped = new Promise((resolve) =>
              next.once('exit', resolve),
            );
            next.kill('SIGTERM');
            await Promise.race([stopped, delay(4000)]);
            if (next.exitCode === null && next.signalCode === null) {
              next.kill('SIGKILL');
              await stopped;
            }
          }
        } finally {
          await relay?.();
        }
      }
    }
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log('M3_FILE_BROWSER_OBSERVED:' + JSON.stringify(await main()));
  } catch (e) {
    const safe = /^(fixture|startup|login|comparison):(FAILED|TIMEOUT)$/.test(
      e?.message ?? '',
    )
      ? e.message
      : 'cleanup:FAILED';
    console.error('M3_FILE_BROWSER_FAILURE:' + safe);
    process.exitCode = 1;
  }
}
