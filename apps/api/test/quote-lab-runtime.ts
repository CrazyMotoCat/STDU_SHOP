import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createQuoteLabApp } from '../src/quote-lab/server.js';
import type { LabDraftInput } from '../src/quote-lab/types.js';

const engineer = 'E'.repeat(43);
const manager = 'M'.repeat(43);
const input = (
  expiresAt: string,
  procurementSelectionId: string,
  overrides: Partial<LabDraftInput> = {},
): LabDraftInput & { procurementSelectionId: string } => ({
  sellerId: 'seller-a',
  procurementSelectionId,
  expiresAt,
  presentation: 'MIXED',
  detailSectionIds: ['equipment'],
  parts: [
    { id: 'part-a', sectionIds: ['equipment'] },
    { id: 'part-b', sectionIds: ['services', 'delivery'] },
  ],
  terms: 'Учебные условия <script>alert(1)</script>',
  predecessorRevisionId: null,
  ...overrides,
});
type JsonBody = {
  id: string;
  token: string;
  version: number;
  totals: { baseMinor: string; taxMinor: string; totalMinor: string };
  state: {
    feedback: unknown[];
    procurementSelections?: { id: string; version: number }[];
    audit: { action: string }[];
  };
};
async function json(
  base: string,
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  extraHeaders: Record<string, string> = {},
) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(key ? { authorization: 'Bearer ' + key } : {}),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as JsonBody };
}
async function start(dbPath: string, clock: () => Date = () => new Date()) {
  const lab = await createQuoteLabApp({
    dbPath,
    engineerKey: engineer,
    managerKey: manager,
    clock,
  });
  await lab.app.listen(0, '127.0.0.1');
  return { ...lab, base: await lab.app.getUrl() };
}
function pdfText(pdf: Buffer): string {
  const result = spawnSync(
    process.env.QUOTE_LAB_PYTHON ?? 'python',
    [
      '-B',
      '-c',
      'import io,sys; from pypdf import PdfReader; print("\\n".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))',
    ],
    { input: pdf, encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(
    result.status,
    0,
    'pypdf is required; run inside the locked ingestion uv environment',
  );
  return result.stdout;
}

test(
  'real HTTP: immutable approval, PDF, access, replacement, expiry and restart',
  { timeout: 180_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-quote-runtime-'));
    const path = join(dir, 'lab.sqlite');
    let now = Date.now(),
      closed = false;
    const clock = () => new Date(now);
    let lab = await start(path, clock);
    try {
      const expiry = new Date(now + 3_600_000).toISOString();
      const status = async (
        path: string,
        method = 'GET',
        body?: unknown,
        key?: string,
      ) => (await json(lab.base, path, method, body, key)).status;
      assert.equal(await status('/api/staff/state'), 401);
      assert.equal(
        await status('/api/staff/state', 'GET', undefined, engineer),
        403,
      );
      assert.equal(
        await status('/api/staff/basis/approve', 'POST', {}, manager),
        403,
      );
      assert.equal(
        await status(
          '/api/staff/drafts',
          'POST',
          input(expiry, 'not-selected'),
          manager,
        ),
        409,
      );
      assert.equal(
        (
          await json(
            lab.base,
            '/api/staff/basis/approve',
            'POST',
            {},
            engineer,
            { origin: 'https://attacker.invalid' },
          )
        ).status,
        403,
      );
      assert.equal(
        await status('/api/staff/basis/approve', 'POST', {}, engineer),
        200,
      );
      const choose = (
        sellerId: string,
        offerRevisionId: string,
        expectedVersion: number,
        reason: string,
      ) =>
        json(
          lab.base,
          '/api/staff/procurement/select',
          'POST',
          { sellerId, offerRevisionId, expectedVersion, reason },
          manager,
        );
      const reasonA = 'Учебный выбор ALPHA-PRIVATE';
      // Actual competing HTTP requests at the same observed seller version.
      // No request can silently rebind or duplicate the authenticated choice.
      const attempts = await Promise.all([
        choose('seller-a', 'lab-offer-a-50-r1', 0, reasonA),
        choose('seller-a', 'lab-offer-a-50-r1', 0, reasonA),
      ]);
      assert.deepEqual(attempts.map((x) => x.status).sort(), [201, 409]);
      const selectionA = attempts.find((x) => x.status === 201)!;
      const afterRace = (
        await json(lab.base, '/api/staff/state', 'GET', undefined, manager)
      ).body.state;
      assert.deepEqual(
        afterRace.procurementSelections?.map((row) => [row.id, row.version]),
        [[selectionA.body.id, 1]],
      );
      assert.equal(
        afterRace.audit.filter((e) => e.action === 'PROCUREMENT_SELECTED')
          .length,
        1,
      );
      assert.equal(selectionA.body.version, 1);
      assert.equal(
        (await choose('seller-a', 'lab-offer-a-60-r1', 0, 'Другая поставка'))
          .status,
        409,
      );
      assert.equal(
        await status(
          '/api/staff/drafts',
          'POST',
          { ...input(expiry, selectionA.body.id), unexpected: true },
          manager,
        ),
        400,
      );
      assert.equal(
        await status(
          '/api/staff/drafts',
          'POST',
          input(expiry, selectionA.body.id, { terms: 'x'.repeat(4097) }),
          manager,
        ),
        400,
      );
      const draft = await json(
        lab.base,
        '/api/staff/drafts',
        'POST',
        input(expiry, selectionA.body.id, { terms: 'x'.repeat(4096) }),
        manager,
      );
      assert.equal(draft.status, 201);
      const draftId = draft.body.id;
      assert.equal(
        await status(
          '/api/staff/drafts/' + draftId,
          'PUT',
          {
            expectedVersion: 999,
            input: input(expiry, selectionA.body.id),
          },
          manager,
        ),
        409,
      );
      const updated = await json(
        lab.base,
        '/api/staff/drafts/' + draftId,
        'PUT',
        {
          expectedVersion: 1,
          input: input(expiry, selectionA.body.id, {
            presentation: 'SUMMARY',
            detailSectionIds: [],
          }),
        },
        manager,
      );
      assert.equal(updated.status, 200);
      assert.equal(updated.body.version, 2);
      assert.equal(
        await status(
          '/api/staff/drafts/' + draftId,
          'PUT',
          {
            expectedVersion: 2,
            input: input(expiry, selectionA.body.id),
          },
          manager,
        ),
        200,
      );
      const approved = await json(
        lab.base,
        '/api/staff/drafts/' + draftId + '/approve',
        'POST',
        { expectedVersion: 3 },
        manager,
      );
      assert.equal(approved.status, 201);
      const revA = approved.body.id;
      const issue = (revision: string, partIds: string[]) =>
        json(
          lab.base,
          '/api/staff/revisions/' + revision + '/issue',
          'POST',
          { partIds },
          manager,
        );
      assert.equal((await issue(revA, ['part-a'])).status, 409);
      const issuedA = await issue(revA, ['part-a', 'part-b']);
      assert.equal(issuedA.status, 201);
      const tokenA = issuedA.body.token;
      const publicA = await json(lab.base, '/api/public/quotes/' + tokenA);
      assert.equal(publicA.status, 200);
      assert.deepEqual(publicA.body.totals, {
        baseMinor: '20000',
        taxMinor: '4000',
        totalMinor: '24000',
      });
      const privateFields = [
        'internalCostMinor',
        'internalSource',
        'private-lab-source',
        'procurement',
        'offerRevisionId',
        'lab-offer-a-50-r1',
        selectionA.body.id,
        reasonA,
        engineer,
        manager,
      ];
      for (const field of [...privateFields, 'margin'])
        assert(!JSON.stringify(publicA.body).includes(field));
      const html = await (await fetch(lab.base + '/quote/' + tokenA)).text();
      assert(!html.includes('<script>alert(1)</script>'));
      for (const field of privateFields) assert(!html.includes(field));
      const pdfResponse = await fetch(lab.base + '/quote/' + tokenA + '/pdf');
      assert.match(
        pdfResponse.headers.get('content-type') ?? '',
        /application\/pdf/,
      );
      const pdfA = Buffer.from(await pdfResponse.arrayBuffer());
      assert.equal(pdfA.subarray(0, 5).toString(), '%PDF-');
      const extracted = pdfText(pdfA);
      assert(extracted.includes('Учебное ООО'));
      for (const field of privateFields) assert(!extracted.includes(field));
      const feedback = {
        eventId: 'event-000000000001',
        kind: 'INTEREST',
        message: 'Интересно',
      };
      const postFeedback = (value: unknown) =>
        json(
          lab.base,
          '/api/public/quotes/' + tokenA + '/feedback',
          'POST',
          value,
        );
      const first = await postFeedback(feedback);
      assert.equal(first.status, 200);
      assert.deepEqual(await postFeedback(feedback), first);
      assert.equal(
        (await postFeedback({ ...feedback, message: 'другое' })).status,
        409,
      );
      const selectionB = await choose(
        'seller-b',
        'lab-offer-b-50-r1',
        0,
        'Выбран учебный источник Б',
      );
      assert.equal(selectionB.status, 201);
      // A new commercial choice must not rewrite a previously issued public quote or PDF.
      const alternative = await choose(
        'seller-a',
        'lab-offer-a-60-r1',
        1,
        'Учебный выбор ALTERNATE-PRIVATE',
      );
      assert.equal(alternative.status, 201);
      assert.equal(alternative.body.version, 2);
      assert.notEqual(alternative.body.id, selectionA.body.id);
      assert.deepEqual(
        (await json(lab.base, '/api/public/quotes/' + tokenA)).body,
        publicA.body,
      );
      assert.deepEqual(
        Buffer.from(
          await (
            await fetch(lab.base + '/quote/' + tokenA + '/pdf')
          ).arrayBuffer(),
        ),
        pdfA,
      );
      assert.equal(
        await status(
          '/api/staff/drafts',
          'POST',
          input(expiry, selectionA.body.id),
          manager,
        ),
        409,
      );
      const next = await json(
        lab.base,
        '/api/staff/drafts',
        'POST',
        input(expiry, selectionB.body.id, {
          sellerId: 'seller-b',
          predecessorRevisionId: revA,
        }),
        manager,
      );
      assert.equal(next.status, 201);
      const approvedB = await json(
        lab.base,
        '/api/staff/drafts/' + next.body.id + '/approve',
        'POST',
        { expectedVersion: 1 },
        manager,
      );
      assert.equal(approvedB.status, 201);
      const revB = approvedB.body.id;
      const issuedB = await issue(revB, ['part-a', 'part-b']);
      assert.equal(issuedB.status, 201);
      const tokenB = issuedB.body.token;
      assert.equal(await status('/api/public/quotes/' + tokenA), 200);
      assert.equal(
        (await json(lab.base, '/api/public/quotes/' + tokenB)).body.totals
          .totalMinor,
        '26400',
      );
      assert.equal(
        await status(
          '/api/staff/revisions/' + revB + '/replace',
          'POST',
          { previousRevisionId: revA },
          manager,
        ),
        200,
      );
      assert.equal(await status('/api/public/quotes/' + tokenA), 404);
      const archive = await fetch(
        lab.base + '/api/staff/revisions/' + revA + '/pdf',
        { headers: { authorization: 'Bearer ' + manager } },
      );
      assert.deepEqual(Buffer.from(await archive.arrayBuffer()), pdfA);
      assert.equal(
        await status(
          '/api/staff/revisions/' + revB + '/revoke',
          'POST',
          {},
          manager,
        ),
        200,
      );
      assert.equal(await status('/api/public/quotes/' + tokenB), 404);
      assert.equal(
        await status('/api/public/quotes/' + tokenB + '/feedback', 'POST', {
          eventId: 'event-000000000002',
          kind: 'REVISION_REQUESTED',
        }),
        404,
      );
      const staff = await json(
        lab.base,
        '/api/staff/state',
        'GET',
        undefined,
        manager,
      );
      assert(!JSON.stringify(staff.body).includes('tokenHash'));
      assert(!JSON.stringify(staff.body).includes(tokenA));
      assert.equal(staff.body.state.feedback.length, 1);
      assert(!Object.hasOwn(staff.body.state, 'orders'));
      await lab.close();
      closed = true;
      lab = await start(path, clock);
      closed = false;
      const saved = await fetch(
        lab.base + '/api/staff/revisions/' + revA + '/pdf',
        { headers: { authorization: 'Bearer ' + manager } },
      );
      assert.deepEqual(Buffer.from(await saved.arrayBuffer()), pdfA);
      const file = readFileSync(path);
      assert(!file.includes(Buffer.from(tokenA)));
      assert(!file.includes(Buffer.from(engineer)));
      assert.equal(createHash('sha256').update(pdfA).digest('hex').length, 64);
      const last = await json(
        lab.base,
        '/api/staff/drafts',
        'POST',
        input(expiry, alternative.body.id),
        manager,
      );
      assert.equal(last.status, 201);
      const lastApproved = await json(
        lab.base,
        '/api/staff/drafts/' + last.body.id + '/approve',
        'POST',
        { expectedVersion: 1 },
        manager,
      );
      const lastIssue = await issue(lastApproved.body.id, ['part-a', 'part-b']);
      assert.equal(lastIssue.status, 201);
      assert.equal(
        (await json(lab.base, '/api/public/quotes/' + lastIssue.body.token))
          .body.totals.totalMinor,
        '27000',
      );
      now = Date.parse(expiry);
      assert.equal(
        await status('/api/public/quotes/' + lastIssue.body.token),
        404,
      );
    } finally {
      if (!closed) await lab.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'Chromium: engineer, manager and recipient complete the workbench flow',
  { timeout: 180_000 },
  async () => {
    const lab = await start(':memory:');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      browser = await chromium.launch({
        headless: true,
        ...(process.env.QUOTE_LAB_CHROMIUM_PATH
          ? { executablePath: process.env.QUOTE_LAB_CHROMIUM_PATH }
          : {}),
      });
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage();
      const external: string[] = [],
        errors: string[] = [];
      context.on('request', (req) => {
        if (new URL(req.url()).origin !== lab.base) external.push(req.url());
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(lab.base);
      await page.locator('#engineer-key').fill(engineer);
      await page.locator('#engineer-connect').click();
      await page.locator('#basis-approve').click();
      await page.locator('#manager-key').fill(manager);
      await page.locator('#manager-connect').click();
      const confirmChoice = async (offer: string, reason: string) => {
        assert.equal(await page.locator('#procurement-offer').inputValue(), '');
        assert.equal(
          await page.locator('#procurement-select').isEnabled(),
          false,
        );
        await page.locator('#procurement-offer').selectOption(offer);
        assert.equal(
          await page.locator('#procurement-select').isEnabled(),
          false,
        );
        await page.locator('#procurement-reason').fill(reason);
        assert.equal(await page.locator('#draft-save').isEnabled(), false);
        await page.locator('#procurement-select').click();
        await page.waitForFunction(
          (text) =>
            document
              .querySelector('#procurement-current')
              ?.textContent?.includes(text),
          reason,
        );
        assert.equal(await page.locator('#procurement-offer').inputValue(), '');
      };
      const evidence = process.env.QUOTE_LAB_EVIDENCE_DIR;
      if (evidence) mkdirSync(evidence, { recursive: true, mode: 0o700 });
      await page.locator('#seller').selectOption('seller-a');
      assert.equal(await page.locator('#draft-save').isEnabled(), false);
      if (evidence)
        await page
          .locator('#procurement-set')
          .screenshot({ path: join(evidence, 'quote-lab-choice-before.png') });
      await confirmChoice(
        'lab-offer-a-50-r1',
        'Срок поставки подходит для сборки',
      );
      if (evidence)
        await page
          .locator('#procurement-set')
          .screenshot({ path: join(evidence, 'quote-lab-choice-after.png') });
      await page
        .locator('#expiry')
        .fill(new Date(Date.now() + 3_600_000).toISOString());
      await page.locator('#presentation').selectOption('MIXED');
      await page.locator('#detail-1').check();
      await page.locator('#part-2').fill('part-2');
      await page.locator('#part-3').fill('part-2');
      await page.locator('#terms').fill('Учебные условия');
      await page.locator('#draft-save').click();
      await page.locator('#saved-preview').waitFor({ state: 'visible' });
      if (evidence) {
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.locator('#saved-details summary').click();
        await page.screenshot({
          path: join(evidence, 'quote-lab-workbench-desktop.png'),
          fullPage: true,
        });
        await page.locator('#saved-details summary').click();
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await page.locator('#draft-approve').click();
      await page.locator('#issue').click();
      await page.waitForFunction(
        () =>
          !!(document.querySelector('#issued-url') as HTMLInputElement)?.value,
      );
      const urlA = await page.locator('#issued-url').inputValue();
      const recipient = await context.newPage();
      await recipient.goto(urlA);
      assert.match(
        await recipient.locator('h1').innerText(),
        /Коммерческое предложение/,
      );
      if (evidence) {
        await recipient.screenshot({
          path: join(evidence, 'quote-lab-recipient-mobile.png'),
          fullPage: true,
        });
      }
      await recipient.locator('#feedback-message').fill('Нужны изменения');
      await recipient.locator('button[value="REVISION_REQUESTED"]').click();
      await recipient.waitForFunction(() =>
        document
          .querySelector('#feedback-status')
          ?.textContent?.includes('записан'),
      );
      await page.locator('#refresh').click();
      await page.waitForFunction(() =>
        document
          .querySelector('#feedback')
          ?.textContent?.includes('Нужны изменения'),
      );
      const changed = await json(
        lab.base,
        '/api/staff/procurement/select',
        'POST',
        {
          sellerId: 'seller-a',
          offerRevisionId: 'lab-offer-a-60-r1',
          expectedVersion: 1,
          reason: 'NEW-PRIVATE-BASIS',
        },
        manager,
      );
      assert.equal(changed.status, 201);
      await page.locator('#refresh').click();
      await page.locator('#procurement-apply').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#draft-save').isEnabled(), false);
      assert.match(await page.locator('#saved-total').innerText(), /240,00/);
      await page.locator('#procurement-apply').click();
      await page.locator('#draft-save').click();
      await page.waitForFunction(() =>
        document.querySelector('#saved-total')?.textContent?.includes('270,00'),
      );
      assert.equal((await context.request.get(urlA)).status(), 200);
      await page.locator('#seller').selectOption('seller-b');
      assert.equal(await page.locator('#draft-save').isEnabled(), false);
      assert(
        !(await page.locator('#procurement-current').innerText()).includes(
          'NEW-PRIVATE-BASIS',
        ),
      );
      await confirmChoice(
        'lab-offer-b-60-r1',
        'Для второго продавца подтверждён срок поставки',
      );
      await page.locator('#presentation').selectOption('SUMMARY');
      await page.locator('#draft-save').click();
      await page.waitForFunction(() =>
        document.querySelector('#saved-label')?.textContent?.includes('v3'),
      );
      assert.match(await page.locator('#saved-total').innerText(), /297,00/);
      await page.locator('#draft-approve').click();
      await page.locator('#issue').click();
      await page.waitForFunction(
        (old) =>
          (document.querySelector('#issued-url') as HTMLInputElement)?.value !==
            old &&
          !!(document.querySelector('#issued-url') as HTMLInputElement)?.value,
        urlA,
      );
      const urlB = await page.locator('#issued-url').inputValue();
      assert.equal((await context.request.get(urlA)).status(), 200);
      await page.locator('#replace').click();
      await page.locator('#confirm-action').click();
      await page.waitForFunction(() =>
        document.querySelector('#status')?.textContent?.includes('заменена'),
      );
      assert.equal((await context.request.get(urlA)).status(), 404);
      assert.equal((await context.request.get(urlB)).status(), 200);
      await page.locator('#revoke').click();
      await page.locator('#confirm-action').click();
      await page.waitForFunction(() =>
        document.querySelector('#status')?.textContent?.includes('отозван'),
      );
      assert.equal((await context.request.get(urlB)).status(), 404);
      assert.equal(await page.locator('#archive-pdf').isEnabled(), true);
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      }
      assert.deepEqual(
        await page.evaluate(() => [localStorage.length, sessionStorage.length]),
        [0, 0],
      );
      await page.locator('#forget').click();
      assert.equal(await page.locator('#procurement-reason').inputValue(), '');
      assert.equal(
        await page.locator('#procurement-select').isEnabled(),
        false,
      );
      assert(
        !((await page.locator('body').textContent()) || '').includes(
          'Для второго продавца подтверждён срок поставки',
        ),
      );
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      await context.close();
    } finally {
      try {
        await browser?.close();
      } finally {
        await lab.close();
      }
    }
  },
);

test(
  'the documented opt-in CLI starts on loopback and serves the workbench',
  { timeout: 30_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-quote-cli-'));
    const child = spawn(
      process.execPath,
      ['scripts/quote-lab-start.mjs', '--enable-synthetic-lab'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          QUOTE_LAB_PORT: '0',
          QUOTE_LAB_DB: join(dir, 'lab.sqlite'),
          QUOTE_LAB_ENGINEER_KEY: engineer,
          QUOTE_LAB_MANAGER_KEY: manager,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const exited = new Promise<void>((resolve) =>
      child.once('exit', () => resolve()),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const base = await new Promise<string>((resolve, reject) => {
        let output = '';
        timer = setTimeout(
          () => reject(new Error('CLI startup timeout')),
          15_000,
        );
        child.once('error', reject);
        child.once('exit', () =>
          reject(new Error('CLI exited before readiness')),
        );
        child.stdout.on('data', (data: Buffer) => {
          output = (output + data.toString('utf8')).slice(-4096);
          const match =
            /Synthetic quotation lab: (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
          if (match) resolve(match[1]!);
        });
        // Drain stderr, but never expose keys or request data in test logs.
        child.stderr.resume();
      });
      if (timer) clearTimeout(timer);
      const response = await fetch(base);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Бюро предложений/);
    } finally {
      if (timer) clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
      await exited;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
