// Actual production Next / real Nest / PostgreSQL browser acceptance.
// IDs come only from the actual synthetic upload, scanner, parser and DB run.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startBrowserRelay } from './m46-browser-relay.mjs';
import {
  engineerId,
  engineerEmail,
  otherEmail,
  catalogAdminEmail,
  specReaderEmail,
  assignedReaderEmail,
  noApproveEmail,
  csv,
  documentIdPattern as uuid,
} from './m46-synthetic.mjs';
const WEB = 'http://127.0.0.1:3000',
  API = 'http://127.0.0.1:3001';
const password = process.env.M46_ENGINEER_PASSWORD;
assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
const fixture = JSON.parse(readFileSync(0, 'utf8'));
assert.deepEqual(Object.keys(fixture).sort(), [
  'inquiryId',
  'runId',
  'warningRunId',
]);
for (const x of Object.values(fixture)) assert.match(x, uuid);
const { inquiryId, runId, warningRunId } = fixture;
assert.notEqual(runId, warningRunId);
const iq = '/v1/staff/inquiries/' + inquiryId,
  spec = '/v1/staff/specifications/inquiries/' + inquiryId;
const ex = (id = runId) => spec + '/extractions/' + id;
const eng = (id = runId) => ex(id) + '/engineering';
const path = '/staff/inquiries/' + inquiryId;
const pageErrors = [],
  downloads = [],
  origins = new Set();
const childEnv = {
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
let relay,
  next,
  browser,
  stage = 'startup';
function step(value) {
  stage = value;
  console.log('M46_BROWSER_STAGE:' + value);
}
function status(res, expected) {
  assert.equal(res.status(), expected, 'HTTP status');
}
async function data(res, expected = 200) {
  status(res, expected);
  const body = await res.json();
  assert.ok(Object.hasOwn(body, 'data'));
  return body.data;
}
async function get(c, url, expected = 200) {
  const res = await c.request.get(API + url, { headers: { Origin: WEB } });
  status(res, expected);
  return expected === 200 ? data(res) : null;
}
async function write(
  c,
  url,
  body,
  {
    version,
    key = randomUUID(),
    expected = 200,
    method = 'POST',
    token,
    raw = false,
  } = {},
) {
  const csrf = token ?? (await get(c, '/v1/staff/auth/csrf')).token;
  const res = await c.request.fetch(API + url, {
    method,
    headers: {
      Origin: WEB,
      'X-CSRF-Token': csrf,
      'Idempotency-Key': key,
      ...(version === undefined ? {} : { 'If-Match': '"' + version + '"' }),
    },
    data: body,
  });
  status(res, expected);
  return raw
    ? res
    : expected === 200 || expected === 201
      ? data(res, expected)
      : null;
}
const current = (c, id) => get(c, eng(id) + '/current');
const lines = (c, id, rev) =>
  get(c, eng(id) + '/revisions/' + rev + '/lines?limit=50&afterOrdinal=0');
const rev = (c, id, r) => get(c, eng(id) + '/revisions/' + r);
const common = (h, kind) => ({
  kind,
  planId: h.planId,
  revisionDigest: h.revisionDigest,
});
const approvalSnapshot = (h) => ({
  revisionId: h.revisionId,
  revisionNumber: h.revisionNumber,
  revisionDigest: h.revisionDigest,
  approval: h.approval,
  authoredBy: h.authoredBy,
  authoredAt: h.authoredAt,
  reason: h.reason,
  planId: h.planId,
  status: h.status,
});
function approved(h) {
  assert.equal(h.status, 'APPROVED');
  assert.match(h.revisionId, uuid);
  assert.match(h.revisionDigest, /^[a-f0-9]{64}$/);
  assert.equal(h.approval.actorId, engineerId);
  assert.equal(h.approval.revisionDigest, h.revisionDigest);
  assert.ok(Number.isFinite(Date.parse(h.approval.at)));
}
// Failure-only diagnostics from genuine browser responses. Never log any
// IDs, request/response values, URLs, cookies, tokens, free text or documents.
let diagnosticPage;
const diagnosticRecords = [];
const diagnosticUuid = (v) =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    v,
  );
const diagnosticObject = (v) =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const diagnosticShape = (v, keys) =>
  diagnosticObject(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((k) => Object.hasOwn(v, k));
const diagnosticNum = (v) => Number.isSafeInteger(v) && v >= 0;
function diagnosticRecord(line) {
  // All components below use closed labels or bounded numeric facts.
  if (/^[A-Za-z0-9 ,:_-]{1,180}$/.test(line)) diagnosticRecords.push(line);
  if (diagnosticRecords.length > 30) diagnosticRecords.shift();
}
function diagnosticPath(raw) {
  const u = new URL(raw);
  if (u.origin !== API) return null;
  if (u.pathname === '/v1/staff/auth/csrf') return 'csrf';
  if (u.pathname === '/v1/staff/auth/login') return 'login';
  if (u.pathname === '/v1/staff/auth/me') return 'me';
  if (u.pathname === '/v1/staff/auth/me/permissions') return 'permissions';
  if (u.pathname === spec + '/extractions') return 'list';
  if (u.pathname === eng() + '/compare') return 'engineering-compare';
  if (u.pathname.startsWith(spec + '/extractions/')) return 'extraction-detail';
  return null;
}
function diagnosticList(body, expected, label) {
  const data = body?.data,
    meta = body?.meta;
  if (!Array.isArray(data)) {
    diagnosticRecord(label + ':data-not-array');
    return false;
  }
  diagnosticRecord(
    label +
      ':count:' +
      Math.min(data.length, 100) +
      ':target:' +
      Number(data.some((x) => x?.runId === expected)) +
      ':meta-id:' +
      Number(diagnosticUuid(meta?.requestId)) +
      ':cursor:' +
      Number(
        meta?.nextCursor === null ||
          diagnosticNum(meta?.nextCursor) ||
          (typeof meta?.nextCursor === 'string' &&
            meta.nextCursor.length > 0 &&
            meta.nextCursor.length <= 128),
      ),
  );
  const wrong = new Set();
  for (const row of data.slice(0, 50)) {
    if (
      !diagnosticShape(row, [
        'runId',
        'documentId',
        'state',
        'candidateCount',
        'createdAt',
        'result',
      ])
    ) {
      wrong.add('run-keys');
      continue;
    }
    if (!diagnosticUuid(row.runId)) wrong.add('run-id');
    if (!diagnosticUuid(row.documentId)) wrong.add('document-id');
    if (
      ![
        'COMPLETE',
        'NEEDS_MANUAL_REVIEW',
        'IN_PROGRESS',
        'FAILED',
        'CANCELLED',
        'REVOKED',
        'EXPIRED',
      ].includes(row.state)
    )
      wrong.add('run-state');
    if (!diagnosticNum(row.candidateCount)) wrong.add('candidate-count');
    if (typeof row.createdAt !== 'string') wrong.add('created-at');
    const h = row.result;
    if (h === null) continue;
    if (
      !diagnosticShape(h, [
        'contract_version',
        'parser_version',
        'original',
        'status',
        'warnings',
        'csv_encoding',
        'csv_delimiter',
        'decimal_separator',
        'sheet_names',
        'page_count',
      ])
    ) {
      wrong.add('header-keys');
      continue;
    }
    if (
      typeof h.contract_version !== 'string' ||
      typeof h.parser_version !== 'string'
    )
      wrong.add('version');
    if (
      !diagnosticShape(h.original, ['sha256', 'size_bytes', 'format']) ||
      !/^[a-f0-9]{64}$/.test(h.original?.sha256 ?? '') ||
      !diagnosticNum(h.original?.size_bytes) ||
      h.original?.format !== 'CSV'
    )
      wrong.add('original');
    if (!['CANDIDATES_ONLY', 'NEEDS_MANUAL_REVIEW'].includes(h.status))
      wrong.add('header-status');
    if (
      !Array.isArray(h.warnings) ||
      !h.warnings.every((x) => typeof x === 'string')
    )
      wrong.add('warnings');
    if (
      h.csv_encoding !== 'UTF-8' ||
      h.csv_delimiter !== ',' ||
      h.decimal_separator !== '.'
    )
      wrong.add('csv-format');
    if (
      !Array.isArray(h.sheet_names) ||
      !h.sheet_names.every((x) => typeof x === 'string') ||
      !(h.page_count === null || diagnosticNum(h.page_count))
    )
      wrong.add('coordinates');
  }
  diagnosticRecord(
    label + ':invalid:' + (wrong.size ? [...wrong].join(',') : 'none'),
  );
  return wrong.size === 0 && diagnosticUuid(meta?.requestId);
}
function observeDiagnostics(page) {
  diagnosticPage = page;
  diagnosticRecords.length = 0;
  let lastStaffToken;
  page.on('response', async (response) => {
    const label = diagnosticPath(response.url());
    if (!label) return;
    diagnosticRecord(label + ':http:' + response.status());
    if (response.status() !== 200 || !['csrf', 'list'].includes(label)) return;
    try {
      const body = await response.json();
      if (label === 'list') diagnosticList(body, runId, 'browser-list');
      else {
        const context = body?.data?.context;
        const token = body?.data?.token;
        diagnosticRecord(
          'csrf:context:' +
            (context === 'STAFF' || context === 'LOGIN' ? context : 'invalid') +
            ':token-string:' +
            Number(typeof token === 'string') +
            ':same-staff:' +
            (lastStaffToken === undefined
              ? 'first'
              : Number(lastStaffToken === token)),
        );
        if (context === 'STAFF' && typeof token === 'string')
          lastStaffToken = token;
      }
    } catch {
      diagnosticRecord(label + ':unreadable');
    }
  });
  page.on('requestfailed', (request) => {
    const label = diagnosticPath(request.url());
    if (label) diagnosticRecord(label + ':request-failed');
  });
}
async function failureDiagnostics(expectedId) {
  if (diagnosticPage && !diagnosticPage.isClosed()) {
    const page = diagnosticPage;
    try {
      const workbench = tid(page, 'spec-workbench');
      diagnosticRecord(
        'dom:workbench:' +
          Number((await workbench.count()) > 0) +
          ':runs:' +
          Math.min(
            await workbench.locator('[data-testid^="spec-run-"]').count(),
            100,
          ) +
          ':target:' +
          Number((await tid(workbench, 'spec-run-' + expectedId).count()) > 0) +
          ':alerts:' +
          Math.min(await workbench.getByRole('alert').count(), 100) +
          ':loading:' +
          Math.min(await workbench.getByRole('status').count(), 100),
      );
      const alerts = await workbench.getByRole('alert').allTextContents();
      const categories = new Set(
        alerts.slice(0, 10).map((text) => {
          if (text.startsWith('Связь с сервером прервана.')) return 'transport';
          if (text.startsWith('Не удалось подтвердить ответ сервера.'))
            return 'unverified';
          if (text.startsWith('Сеанс завершён.')) return 'session';
          if (text.startsWith('Данные недоступны для этого сеанса.'))
            return 'not-found';
          if (text.startsWith('Сервис временно недоступен.'))
            return 'dependency';
          if (text.startsWith('Недостаточно прав.')) return 'forbidden';
          return 'other';
        }),
      );
      diagnosticRecord('dom-alert:' + ([...categories].join(',') || 'none'));
      // Independent, real request through the same authenticated browser
      // context only after a failed UI operation; not a retry or acceptance.
      const response = await page
        .context()
        .request.get(API + spec + '/extractions?limit=20', {
          headers: { Origin: WEB },
          timeout: 3000,
        });
      diagnosticRecord('direct-list:http:' + response.status());
      if (response.status() === 200)
        diagnosticList(await response.json(), expectedId, 'direct-list');
    } catch {
      diagnosticRecord('diagnostic-request-unavailable');
    }
  }
  for (const line of diagnosticRecords.slice(-12))
    console.error('M46_BROWSER_DIAG:' + line);
}
const tid = (scope, id) => scope.getByTestId(id);
const marker = (name, value = 'ready') =>
  writeFileSync('/tmp/m46-browser-' + name, value, { flag: 'wx', mode: 0o600 });
async function waitMarker(name) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (existsSync('/tmp/m46-browser-' + name)) return;
    await delay(100);
  }
  throw new Error('BROWSER_COORDINATION_TIMEOUT');
}
async function visible(loc) {
  await loc.waitFor({ state: 'visible' });
  return loc;
}
async function head(page, h) {
  await visible(
    tid(tid(page, 'eng-current'), 'eng-status').and(
      page.locator('[data-version="' + h.version + '"]'),
    ),
  );
}
async function deniedControl(loc) {
  assert.ok(
    (await loc.count()) === 0 || (await loc.isDisabled()),
    'guarded action remains enabled',
  );
}
async function click(page, loc, suffix, kind) {
  const observed = page.waitForResponse((r) => {
    const req = r.request();
    return (
      req.method() === 'POST' &&
      new URL(r.url()).pathname.endsWith(suffix) &&
      (!kind || req.postDataJSON().kind === kind)
    );
  });
  await loc.click();
  const res = await observed;
  const h = await data(res);
  if (Object.hasOwn(h, 'eventHeadDigest')) await head(page, h);
  else if (Object.hasOwn(h, 'planId') && Number.isInteger(h.version))
    await visible(page.getByText(new RegExp('^План №' + h.version + ' ·')));
  return {
    h,
    body: res.request().postDataJSON(),
    headers: res.request().headers(),
  };
}
async function life(page, kind, reason) {
  await tid(page, 'eng-reason').fill(reason);
  if (kind === 'APPROVE') await tid(page, 'eng-approve-check').check();
  return click(
    page,
    tid(page, 'eng-' + kind.toLowerCase()),
    kind === 'APPROVE' ? '/approve' : '/commands',
    kind,
  );
}
async function selectRun(page, id) {
  await visible(tid(page, 'spec-run-' + id));
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === 'GET' &&
      new URL(r.url()).pathname === eng(id) + '/current',
  );
  await tid(page, 'spec-run-' + id).click();
  const h = await data(await response);
  await visible(
    tid(page, 'eng-current').and(page.locator('[data-run-id="' + id + '"]')),
  );
  await head(page, h);
}
async function login(email, mobile = false) {
  const c = await browser.newContext({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1400, height: 1000 },
    isMobile: mobile,
    hasTouch: mobile,
    acceptDownloads: false,
  });
  const page = await c.newPage();
  observeDiagnostics(page);
  page.setDefaultTimeout(30_000);
  page.on('pageerror', () => pageErrors.push('pageerror'));
  page.on('download', () => downloads.push('unexpected'));
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.protocol === 'http:' || u.protocol === 'https:')
      origins.add(u.origin);
  });
  assert.equal(
    (await page.goto(WEB + path, { waitUntil: 'domcontentloaded' })).status(),
    200,
  );
  await page.getByLabel('Рабочая почта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      r.url() === API + '/v1/staff/auth/login',
  );
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  status(await response, 200);
  await get(c, '/v1/staff/auth/me');
  return { c, page };
}
async function apiLogin(email) {
  const c = await browser.newContext();
  await write(c, '/v1/staff/auth/login', { email, password });
  return c;
}
async function mobileLayout(page) {
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        window.innerWidth <= 390,
    ),
    'mobile overflow',
  );
}
async function compare(page, before, after, ordinal) {
  await tid(page, 'eng-compare-from').selectOption(before);
  await tid(page, 'eng-compare-to').selectOption(after);
  const observed = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return (
      r.request().method() === 'GET' &&
      url.origin === API &&
      url.pathname === eng() + '/compare' &&
      url.searchParams.size === 3 &&
      url.searchParams.get('fromRevisionId') === before &&
      url.searchParams.get('toRevisionId') === after &&
      url.searchParams.get('limit') === '20'
    );
  });
  await tid(page, 'eng-compare').click();
  const response = await observed;
  diagnosticRecord('compare:exact-query:http:' + response.status());
  const changes = await data(response);
  const changed = changes.find((x) => x.ordinal === ordinal);
  assert.ok(
    changed &&
      changed.changedFields.includes('catalog') &&
      changed.changedFields.includes('quantityDecimal'),
  );
  // The actual compared payload must correspond to both immutable stored
  // historical lines, not merely display a generic changed-row marker.
  const [previous, successor] = await Promise.all([
    lines(page.context(), runId, before),
    lines(page.context(), runId, after),
  ]);
  assert.deepEqual(
    changed.before,
    previous.find((x) => x.row.ordinal === ordinal),
  );
  assert.deepEqual(
    changed.after,
    successor.find((x) => x.row.ordinal === ordinal),
  );
  assert.notEqual(
    changed.before.catalog.productId,
    changed.after.catalog.productId,
  );
  assert.equal(changed.after.quantityDecimal, '2.5');
  await visible(tid(page, 'eng-diff-' + ordinal));
  return changes;
}
async function edit(
  page,
  ordinal,
  { quantity, unit, note, reason, alternate },
) {
  const row = tid(page, 'eng-line-' + ordinal);
  await tid(row, 'eng-edit').click();
  if (alternate) {
    await tid(row, 'eng-change-kind').selectOption('MANUAL_SUBSTITUTION');
    await tid(row, 'eng-target-product').fill(alternate.id);
    await tid(row, 'eng-target-revision').fill(alternate.publishedRevisionId);
    const r = page.waitForResponse(
      (x) =>
        x.request().method() === 'GET' &&
        new URL(x.url()).pathname.includes('/engineering/catalog-targets/'),
    );
    await tid(row, 'eng-target-lookup').click();
    assert.equal(
      (await data(await r)).revisionId,
      alternate.publishedRevisionId,
    );
    await tid(row, 'eng-target-confirm').check();
  }
  await tid(row, 'eng-quantity').fill(quantity);
  await tid(row, 'eng-unit').fill(unit);
  await tid(row, 'eng-note').fill(note);
  await tid(row, 'eng-edit-reason').fill(reason);
  return (await click(page, tid(row, 'eng-save-line'), '/commands', 'REVISE'))
    .h;
}
async function publish(admin, id) {
  const target = '/v1/staff/catalog/products/' + id;
  const draft = await get(admin, target);
  await write(admin, target + '/submit', { expectedVersion: draft.version });
  const pending = await get(admin, target);
  assert.match(pending.pendingRevisionId, uuid);
  await write(admin, target + '/review', {
    expectedVersion: pending.version,
    revisionId: pending.pendingRevisionId,
    decision: 'PUBLISH',
  });
  const live = await get(admin, target);
  assert.equal(live.publicationState, 'PUBLISHED');
  assert.match(live.publishedRevisionId, uuid);
  return live;
}
async function alternateProduct(admin) {
  const p = '/v1/staff/catalog';
  const category = await write(
    admin,
    p + '/categories',
    { slug: 'm464-alternate-category', name: 'Synthetic alternate category' },
    { expected: 201 },
  );
  const brand = await write(
    admin,
    p + '/brands',
    { slug: 'm464-alternate-brand', name: 'Synthetic alternate brand' },
    { expected: 201 },
  );
  const product = await write(
    admin,
    p + '/products',
    {
      slug: 'm464-alternate-product',
      categoryId: category.id,
      brandId: brand.id,
      manufacturerName: 'Synthetic alternate manufacturer',
      originalPartNumber: 'ALT17',
      modification: 'R2',
      displayName: 'Synthetic ALT17',
    },
    { expected: 201 },
  );
  return publish(admin, product.id);
}
async function waitNext() {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (next.exitCode !== null) throw new Error('NEXT_EXITED');
    try {
      const r = await fetch(WEB + path, { signal: AbortSignal.timeout(2000) });
      if (r.status === 200) return;
    } catch {
      /* retry owned listener */
    }
    await delay(200);
  }
  throw new Error('NEXT_START_TIMEOUT');
}
try {
  relay = await startBrowserRelay('browser');
  next = spawn(
    process.execPath,
    ['/repo/apps/web/.next/standalone/apps/web/server.js'],
    { cwd: '/repo/apps/web/.next/standalone', env: childEnv, stdio: 'ignore' },
  );
  await waitNext();
  browser = await chromium.launch({ env: childEnv });
  step('actual engineer desktop login and reversible matching');
  const { page, c } = await login(engineerEmail);
  await visible(tid(page, 'spec-workbench'));
  // The actual final inventory (including failed/revoked/rolled back attempts)
  // must be valid via this exact browser's authenticated HTTP context, too.
  const inventory = await c.request.get(API + spec + '/extractions?limit=20', {
    headers: { Origin: WEB },
  });
  diagnosticRecord('preflight-list:http:' + inventory.status());
  status(inventory, 200);
  const inventoryBody = await inventory.json();
  assert.ok(diagnosticList(inventoryBody, runId, 'preflight-list'));
  assert.ok(
    Array.isArray(inventoryBody.data) &&
      inventoryBody.data.length <= 20 &&
      inventoryBody.meta.nextCursor === null,
  );
  assert.ok(
    inventoryBody.data.some((r) => r.runId === runId) &&
      inventoryBody.data.some((r) => r.runId === warningRunId),
  );
  await selectRun(page, runId);
  const original = await get(c, ex() + '/candidates?limit=50&afterOrdinal=0');
  assert.equal(
    original.map((x) => x.original_text).join(''),
    csv.toString('ascii'),
  );
  const plan = await get(c, ex() + '/match-plans/current');
  assert.equal(plan.version, 7);
  assert.equal(plan.unresolvedCount, 1);
  const rows = await get(
    c,
    ex() + '/match-plans/' + plan.planId + '/rows?limit=50&afterOrdinal=0',
  );
  const target = rows.find((x) => x.ref.ordinal === 2).catalog;
  assert.ok(target);
  const unmatched = tid(page, 'spec-match-row-3');
  await tid(unmatched, 'spec-candidate').selectOption(target.productId);
  await tid(unmatched, 'spec-confirm-identity').check();
  await tid(unmatched, 'spec-confirm-unit').check();
  await tid(unmatched, 'spec-match-reason').fill(
    'Synthetic exact identity re-confirmed in browser',
  );
  const matched = (
    await click(
      page,
      tid(unmatched, 'spec-identify'),
      '/decisions',
      'MANUAL_IDENTIFICATION',
    )
  ).h;
  assert.equal(matched.unresolvedCount, 0);
  assert.equal(matched.groupCount, 1);
  const group = (
    await get(c, ex() + '/match-plans/' + matched.planId + '/groups?limit=50')
  )[0];
  assert.equal(group.quantityDecimal, '3.375');
  assert.deepEqual(group.memberOrdinals, [2, 3]);
  const groupUi = await visible(tid(page, 'spec-group-' + group.id));
  assert.deepEqual(
    (await click(page, tid(groupUi, 'spec-group-toggle'), '/selection')).h
      .selectedGroupIds,
    [group.id],
  );
  await visible(groupUi.getByRole('button', { name: 'Разгруппировать' }));
  assert.deepEqual(
    (await click(page, tid(groupUi, 'spec-group-toggle'), '/selection')).h
      .selectedGroupIds,
    [],
  );
  step('warning and unmatched approval denied');
  await selectRun(page, warningRunId);
  const warningRow = await visible(tid(page, 'spec-source-2'));
  await warningRow
    .getByText('Исходный текст и ячейки', { exact: true })
    .click();
  await visible(warningRow.getByText(/not-a-number/).first());
  const warningRows = await get(
    c,
    ex(warningRunId) + '/candidates?limit=50&afterOrdinal=0',
  );
  assert.ok(warningRows[1].warnings.includes('QUANTITY_NOT_EXACT_DECIMAL'));
  await click(page, tid(page, 'spec-refresh-plan'), '/match-plans');
  const warning = (await life(page, 'CREATE', 'Synthetic warning needs review'))
    .h;
  assert.ok(warning.unresolvedCount > 0);
  const warningReview = (
    await life(page, 'SUBMIT', 'Synthetic warning under review')
  ).h;
  assert.equal(warningReview.status, 'IN_REVIEW');
  await deniedControl(tid(page, 'eng-approve'));
  await write(
    c,
    eng(warningRunId) + '/approve',
    {
      ...common(warningReview, 'APPROVE'),
      reason: 'Synthetic negative approval test',
    },
    { version: warningReview.version, expected: 409 },
  );
  assert.equal((await current(c, warningRunId)).approval, null);
  step('explicit engineering draft real same-head concurrency and question');
  await selectRun(page, runId);
  const draft = (await life(page, 'CREATE', 'Synthetic engineering draft')).h;
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.unresolvedCount, 0);
  assert.equal(draft.approval, null);
  const token = (await get(c, '/v1/staff/auth/csrf')).token;
  const races = ['A', 'B'].map((text) => ({
    key: randomUUID(),
    body: {
      ...common(draft, 'ADD_DISCUSSION'),
      discussionKind: 'COMMENT',
      blocking: false,
      ordinal: null,
      rowDigest: null,
      text: 'Synthetic concurrent comment ' + text,
    },
  }));
  const race = await Promise.all(
    races.map((x) =>
      c.request.post(API + eng() + '/commands', {
        headers: {
          Origin: WEB,
          'X-CSRF-Token': token,
          'Idempotency-Key': x.key,
          'If-Match': '"' + draft.version + '"',
        },
        data: x.body,
      }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status()).sort(), [200, 409]);
  const win = race.findIndex((r) => r.status() === 200);
  const won = await data(race[win]);
  assert.equal(won.version, draft.version + 1);
  assert.deepEqual(
    await write(c, eng() + '/commands', races[win].body, {
      version: draft.version,
      key: races[win].key,
    }),
    won,
  );
  await write(
    c,
    eng() + '/commands',
    { ...races[win].body, text: 'Synthetic changed replay' },
    { version: draft.version, key: races[win].key, expected: 409 },
  );
  assert.equal((await current(c)).version, won.version);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await visible(tid(page, 'spec-workbench'));
  await selectRun(page, runId);
  const form = tid(page, 'eng-discussion-form');
  await tid(form, 'eng-discussion-kind').selectOption('QUESTION');
  await tid(form, 'eng-discussion-ordinal').selectOption('2');
  await tid(form, 'eng-blocking').check();
  await tid(form, 'eng-discussion-text').fill(
    'Synthetic question: confirm technical value',
  );
  const asked = await click(
    page,
    tid(form, 'eng-discussion-add'),
    '/commands',
    'ADD_DISCUSSION',
  );
  const questionId = asked.headers['idempotency-key'];
  assert.match(questionId, uuid);
  assert.equal(asked.h.blockingDiscussionCount, 1);
  const submitted = (await life(page, 'SUBMIT', 'Synthetic draft ready')).h;
  assert.equal(submitted.status, 'IN_REVIEW');
  await deniedControl(tid(page, 'eng-approve'));
  await write(
    c,
    eng() + '/approve',
    { ...common(submitted, 'APPROVE'), reason: 'Synthetic blocked approval' },
    { version: submitted.version, expected: 409 },
  );
  const returned = (
    await life(page, 'RETURN', 'Synthetic return for correction')
  ).h;
  assert.equal(returned.status, 'RETURNED');
  const revised = await edit(page, 2, {
    quantity: '1.25',
    unit: 'pcs',
    note: 'Synthetic first correction',
    reason: 'Synthetic correction after return',
  });
  assert.equal(revised.status, 'DRAFT');
  assert.equal(revised.revisionNumber, draft.revisionNumber + 1);
  assert.equal(revised.approval, null);
  const discussion = await visible(tid(page, 'eng-discussion-' + questionId));
  await tid(discussion, 'eng-response-text').fill(
    'Synthetic response: checked explicitly',
  );
  await click(page, tid(discussion, 'eng-respond'), '/commands', 'RESPOND');
  await tid(discussion, 'eng-resolution-reason').fill(
    'Synthetic question resolved by engineer',
  );
  assert.equal(
    (
      await click(
        page,
        tid(discussion, 'eng-resolve'),
        '/commands',
        'RESOLVE_DISCUSSION',
      )
    ).h.blockingDiscussionCount,
    0,
  );
  const ready = (
    await life(page, 'SUBMIT', 'Synthetic revised edition submitted')
  ).h;
  assert.equal(ready.status, 'IN_REVIEW');
  step('explicit approval and immutable successor manual substitution');
  const firstCommand = await life(
    page,
    'APPROVE',
    'Synthetic responsible engineer first approval',
  );
  const first = firstCommand.h;
  approved(first);
  const old = approvalSnapshot(await rev(c, runId, first.revisionId));
  const oldLines = await lines(c, runId, first.revisionId);
  step('real PostgreSQL technical event append lock and rollback');
  const rollbackKey = randomUUID();
  marker(
    'rollback-ready',
    JSON.stringify({
      runId,
      revisionId: first.revisionId,
      head: first.version,
      number: first.revisionNumber,
      key: rollbackKey,
    }),
  );
  await waitMarker('event-locked');
  await write(
    c,
    eng() + '/commands',
    {
      ...common(first, 'REVISE'),
      reason: 'Synthetic blocked technical event append',
      resetSource: false,
      changes: [],
    },
    { version: first.version, key: rollbackKey, expected: 503 },
  );
  marker('rollback-done');
  await waitMarker('event-unlocked');
  assert.deepEqual(approvalSnapshot(await current(c)), old);
  assert.deepEqual(await lines(c, runId, first.revisionId), oldLines);

  step('actual immutable successor manual substitution');
  const admin = await apiLogin(catalogAdminEmail);
  const alternate = await alternateProduct(admin);
  const successor = await edit(page, 3, {
    quantity: '2.5',
    unit: 'pcs',
    note: 'Synthetic alternative',
    reason: 'Synthetic alternate exact manual substitution',
    alternate,
  });
  assert.equal(successor.status, 'DRAFT');
  assert.equal(successor.revisionNumber, first.revisionNumber + 1);
  assert.notEqual(successor.revisionDigest, first.revisionDigest);
  assert.equal(successor.approval, null);
  step('actual desktop exact revision compare');
  const forwardChanges = await compare(
    page,
    first.revisionId,
    successor.revisionId,
    3,
  );
  step('actual same and reverse immutable comparison');
  const comparePath = (from, to) =>
    eng() +
    '/compare?fromRevisionId=' +
    encodeURIComponent(from) +
    '&toRevisionId=' +
    encodeURIComponent(to) +
    '&limit=20';
  assert.deepEqual(
    await get(c, comparePath(first.revisionId, first.revisionId)),
    [],
  );
  assert.deepEqual(
    await get(c, comparePath(successor.revisionId, first.revisionId)),
    forwardChanges.map(({ before, after, ...facts }) => ({
      ...facts,
      before: after,
      after: before,
    })),
  );
  assert.deepEqual(
    approvalSnapshot(await rev(c, runId, first.revisionId)),
    old,
  );
  assert.deepEqual(await lines(c, runId, first.revisionId), oldLines);
  await life(page, 'SUBMIT', 'Synthetic alternate edition submitted');
  const second = (
    await life(
      page,
      'APPROVE',
      'Synthetic responsible engineer second approval',
    )
  ).h;
  approved(second);
  assert.equal(second.revisionId, successor.revisionId);
  assert.notEqual(second.revisionDigest, first.revisionDigest);
  const secondSnapshot = approvalSnapshot(
    await rev(c, runId, second.revisionId),
  );
  await write(c, eng() + '/approve', firstCommand.body, {
    version: Number(firstCommand.headers['if-match'].replaceAll('"', '')),
    key: firstCommand.headers['idempotency-key'],
    expected: 409,
  });
  assert.deepEqual(
    approvalSnapshot(await rev(c, runId, first.revisionId)),
    old,
  );
  step('mobile read-only history compare and actual authorization');
  const reader = await login(specReaderEmail, true);
  await visible(tid(reader.page, 'spec-workbench'));
  await selectRun(reader.page, runId);
  await mobileLayout(reader.page);
  const read = await current(reader.c);
  assert.equal(read.revisionId, second.revisionId);
  assert.equal(read.capabilities.approve, false);
  assert.equal(read.capabilities.review, false);
  assert.equal(await tid(reader.page, 'eng-approve').count(), 0);
  assert.equal(await tid(reader.page, 'eng-create').count(), 0);
  await compare(reader.page, first.revisionId, second.revisionId, 3);
  await mobileLayout(reader.page);
  await write(
    reader.c,
    eng() + '/approve',
    { ...common(read, 'APPROVE'), reason: 'Synthetic read-only denied' },
    { version: read.version, expected: 403 },
  );
  await reader.c.close();
  const scoped = await login(assignedReaderEmail, true);
  await get(scoped.c, eng() + '/current', 404);
  assert.equal(await tid(scoped.page, 'spec-workbench').count(), 0);
  await scoped.c.close();
  step('stale catalog, reassignment, no approval permission');
  const stale = await edit(page, 2, {
    quantity: '1.25',
    unit: 'pcs',
    note: 'Synthetic third draft',
    reason: 'Synthetic further manual review',
  });
  assert.equal(stale.approval, null);
  const reviewing = (
    await life(page, 'SUBMIT', 'Synthetic candidate before catalog change')
  ).h;
  const other = await apiLogin(otherEmail);
  await write(
    other,
    eng() + '/approve',
    { ...common(reviewing, 'APPROVE'), reason: 'Synthetic nonassigned denied' },
    { version: reviewing.version, expected: 404 },
  );
  const catalog = '/v1/staff/catalog/products/' + alternate.id;
  const beforeRepublish = await get(admin, catalog);
  await write(
    admin,
    catalog,
    {
      expectedVersion: beforeRepublish.version,
      baseRevisionId: beforeRepublish.publishedRevisionId,
      displayName: 'Synthetic ALT17 republished',
    },
    { method: 'PATCH' },
  );
  const changed = await publish(admin, alternate.id);
  assert.notEqual(changed.publishedRevisionId, alternate.publishedRevisionId);
  const staleHead = await current(c);
  assert.equal(staleHead.needsRefresh, true);
  await write(
    c,
    eng() + '/approve',
    {
      ...common(staleHead, 'APPROVE'),
      reason: 'Synthetic stale approval denied',
    },
    { version: staleHead.version, expected: 409 },
  );
  const manager = (await get(other, '/v1/staff/auth/me')).id;
  assert.match(manager, uuid);
  const reviewer = await apiLogin(noApproveEmail);
  const reviewerId = (await get(reviewer, '/v1/staff/auth/me')).id;
  assert.match(reviewerId, uuid);
  async function assign(kind, id) {
    const detail = await c.request.get(API + iq, { headers: { Origin: WEB } });
    status(detail, 200);
    const etag = detail.headers().etag;
    assert.match(etag, /^"[0-9]+"$/);
    await write(
      c,
      iq + '/' + kind,
      { staffUserId: id },
      { method: 'PATCH', version: Number(etag.replaceAll('"', '')) },
    );
  }
  await assign('manager', manager);
  const managerHead = await current(other);
  const comment = {
    ...common(managerHead, 'ADD_DISCUSSION'),
    discussionKind: 'COMMENT',
    blocking: false,
    ordinal: null,
    rowDigest: null,
    text: 'Synthetic assigned manager comment',
  };
  const managerComment = await write(other, eng() + '/commands', comment, {
    version: managerHead.version,
  });
  await write(
    other,
    eng() + '/commands',
    { ...comment, text: 'Synthetic cross actor repeated question key' },
    { version: managerComment.version, key: questionId, expected: 409 },
  );
  await assign('engineer', reviewerId);
  await write(
    c,
    eng() + '/approve',
    {
      ...common(managerComment, 'APPROVE'),
      reason: 'Synthetic previous engineer denied',
    },
    { version: managerComment.version, expected: 404 },
  );
  const reviewerUI = await login(noApproveEmail, true);
  await visible(tid(reviewerUI.page, 'spec-workbench'));
  await selectRun(reviewerUI.page, runId);
  await mobileLayout(reviewerUI.page);
  assert.equal(await tid(reviewerUI.page, 'eng-approve').count(), 0);
  await reviewerUI.c.close();
  const noApprove = await current(reviewer);
  assert.equal(noApprove.capabilities.approve, false);
  await write(
    reviewer,
    eng() + '/approve',
    {
      ...common(noApprove, 'APPROVE'),
      reason: 'Synthetic reviewer without approval permission',
    },
    { version: noApprove.version, expected: 403 },
  );
  await assign('engineer', engineerId);
  await assign('manager', engineerId);
  const final = await current(c);
  assert.equal(final.needsRefresh, true);
  assert.equal(final.approval, null);
  assert.deepEqual(
    approvalSnapshot(await rev(c, runId, first.revisionId)),
    old,
  );
  assert.deepEqual(
    approvalSnapshot(await rev(c, runId, second.revisionId)),
    secondSnapshot,
  );
  assert.deepEqual(await lines(c, runId, first.revisionId), oldLines);
  assert.deepEqual(
    await get(c, ex() + '/candidates?limit=50&afterOrdinal=0'),
    original,
  );
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(downloads, []);
  assert.ok([...origins].every((o) => o === WEB || o === API));
  console.log('PASS actual engineering browser');
  console.log(
    'M46_BROWSER_RESULT:' +
      JSON.stringify({
        runId,
        firstRevisionId: first.revisionId,
        firstDigest: first.revisionDigest,
        secondRevisionId: second.revisionId,
        secondDigest: second.revisionDigest,
        staleRevisionId: stale.revisionId,
        managerId: manager,
        questionId,
        alternateProductId: alternate.id,
        alternateOldRevisionId: alternate.publishedRevisionId,
        alternateNewRevisionId: changed.publishedRevisionId,
      }),
  );
} catch (e) {
  await failureDiagnostics(runId);
  console.error(
    'M46_BROWSER_FAILURE:' +
      stage +
      ':' +
      (e?.name ?? 'ERROR') +
      ':' +
      [...(e?.stack ?? '').matchAll(/m46-browser-check\.mjs:(\d+):\d+/g)]
        .map((x) => x[1])
        .join(','),
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  next?.kill('SIGTERM');
  await relay?.();
}
