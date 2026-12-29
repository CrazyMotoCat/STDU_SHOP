// Final synthetic E2E: real public Next development gate (production remains
// disabled), published catalogue search→product→RFQ→guest upload→real staff
// API→actual scanner/parser confirmed by owner→current technical handoff.
// No route.fulfill, fixture catalogue adapter, external site or customer data.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startBrowserRelay } from './m46-browser-relay.mjs';
import { imagePdf } from './m46-public-fixture.mjs';
import { stagePublicDev } from './m46-public-dev-stage.mjs';
import { csv, engineerEmail, engineerId } from './m46-synthetic.mjs';
const web = 'http://127.0.0.1:3000',
  api = 'http://127.0.0.1:3001';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = (x) => createHash('sha256').update(x).digest('hex');
const marker = (name, data) =>
  writeFileSync('/tmp/m46-browser-' + name, JSON.stringify(data), {
    flag: 'wx',
    mode: 0o600,
  });
async function waitMarker(name) {
  const end = Date.now() + 300000;
  const path = '/tmp/m46-browser-' + name;
  while (Date.now() < end) {
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
    await delay(200);
  }
  throw new Error('marker timeout');
}
const password = process.env.M46_ENGINEER_PASSWORD;
let stage = 'startup',
  relay,
  next,
  browser;
function step(value) {
  stage = value;
  console.log('M46_PUBLIC_STAGE:' + value);
}
async function result(response, code = 200) {
  assert.equal(response.status(), code);
  return (await response.json()).data;
}
const headers = { Origin: web };
async function get(c, path, status = 200) {
  const r = await c.request.get(api + path, { headers });
  assert.equal(r.status(), status);
  return status === 200 ? result(r) : null;
}
async function command(c, path, body, version, status = 200, method = 'POST') {
  const csrf = await get(c, '/v1/staff/auth/csrf');
  const response = await c.request.fetch(api + path, {
    method,
    headers: {
      ...headers,
      'X-CSRF-Token': csrf.token,
      'Idempotency-Key': randomUUID(),
      ...(version === undefined ? {} : { 'If-Match': '"' + version + '"' }),
    },
    data: body,
  });
  assert.equal(response.status(), status);
  return status === 200 ? result(response) : null;
}
async function login() {
  const c = await browser.newContext();
  await command(c, '/v1/staff/auth/login', { email: engineerEmail, password });
  await get(c, '/v1/staff/auth/me');
  return c;
}
async function ready() {
  const end = Date.now() + 100000;
  while (Date.now() < end) {
    if (next.exitCode !== null) throw new Error('Next exited');
    try {
      if (
        (await fetch(web + '/catalog', { signal: AbortSignal.timeout(10000) }))
          .ok
      )
        return;
    } catch {
      /* Wait for actual dev compile/server, not a substitute. */
    }
    await delay(500);
  }
  throw new Error('Next startup timeout');
}
async function main() {
  assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
  relay = await startBrowserRelay('browser');
  const devWeb = await stagePublicDev('/repo', '/m46-dev');
  // Isolated dev-only RFQ flag; this process does not set the fixture adapter.
  next = spawn(
    process.execPath,
    [
      '/repo/apps/web/node_modules/next/dist/bin/next',
      'dev',
      '--webpack',
      '--hostname',
      '127.0.0.1',
      '--port',
      '3000',
    ],
    {
      cwd: devWeb,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: '/tmp',
        TMPDIR: '/tmp',
        LANG: 'C.UTF-8',
        NODE_ENV: 'development',
        CI: '1',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_PUBLIC_M46_SPECIFICATIONS: 'v1',
        NEXT_PUBLIC_API_BASE_URL: api,
        RFQ_API_SUBMISSION_ENABLED: 'true',
        RFQ_PREVIEW_ENABLED: 'true',
      },
      stdio: 'ignore',
    },
  );
  await ready();
  browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage'],
  });
  const guest = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await guest.newPage();
  page.setDefaultTimeout(30000);
  const apiResponses = [],
    outside = new Set(),
    errors = [];
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && u.origin !== web && u.origin !== api)
      outside.add('EXTERNAL_ORIGIN');
  });
  page.on('response', (r) => {
    if (
      r.url().startsWith(api + '/v1/public/') &&
      ['POST', 'PUT'].includes(r.request().method())
    )
      apiResponses.push({
        method: r.request().method(),
        path: new URL(r.url()).pathname,
        status: r.status(),
      });
  });
  step('real published catalog search and product selection');
  assert.equal(
    (
      await page.goto(web + '/catalog', { waitUntil: 'domcontentloaded' })
    ).status(),
    200,
  );
  const filters = page.getByRole('complementary', {
    name: 'Параметры каталога',
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (b) =>
        b.textContent?.trim().startsWith('Фильтры') &&
        Object.keys(b).some((k) => k.startsWith('__reactProps$')),
    ),
  );
  const search = filters.getByRole('searchbox', { name: 'Поиск по каталогу' });
  if (!(await search.isVisible()))
    await filters.getByRole('button', { name: /^Фильтры/ }).click();
  await search.fill('MX17');
  await filters.getByRole('button', { name: 'Найти', exact: true }).click();
  await page.waitForURL(
    (u) => u.pathname === '/catalog' && u.searchParams.get('q') === 'MX17',
  );
  const item = page
    .locator('a[href^="/catalog/product/m46-match-product-a"]')
    .first();
  await item.waitFor({ state: 'visible' });
  await item.click();
  await page.waitForURL(
    (u) => u.pathname === '/catalog/product/m46-match-product-a',
  );
  const published = await page.getByRole('heading', { level: 1 }).innerText();
  assert.match(published, /^Synthetic MX17/);
  const identity = page.getByRole('region', { name: 'Идентификация товара' });
  await identity.getByText('MX17', { exact: true }).waitFor();
  await identity
    .getByRole('link', { name: 'Запросить коммерческое предложение' })
    .click();
  await page.waitForURL(
    (u) =>
      u.pathname === '/request-quote' &&
      u.searchParams.get('kind') === 'equipment',
  );
  const hint = new URL(page.url()).searchParams.get('product');
  assert.equal(hint, 'MX17 — ' + published);
  step('actual guest RFQ and exact positive plus negative files');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (b) =>
        b.textContent?.includes('Отправить в тестовую среду') &&
        Object.keys(b).some((k) => k.startsWith('__reactProps$')),
    ),
  );
  const title = page.getByLabel('Наименование').first();
  assert.equal(await title.inputValue(), hint);
  await page.getByLabel('Количество').first().fill('2,125');
  await page.getByLabel(/Контактное лицо/).fill('M46 final synthetic guest');
  await page.getByLabel('Email').fill('m46-final-guest@example.invalid');
  const pdf = imagePdf();
  const invalidXlsx = Buffer.from('not an XLSX archive', 'ascii');
  const invalidCsv = Buffer.from([0x73, 0x6b, 0x75, 0x2c, 0xff, 0x0a]);
  const files = [
    { name: 'm46-final.csv', mimeType: 'text/csv', buffer: csv },
    { name: 'm46-final-image.pdf', mimeType: 'application/pdf', buffer: pdf },
    {
      name: 'm46-final-invalid.xlsx',
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: invalidXlsx,
    },
    {
      name: 'm46-final-encoding.csv',
      mimeType: 'text/csv',
      buffer: invalidCsv,
    },
  ];
  await page.locator('input[type="file"]').setInputFiles(files);
  const submit = page.getByRole('button', {
    name: 'Отправить в тестовую среду',
  });
  const created = page.waitForResponse(
    (r) =>
      r.url() === api + '/v1/public/inquiries' &&
      r.request().method() === 'POST',
  );
  await submit.click();
  assert.equal((await created).status(), 201);
  const receipt = page.getByText(/Публичный номер:\s*inq-[a-f0-9]{24}/i);
  await receipt.waitFor();
  const ref = (await receipt.innerText()).match(/inq-[a-f0-9]{24}/i)?.[0];
  assert.match(ref ?? '', /^inq-[a-f0-9]{24}$/);
  assert.doesNotMatch(await receipt.innerText(), /[0-9a-f]{8}-[0-9a-f-]{27}/i);
  for (const f of files.slice(0, 2))
    await page
      .getByRole('listitem')
      .filter({ hasText: f.name })
      .getByText(/Принят · карантин до проверки безопасности/)
      .waitFor();
  for (const f of files.slice(2)) {
    const row = page.getByRole('listitem').filter({ hasText: f.name });
    await row
      .getByText(/Сервер (?:не принял файл|отклонил формат файла)/)
      .waitFor();
    await page
      .getByRole('button', { name: 'Продолжить без файла ' + f.name })
      .click();
    await row.getByText('Не приложен').waitFor();
  }
  assert.equal(
    apiResponses.filter(
      (x) =>
        x.method === 'POST' &&
        x.path === '/v1/public/inquiries' &&
        x.status === 201,
    ).length,
    1,
  );
  const puts = apiResponses
    .filter((x) => x.method === 'PUT' && x.path.endsWith('/content'))
    .map((x) => x.status);
  assert.equal(puts.length, 4);
  assert.equal(puts.filter((s) => s === 201).length, 2);
  assert.ok(
    puts.filter((s) => s !== 201).every((s) => [400, 415, 422].includes(s)),
  );
  assert.equal(await page.getByText(/Публичный номер:/).count(), 1);
  const storage = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    indexedDb: (await indexedDB.databases()).length,
    caches: (await caches.keys()).length,
  }));
  assert.deepEqual(storage, { local: 0, session: 0, indexedDb: 0, caches: 0 });
  assert.equal(
    (await guest.cookies()).filter((c) => c.name.startsWith('stdu_staff'))
      .length,
    0,
  );
  await get(guest, '/v1/public/inquiries/' + ref, 404);
  assert.deepEqual([...outside], []);
  assert.deepEqual(errors, []);
  marker('public-uploaded', {
    ref,
    hint,
    csvSha: sha(csv),
    pdfSha: sha(pdf),
    pdfSize: pdf.length,
  });
  // Independent owner reads actual DB and invokes real fixture verifier/ClamD.
  const owner = await waitMarker('public-scanned');
  assert.deepEqual(
    Object.keys(owner).sort(),
    [
      'inquiryId',
      'csvDocumentId',
      'pdfDocumentId',
      'productId',
      'productRevisionId',
    ].sort(),
  );
  for (const v of Object.values(owner)) assert.match(v, uuid);
  const {
    inquiryId,
    csvDocumentId,
    pdfDocumentId,
    productId,
    productRevisionId,
  } = owner;
  assert.notEqual(csvDocumentId, pdfDocumentId);
  const iq = '/v1/staff/inquiries/' + inquiryId;
  const spec = '/v1/staff/specifications/inquiries/' + inquiryId;
  const extraction = (id) => spec + '/documents/' + id + '/extractions';
  await get(guest, iq, 401);
  assert.notEqual(
    (
      await guest.request.get(
        api + iq + '/documents/' + csvDocumentId + '/download',
        { headers },
      )
    ).status(),
    200,
  );
  await guest.close();
  step('real assignment and strict unsupported PDF extraction denial');
  const staff = await login();
  let detail = await get(staff, iq);
  assert.equal(detail.status, 'NEW');
  for (const [method, suffix, body] of [
    ['PATCH', 'manager', { staffUserId: engineerId }],
    [
      'POST',
      'transition',
      { toStatus: 'TRIAGE', reasonCode: 'TRIAGE_STARTED' },
    ],
    ['PATCH', 'engineer', { staffUserId: engineerId }],
  ]) {
    await command(staff, iq + '/' + suffix, body, detail.version, 200, method);
    detail = await get(staff, iq);
  }
  await command(staff, extraction(pdfDocumentId), {}, detail.version, 404);
  await get(staff, iq + '/documents/' + pdfDocumentId + '/download', 404);
  // Actual existing engineer workspace on the same guest-created inquiry:
  // the image-only document visibly has no start control; CSV starts via UI.
  const workbenchPage = await staff.newPage();
  workbenchPage.setDefaultTimeout(45000);
  assert.equal(
    (
      await workbenchPage.goto(web + '/staff/inquiries/' + inquiryId, {
        waitUntil: 'domcontentloaded',
      })
    ).status(),
    200,
  );
  const pdfRow = workbenchPage.getByTestId('spec-document-' + pdfDocumentId);
  await pdfRow.getByText(/application\/pdf.*SCAN_ERROR/).waitFor();
  assert.equal(await pdfRow.getByTestId('spec-start').count(), 0);
  const csvRow = workbenchPage.getByTestId('spec-document-' + csvDocumentId);
  await csvRow.getByText(/text\/csv.*CLEAN/).waitFor();
  const start = csvRow.getByTestId('spec-start');
  await start.waitFor({ state: 'visible' });
  assert.equal(await start.isEnabled(), true);
  const dispatched = workbenchPage.waitForResponse(
    (response) =>
      response.url() === api + extraction(csvDocumentId) &&
      response.request().method() === 'POST',
  );
  await start.click();
  const r = await result(await dispatched);
  await workbenchPage.getByTestId('spec-run-' + r.runId).waitFor();
  await workbenchPage.close();
  assert.equal(r.state, 'COMPLETE');
  assert.equal(r.documentId, csvDocumentId);
  assert.equal(r.candidateCount, 3);
  assert.match(r.runId, uuid);
  const ex = spec + '/extractions/' + r.runId;
  assert.equal((await get(staff, ex)).result.original.sha256, sha(csv));
  const match = ex + '/match-plans';
  let plan = await command(staff, match, {}, 0);
  assert.equal(plan.unresolvedCount, 2);
  for (const ordinal of [2, 3]) {
    const rows = await get(
      staff,
      match + '/' + plan.planId + '/rows?limit=50&afterOrdinal=0',
    );
    const row = rows.find((x) => x.ref.ordinal === ordinal);
    assert.equal(row.status, 'NEEDS_MANUAL_REVIEW');
    assert.equal(row.exactSkuCandidateCount, 2);
    // Exact chosen published product, not an automatically accepted SKU match.
    const chosen = row.exactSkuCandidates.find(
      (x) => x.productId === productId && x.revisionId === productRevisionId,
    );
    assert.ok(chosen);
    plan = await command(
      staff,
      match + '/' + plan.planId + '/decisions',
      {
        ordinal,
        rowDigest: row.ref.candidateDigest,
        kind: 'MANUAL_IDENTIFICATION',
        productId: chosen.productId,
        revisionId: chosen.revisionId,
        modificationEvidence:
          chosen.identity.modification === null
            ? 'CONFIRMED_NONE'
            : 'SPECIFIED',
        confirmedUnitLiteral: 'pcs',
        reason: 'Synthetic final exact published identity checked',
      },
      plan.version,
    );
  }
  assert.equal(plan.unresolvedCount, 0);
  const groups = await get(
    staff,
    match + '/' + plan.planId + '/groups?limit=50',
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].quantityDecimal, '3.375');
  assert.deepEqual(groups[0].memberOrdinals, [2, 3]);
  plan = await command(
    staff,
    match + '/' + plan.planId + '/groups/' + groups[0].id + '/selection',
    { selected: true },
    plan.version,
  );
  step('explicit current technical approval and handoff, no quote');
  const eng = ex + '/engineering';
  let h = await get(staff, eng + '/current');
  assert.equal(h.status, 'NONE');
  h = await command(
    staff,
    eng + '/commands',
    {
      kind: 'CREATE',
      planId: plan.planId,
      revisionDigest: null,
      reason: 'Synthetic final draft',
    },
    h.version,
  );
  assert.equal(h.status, 'DRAFT');
  h = await command(
    staff,
    eng + '/commands',
    {
      kind: 'SUBMIT',
      planId: plan.planId,
      revisionDigest: h.revisionDigest,
      reason: 'Synthetic final submit',
    },
    h.version,
  );
  assert.equal(h.status, 'IN_REVIEW');
  h = await command(
    staff,
    eng + '/approve',
    {
      kind: 'APPROVE',
      planId: plan.planId,
      revisionDigest: h.revisionDigest,
      reason: 'Synthetic final responsible approval',
    },
    h.version,
  );
  assert.equal(h.status, 'APPROVED');
  assert.ok(h.approval);
  const handoff = await command(
    staff,
    eng + '/handoff',
    {
      revisionId: h.revisionId,
      revisionDigest: h.revisionDigest,
      planId: h.planId,
      eventHeadDigest: h.eventHeadDigest,
      inquiryVersion: detail.version,
    },
    h.version,
  );
  assert.deepEqual(await get(staff, eng + '/handoff'), handoff);
  assert.equal(handoff.scope, 'SINGLE_EXTRACTION_RUN');
  assert.equal(handoff.wholeInquiryCoverage, 'NOT_ESTABLISHED');
  assert.equal(handoff.eligibleForQuote, false);
  assert.equal(handoff.documentId, csvDocumentId);
  assert.equal(handoff.source.sha256, sha(csv));
  assert.equal(handoff.lines.length, 2);
  await get(staff, iq + '/documents/' + csvDocumentId + '/download', 404);
  // Preserve only a genuinely revoked synthetic cookie in confined runner memory
  // for the restored API denial. It is never printed or included in the ledger.
  const cookie = (await staff.cookies()).find(
    (x) => x.name === 'stdu_staff_dev',
  )?.value;
  assert.match(cookie ?? '', /^[A-Za-z0-9_-]{43}$/);
  await command(staff, '/v1/staff/auth/logout', {});
  await get(staff, '/v1/staff/auth/me', 401);
  const replay = await browser.newContext();
  await replay.addCookies([
    { name: 'stdu_staff_dev', value: cookie, url: api, httpOnly: true },
  ]);
  await get(replay, '/v1/staff/auth/me', 401);
  await replay.close();
  marker('public-complete', {
    inquiryId,
    documentId: csvDocumentId,
    runId: r.runId,
    receiptDigest: handoff.handoffDigest,
    sourceSha: sha(csv),
    revokedCookie: cookie,
  });
  await staff.close();
  console.log('M46_PUBLIC_PASS');
}
try {
  await main();
} catch (e) {
  console.error(
    'M46_PUBLIC_FAILURE:' +
      stage +
      ':' +
      (e?.name ?? 'Error') +
      ':' +
      [...(e?.stack ?? '').matchAll(/m46-public-final-check\.mjs:(\d+):\d+/g)]
        .map((x) => x[1])
        .join(','),
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (next && next.exitCode === null) {
    next.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => next.once('exit', resolve)),
      delay(3000),
    ]);
    if (next.exitCode === null) next.kill('SIGKILL');
  }
  await relay?.();
}
