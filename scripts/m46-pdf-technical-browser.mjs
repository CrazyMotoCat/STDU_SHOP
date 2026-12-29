// Actual Playwright interaction with the new PDF child in the existing staff
// inquiry workspace. Caller starts the reviewed owned browser/Next/API relay;
// no mock routes or local fabricated source/approval/handoff responses.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  API,
  WEB,
  uuid,
  engineer,
  overlap,
  fixtureRun,
  expectedCandidates,
  ex,
  plans,
  eng,
  handoff,
  common,
  status,
  read,
  mutate,
  extractionRead,
  noFreshProcessing,
  matchIdentity,
  manualBody,
  planRows,
  current,
  technicalLines,
  checkLines,
  approvedHead,
  handoffInput,
  assertHandoff,
  assertStale,
} from './m46-pdf-technical-http.mjs';

const tid = (scope, id) => scope.getByTestId(id);
async function visible(locator) {
  await locator.waitFor({ state: 'visible' });
  return locator;
}
async function disabledOrAbsent(locator) {
  assert.ok(
    (await locator.count()) === 0 || (await locator.isDisabled()),
    'guarded action remains enabled',
  );
}
function browserClient(context) {
  return async (method, path, { body, headers = {} } = {}) => {
    assert.ok(path.startsWith('/v1/') && !path.includes('://'));
    const r = await context.request.fetch(API + path, {
      method,
      headers: { Origin: WEB, Accept: 'application/json', ...headers },
      ...(body === undefined ? {} : { data: body }),
      timeout: 15000,
    });
    return {
      status: r.status(),
      json: await r.json().catch(() => null),
      etag: r.headers().etag ?? null,
    };
  };
}
async function responseData(r, want = 200) {
  return status(
    { status: r.status(), json: await r.json().catch(() => null) },
    want,
  );
}
function recorder(page) {
  const failures = [],
    origins = new Set();
  page.on('pageerror', () => failures.push('PAGE_ERROR'));
  page.on('download', () => failures.push('UNEXPECTED_DOWNLOAD'));
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (['http:', 'https:'].includes(url.protocol)) origins.add(url.origin);
  });
  return () => {
    assert.deepEqual(failures, []);
    assert.ok(
      [...origins].every((o) => o === WEB || o === API),
      'unexpected browser origin',
    );
  };
}
async function loginBrowser(browser, run, mobile = false) {
  const password = process.env.M46_ENGINEER_PASSWORD;
  assert.match(password ?? '', /^[A-Za-z0-9_-]{40,64}$/);
  const context = await browser.newContext({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1400, height: 1000 },
    isMobile: mobile,
    hasTouch: mobile,
    acceptDownloads: false,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    const verify = recorder(page);
    assert.equal(
      (
        await page.goto(WEB + '/staff/inquiries/' + run.inquiryId, {
          waitUntil: 'domcontentloaded',
        })
      ).status(),
      200,
    );
    await page.waitForFunction(() =>
      [...document.querySelectorAll('input')].some((e) =>
        Object.keys(e).some((k) => k.startsWith('__reactProps')),
      ),
    );
    await page.getByLabel('Рабочая почта').fill(engineer);
    await page.getByLabel('Пароль', { exact: true }).fill(password);
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url() === API + '/v1/staff/auth/login',
    );
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await responseData(await response);
    const client = browserClient(context),
      principal = await read(client, '/v1/staff/auth/me');
    assert.match(principal.id, uuid);
    return { context, page, client, principal, verify };
  } catch (e) {
    await context.close();
    throw e;
  }
}
async function openRun(page, run, allowUnavailable = false) {
  const scope = await visible(tid(page, 'pdf-workspace'));
  const selected = await visible(tid(scope, 'pdf-run-' + run.runId));
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === 'GET' && new URL(r.url()).pathname === ex(run),
  );
  await selected.click();
  const detail = await responseData(await response);
  assert.equal(detail.runId, run.runId);
  assert.equal(detail.scanReceiptSha256, run.receiptSha);
  assert.equal(detail.manifestSha256, run.manifestSha);
  await visible(
    tid(scope, 'pdf-run-detail').and(
      page.locator(`[data-run-id="${run.runId}"]`),
    ),
  );
  const gate = tid(scope, 'pdf-engineering-gate').and(
    page.locator(`[data-run-id="${run.runId}"]`),
  );
  await visible(
    gate.and(
      page.locator(
        allowUnavailable
          ? '[data-state="ready"],[data-state="unavailable"]'
          : '[data-state="ready"]',
      ),
    ),
  );
  if (!allowUnavailable)
    await visible(
      tid(scope, 'eng-current').and(
        page.locator(`[data-run-id="${run.runId}"]`),
      ),
    );
  return scope;
}
async function headVisible(page, scope, h) {
  await visible(
    tid(tid(scope, 'eng-current'), 'eng-status').and(
      page.locator(`[data-version="${h.version}"]`),
    ),
  );
}
async function postClick(page, locator, path) {
  const pending = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && new URL(r.url()).pathname === path,
  );
  await (await visible(locator)).click();
  const response = await pending;
  return {
    data: await responseData(response),
    body: response.request().postDataJSON(),
    headers: response.request().headers(),
  };
}
async function life(page, scope, client, run, h, kind, reason) {
  await tid(scope, 'eng-reason').fill(reason);
  if (kind === 'APPROVE') await tid(scope, 'eng-approve-check').check();
  const command = await postClick(
    page,
    tid(scope, 'eng-' + kind.toLowerCase()),
    eng(run) + (kind === 'APPROVE' ? '/approve' : '/commands'),
  );
  assert.deepEqual(
    command.body,
    kind === 'CREATE'
      ? { kind, planId: h.planId, revisionDigest: null, reason }
      : { ...common(h, kind), reason },
  );
  assert.equal(command.headers['if-match'], `"${h.version}"`);
  assert.match(command.headers['idempotency-key'], uuid);
  await headVisible(page, scope, command.data);
  assert.deepEqual(await current(client, run), command.data);
  return command.data;
}
async function sourceEvidence(scope, run) {
  assert.ok(
    (await tid(scope, 'pdf-page-count').textContent()).includes(
      String(run.fixture.pages),
    ),
  );
  assert.ok(
    (await tid(scope, 'pdf-scan-receipt').textContent()).includes(
      run.receiptSha,
    ),
  );
  assert.ok(
    (await tid(scope, 'pdf-manifest').textContent()).includes(run.manifestSha),
  );
  async function literalRow(ordinal) {
    const source = await visible(tid(scope, 'pdf-source-' + ordinal)),
      candidate = expectedCandidates(run.fixture.pages)[ordinal - 1];
    await source.getByText('Исходный текст и ячейки', { exact: true }).click();
    const text = await source.textContent();
    assert.ok(text.includes(candidate.original_text));
    for (const cell of candidate.original_cells) {
      assert.ok(text.includes(cell.coordinate));
      assert.ok(text.includes(`«${cell.value}»`));
    }
  }
  if (run.fixture.pages === 2) {
    assert.equal(await tid(scope, 'pdf-overlap-warning').count(), 0);
    for (const ordinal of [2, 4]) await literalRow(ordinal);
  } else {
    await visible(tid(scope, 'pdf-overlap-warning'));
    await visible(tid(scope, 'pdf-source-1'));
    const nav = await visible(tid(scope, 'pdf-source-page-nav'));
    for (const ordinal of [21, 41, 61]) {
      await tid(nav, 'pdf-source-next').click();
      await visible(tid(scope, 'pdf-source-' + ordinal));
    }
    await literalRow(64);
    assert.ok(await tid(nav, 'pdf-source-next').isDisabled());
    await tid(nav, 'pdf-source-prev').click();
    await visible(tid(scope, 'pdf-source-41'));
  }
}
async function browserPlan(page, scope, client, run, products) {
  const initial = await postClick(
    page,
    tid(scope, 'spec-refresh-plan'),
    plans(run),
  );
  assert.deepEqual(initial.body, {});
  assert.equal(initial.headers['if-match'], '"0"');
  let p = initial.data;
  assert.equal(p.version, 1);
  assert.equal(p.rowCount, 4);
  assert.equal(p.unresolvedCount, 2);
  assert.equal(p.groupCount, 0);
  assert.deepEqual(p.selectedGroupIds, []);
  await visible(scope.getByText(new RegExp('^План №' + p.version + ' ·')));
  for (const c of expectedCandidates(2).filter((c) => c.row_kind === 'DATA')) {
    const all = await planRows(client, run, p),
      row = all[c.ordinal - 1],
      product = matchIdentity(row, c, products);
    const loc = await visible(tid(scope, 'spec-match-row-' + c.ordinal));
    await tid(loc, 'spec-candidate').selectOption(product.id);
    await tid(loc, 'spec-confirm-identity').check();
    await tid(loc, 'spec-confirm-unit').check();
    const body = manualBody(row, c, product);
    await tid(loc, 'spec-match-reason').fill(body.reason);
    const previous = p,
      reply = await postClick(
        page,
        tid(loc, 'spec-identify'),
        plans(run) + '/' + p.planId + '/decisions',
      );
    assert.deepEqual(reply.body, body);
    assert.equal(reply.headers['if-match'], `"${previous.version}"`);
    p = reply.data;
    assert.equal(p.version, previous.version + 1);
    assert.equal(p.unresolvedCount, previous.unresolvedCount - 1);
    assert.notEqual(p.planId, previous.planId);
    assert.equal(p.groupCount, 0);
    assert.deepEqual(p.selectedGroupIds, []);
    await visible(scope.getByText(new RegExp('^План №' + p.version + ' ·')));
  }
  assert.equal(p.unresolvedCount, 0);
  assert.deepEqual(await read(client, plans(run) + '/current'), p);
  assert.deepEqual(
    await read(client, plans(run) + '/' + p.planId + '/groups?limit=50'),
    [],
  );
  return p;
}
// synchronize(kind, proof) MUST be supplied by the actual owned orchestrator.
// It returns only after exact DB receipt/unchanged current approval is verified
// and the requested owner-controlled fixture generation change is committed.
// No direct SQL access or source bytes here; same browser session proves denial.
let stage = 'startup';
export async function runPdfTechnicalBrowser({
  browser,
  browserRun,
  overlapRun,
  products,
  synchronize,
}) {
  fixtureRun(browserRun, 2);
  fixtureRun(overlapRun, 16);
  assert.equal(typeof synchronize, 'function');
  assert.equal(products.length, 32);
  assert.notEqual(browserRun.runId, overlapRun.runId);
  assert.notEqual(browserRun.inquiryId, overlapRun.inquiryId);
  let active;
  try {
    stage = 'desktop-auth';
    active = await loginBrowser(browser, browserRun);
    const { page, client, principal, verify } = active;
    await extractionRead(client, browserRun);
    await noFreshProcessing(client, browserRun);
    const scope = await openRun(page, browserRun);
    await sourceEvidence(scope, browserRun);
    stage = 'desktop-matching';
    const p = await browserPlan(page, scope, client, browserRun, products);
    stage = 'desktop-technical-approval';
    const initial = await current(client, browserRun);
    assert.equal(initial.status, 'NONE');
    assert.equal(initial.version, 0);
    const draft = await life(
      page,
      scope,
      client,
      browserRun,
      { ...initial, planId: p.planId },
      'CREATE',
      'Synthetic PDF browser explicit draft',
    );
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.unresolvedCount, 0);
    assert.deepEqual(draft.blockingWarningCodes, []);
    const review = await life(
      page,
      scope,
      client,
      browserRun,
      draft,
      'SUBMIT',
      'Synthetic PDF browser explicit review submission',
    );
    assert.equal(review.status, 'IN_REVIEW');
    await read(client, handoff(browserRun), 404);
    const approved = await life(
      page,
      scope,
      client,
      browserRun,
      review,
      'APPROVE',
      'Synthetic PDF browser responsible engineer approval',
    );
    approvedHead(approved);
    assert.equal(approved.approval.actorId, principal.id);
    checkLines(
      browserRun,
      await technicalLines(client, browserRun, approved.revisionId),
      products,
    );
    stage = 'desktop-handoff';
    const binding = await handoffInput(client, browserRun, approved);
    const panel = await visible(tid(scope, 'pdf-handoff'));
    assert.ok(
      await (await visible(tid(panel, 'pdf-handoff-issue'))).isDisabled(),
    );
    await tid(panel, 'pdf-handoff-confirm').check();
    const issued = await postClick(
      page,
      tid(panel, 'pdf-handoff-issue'),
      handoff(browserRun),
    );
    assert.deepEqual(issued.body, binding.body);
    assert.equal(issued.headers['if-match'], `"${approved.version}"`);
    const key = issued.headers['idempotency-key'];
    assert.match(key, uuid);
    const receipt = issued.data;
    await assertHandoff(
      client,
      browserRun,
      approved,
      binding,
      receipt,
      products,
    );
    const visual = await visible(tid(panel, 'pdf-handoff-receipt'));
    assert.ok((await visual.textContent()).includes(receipt.handoffDigest));
    assert.deepEqual(
      await mutate(client, handoff(browserRun), binding.body, {
        version: approved.version,
        key,
      }),
      receipt,
    );
    const proof = { h: approved, binding, key, receipt };
    const marker = {
      runId: browserRun.runId,
      documentId: browserRun.documentId,
      inquiryId: browserRun.inquiryId,
      revisionId: approved.revisionId,
      revisionDigest: approved.revisionDigest,
      eventDigest: approved.eventHeadDigest,
      handoffId: receipt.handoffId,
      handoffDigest: receipt.handoffDigest,
      requestId: key,
    };
    stage = 'corpus-revocation';
    await synchronize('corpus-revoke', marker);
    await assertStale(client, browserRun, proof, { sourceRevoked: true });
    await synchronize('corpus-reenable', marker);
    await assertStale(client, browserRun, proof, { sourceRevoked: true });
    await noFreshProcessing(client, browserRun);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const staleScope = await openRun(page, browserRun, true);
    const staleGate = tid(staleScope, 'pdf-engineering-gate');
    if ((await staleGate.getAttribute('data-state')) === 'ready')
      await visible(tid(staleScope, 'pdf-handoff-unavailable'));
    else await visible(staleGate.getByRole('alert'));
    await disabledOrAbsent(tid(staleScope, 'pdf-handoff-issue'));
    await disabledOrAbsent(tid(staleScope, 'eng-approve'));
    verify();
    // Read actual fully-resolved overlapping result on mobile. Approval and
    // handoff cannot become enabled even though every distinct SKU was resolved.
    stage = 'mobile-overlap';
    const mobile = await loginBrowser(browser, overlapRun, true);
    try {
      const mobileScope = await openRun(mobile.page, overlapRun);
      await sourceEvidence(mobileScope, overlapRun);
      const h = await current(mobile.client, overlapRun);
      assert.equal(h.status, 'IN_REVIEW');
      assert.equal(h.unresolvedCount, 0);
      assert.deepEqual(h.blockingWarningCodes, [overlap]);
      await disabledOrAbsent(tid(mobileScope, 'eng-approve'));
      await disabledOrAbsent(tid(mobileScope, 'pdf-handoff-issue'));
      await visible(tid(mobileScope, 'pdf-handoff-unavailable'));
      await read(mobile.client, handoff(overlapRun), 404);
      assert.ok(
        await mobile.page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      );
      mobile.verify();
      await mutate(mobile.client, '/v1/staff/auth/logout');
    } finally {
      await mobile.context.close();
    }
    await mutate(client, '/v1/staff/auth/logout');
    return marker;
  } finally {
    if (active) await active.context.close();
  }
}

async function synchronizeOwned(kind, proof) {
  assert.ok(['corpus-revoke', 'corpus-reenable'].includes(kind));
  const marker = '/tmp/m46-pdf-tech-' + kind;
  writeFileSync(marker + '.new', JSON.stringify(proof), {
    flag: 'wx',
    mode: 0o600,
  });
  renameSync(marker + '.new', marker);
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (existsSync(marker + '-done')) return;
    await delay(100);
  }
  throw new Error('OWNED_CORPUS_MARKER_TIMEOUT');
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  let relay, next, browser;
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
  try {
    assert.equal(process.env.NEXT_PUBLIC_M46_SPECIFICATIONS, 'v1');
    assert.equal(
      process.env.NEXT_PUBLIC_M46_PDF_POSITIVE,
      'sealed-synthetic-v1',
    );
    for (const key of [
      'STAFF_DATABASE_URL',
      'M46_PDF_PROCESSOR_DATABASE_URL',
      'M46_PDF_PARSER_TOKEN',
      'MIGRATION_DATABASE_URL',
      'M46_PDF_POS_RAW_DATABASE_URL',
    ])
      assert.equal(process.env[key], undefined);
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const { startBrowserRelay } = await import('./m46-browser-relay.mjs');
    const { chromium } = await import('playwright');
    relay = await startBrowserRelay('browser');
    next = spawn(
      process.execPath,
      ['/repo/apps/web/.next/standalone/apps/web/server.js'],
      {
        cwd: '/repo/apps/web/.next/standalone',
        env: childEnv,
        stdio: 'ignore',
      },
    );
    const end = Date.now() + 60000;
    let ready = false;
    while (Date.now() < end) {
      if (next.exitCode !== null) throw new Error('NEXT_EXITED');
      try {
        const r = await fetch(
          WEB + '/staff/inquiries/' + input.browserRun.inquiryId,
          { signal: AbortSignal.timeout(2000) },
        );
        if (r.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // Retry only the owned loopback Next listener until the bounded deadline.
      }
      await delay(200);
    }
    assert.ok(ready, 'NEXT_START_TIMEOUT');
    browser = await chromium.launch({ env: childEnv });
    const proof = await runPdfTechnicalBrowser({
      browser,
      ...input,
      synchronize: synchronizeOwned,
    });
    console.log(JSON.stringify(proof));
  } catch (e) {
    const code = /^PDF_TECH_HTTP_[A-Z0-9_]+$/.test(e?.message ?? '')
      ? e.message
      : (e?.name ?? 'ERROR');
    console.error('PDF_TECH_BROWSER_FAILURE:' + stage + ':' + code);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (next && next.exitCode === null) {
      next.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => next.once('exit', resolve)),
        delay(4000),
      ]);
      if (next.exitCode === null) next.kill('SIGKILL');
    }
    if (relay) await relay();
  }
}
