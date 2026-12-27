import { spawn, type ChildProcess } from 'node:child_process';
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  chromium,
  type BrowserContext,
  type Page,
  type Response,
} from 'playwright';
import { expect, it } from 'vitest';
import {
  openLab,
  contentRead,
  contentWrite,
  contentPublish,
  publicContent,
  staffPages,
  data,
  http,
  type Actor,
  type SyntheticCredentials,
  type Kind,
  type Receipt,
  type Lab,
} from './content-runtime.helpers.js';

type BrowserActor = Actor & { credentials: SyntheticCredentials };
async function browserActor(
  lab: Lab,
  permissions: string[],
  label: string,
): Promise<BrowserActor> {
  let credentials: SyntheticCredentials | undefined;
  const actor = await lab.actor(permissions, label, false, (c) => {
    credentials = c;
  });
  if (!credentials) throw Error('Missing isolated browser fixture credentials');
  return { ...actor, credentials };
}
const url = 'http://127.0.0.1:3000';
const path = '/staff/content/pages';
const originApi = '/api';
const synthetic = 'SYN_BROWSER_SOURCE';
const ids: Record<Kind, string> = {
  SERVICE: 'service',
  PANEL: 'panel',
  ARTICLE: 'article',
  CASE: 'case',
};
const titles: Record<Kind, string> = {
  SERVICE: 'Учебный браузерный сервис',
  PANEL: 'Учебный браузерный щит',
  ARTICLE: 'Учебная браузерная статья',
  CASE: 'Учебный браузерный кейс',
};
const proof = 'SYN_BROWSER_OWNER';
const out = process.env.R1_018_BROWSER_EVIDENCE;
const notes: string[] = [];
const log = (msg: string) => {
  notes.push(msg);
  console.log('PASS BROWSER ' + msg);
};
const field = (p: Page, id: string) => p.locator('[id="field-' + id + '"]');
const responseFor = (
  p: Page,
  method: string,
  route: string,
  status: number,
  action: () => Promise<unknown>,
) =>
  Promise.all([
    p.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === originApi + route &&
        r.request().method() === method,
    ),
    action(),
  ]).then(([r]) => {
    expect(r.status(), route + ' actual status').toBe(status);
    return r;
  });
async function idle(p: Page) {
  await p.getByRole('heading', { name: 'Страницы', exact: true }).waitFor();
  await p.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent === 'Обновить список',
      )?.disabled,
  );
}
async function screenshot(p: Page, name: string) {
  if (out) {
    if (name.includes('mobile')) {
      await p.evaluate(() => {
        const article = document.querySelector('article');
        if (article)
          scrollTo(
            0,
            Math.max(
              0,
              window.scrollY + article.getBoundingClientRect().top - 135,
            ),
          );
      });
    } else await p.evaluate(() => scrollTo(0, 0));
    await p.screenshot({ path: join(out, name), fullPage: false });
  }
}
async function readReceipt(r: Response): Promise<Receipt> {
  const payload = await r.json();
  expect(payload.data.id).toMatch(/^[a-f0-9-]{36}$/);
  return payload.data as Receipt;
}
async function freePort() {
  const s = netServer();
  await new Promise<void>((ok, fail) => {
    s.once('error', fail);
    s.listen(0, '127.0.0.1', ok);
  });
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}
async function closed(p: number) {
  const s = netServer();
  try {
    await new Promise<void>((ok, fail) => {
      s.once('error', fail);
      s.listen(p, '127.0.0.1', ok);
    });
    await new Promise<void>((ok) => s.close(() => ok()));
    return true;
  } catch {
    return false;
  }
}
async function stopChild(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const done = once(proc, 'exit');
  proc.kill('SIGTERM');
  const finished = await Promise.race([
    done,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  if (finished === null) {
    proc.kill('SIGKILL');
    await done;
    throw Error('Next required forced shutdown');
  }
}
async function login(p: Page, actor: BrowserActor) {
  await p.goto(url + path);
  await p.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
  await p.getByLabel('Email', { exact: true }).fill(actor.credentials.email);
  await p
    .getByLabel('Пароль', { exact: true })
    .fill(actor.credentials.password);
  await responseFor(p, 'POST', '/v1/staff/auth/login', 200, () =>
    p.getByRole('button', { name: 'Войти', exact: true }).click(),
  );
  await idle(p);
}
async function open(p: Page, title: string) {
  await idle(p);
  await p
    .getByRole('button', { name: new RegExp(title) })
    .first()
    .click();
  await idle(p);
  await field(p, 'title').waitFor();
}
async function tab(p: Page, name: string) {
  await idle(p);
  await p.getByRole('button', { name, exact: true }).click();
  await idle(p);
}
async function groupAdd(p: Page, id: string, button: string) {
  await field(p, id).getByRole('button', { name: button, exact: true }).click();
}
async function safeDOM(p: Page) {
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'viewport has no horizontal overflow',
  ).toBe(true);
}
async function createPage(p: Page, kind: Kind, slug: string) {
  await idle(p);
  await p.getByRole('button', { name: 'Новая страница', exact: true }).click();
  await p
    .getByLabel('Шаблон новой страницы', { exact: true })
    .selectOption(kind);
  await p.getByLabel('Постоянный slug').fill(slug);
  await field(p, 'title').fill(titles[kind]);
  await field(p, 'description').fill(
    'Синтетическое содержимое для изолированной проверки',
  );
  if (kind === 'SERVICE' || kind === 'PANEL') {
    if (kind === 'PANEL')
      await p.getByRole('combobox', { name: /Режим/ }).selectOption('STANDARD');
    await groupAdd(p, 'inputs', 'Добавить пункт');
    await field(p, 'inputs.0').fill('Учебные исходные данные');
    await groupAdd(p, 'items', 'Добавить позицию');
    await field(p, 'items.0.title').fill('Учебная позиция');
    await field(p, 'items.0.description').fill('Согласуемое описание позиции');
    await groupAdd(p, 'documents', 'Добавить пункт');
    await field(p, 'documents.0').fill('Перечень учебных документов');
    if (kind === 'SERVICE') {
      await p.getByText('Карточка в обзоре услуг', { exact: true }).click();
      await field(p, 'overviewIntro').fill('Отдельное вступление для обзора');
      await groupAdd(p, 'overviewBullets', 'Добавить пункт');
      await field(p, 'overviewBullets.0').fill('Пункт учебного обзора');
    } else {
      await groupAdd(p, 'bom', 'Добавить позицию BOM');
      await field(p, 'bom.0.name').fill('Учебная деталь');
      await field(p, 'bom.0.quantity').fill('2');
      await field(p, 'bom.0.unit').fill('шт.');
      await field(p, 'bom.0.reference.partNumber').fill('SYN-PART-01');
    }
  } else if (kind === 'ARTICLE') {
    await field(p, 'introduction').fill('Учебное введение');
    await field(p, 'explanation').fill('Учебное техническое объяснение');
    await field(p, 'conclusions').fill('Учебные выводы');
  } else {
    await field(p, 'objectDescription').fill('Вымышленный обезличенный объект');
    await field(p, 'task').fill('Учебная задача');
    await field(p, 'workPerformed').fill('Учебная работа');
    await field(p, 'result').fill('Синтетический результат');
  }
  await p.getByText('Служебное основание', { exact: true }).click();
  await field(p, 'sourceReference').fill(synthetic);
  await safeDOM(p);
  const r = await responseFor(p, 'POST', staffPages, 201, () =>
    p.getByRole('button', { name: 'Создать черновик', exact: true }).click(),
  );
  const result = await readReceipt(r);
  expect(result.state).toBe('DRAFT_ONLY');
  expect(result.version).toBe(1);
  await idle(p);
  return result;
}
async function previewPage(p: Page, r: Receipt) {
  const preview = await responseFor(
    p,
    'GET',
    staffPages + '/' + r.id + '/preview',
    200,
    () => p.getByRole('button', { name: 'Предпросмотр', exact: true }).click(),
  );
  await idle(p);
  const body = (await preview.json()).data;
  expect(body.draftRevisionId).toBe(r.currentDraftRevisionId);
  expect(body.version).toBe(r.version);
  expect(body.readyForReview).toBe(true);
  expect(
    await p
      .getByText('Предпросмотр черновика №' + r.latestRevisionNo, {
        exact: true,
      })
      .isVisible(),
  ).toBe(true);
  expect(
    await p.getByRole('article').getByText(synthetic, { exact: false }).count(),
  ).toBe(0);
  await safeDOM(p);
}
async function publishPage(p: Page, r: Receipt, kind: Kind) {
  await responseFor(p, 'GET', staffPages + '/' + r.id + '/preview', 200, () =>
    p.getByRole('button', { name: 'Публикация', exact: true }).click(),
  );
  await idle(p);
  await p.getByLabel('Основание одобрения владельцем').fill(proof);
  if (kind === 'PANEL')
    await p
      .getByLabel('Основание инженерного подтверждения BOM')
      .fill('SYN_BROWSER_ENGINEERING');
  await p.getByLabel('Факты и права подтверждены для этой редакции').check();
  await p.getByRole('button', { name: /Опубликовать редакцию/ }).click();
  await p
    .getByRole('button', { name: 'Отмена', exact: true })
    .and(p.locator(':focus'))
    .waitFor({ timeout: 5000 });
  const response = await responseFor(
    p,
    'POST',
    staffPages + '/' + r.id + '/publish',
    200,
    () => p.getByRole('button', { name: 'Подтвердить', exact: true }).click(),
  );
  await idle(p);
  const cur = await readReceipt(response);
  expect(cur.publishedRevisionId).toBe(r.currentDraftRevisionId);
  expect(cur.currentDraftRevisionId).toBeNull();
  return { cur, requestId: response.headers()['x-request-id'] };
}
async function rootRow(lab: Lab, id: string) {
  const result = await lab.owner.query(
    'SELECT version,current_draft_revision_id::text,published_revision_id::text,latest_revision_id::text FROM content_page WHERE id=$1::uuid',
    [id],
  );
  expect(result.rows).toHaveLength(1);
  return result.rows[0];
}

// Explicit double opt-in: ordinary CI must not start any local services.
it.runIf(
  process.env.R1_018_RUNTIME_TEST === '1' &&
    process.env.R1_018_BROWSER_RUNTIME_TEST === '1',
)(
  'actual production Next + Nest + PostgreSQL staff content acceptance',
  async () => {
    if (!out) throw Error('Owned browser evidence directory required');
    await mkdir(out, { recursive: true });
    if (!(await closed(3000)))
      throw Error('Origin 3000 already occupied; never touch existing service');
    let nextPort = await freePort();
    const lab = await openLab();
    let next: ChildProcess | undefined,
      proxy: ReturnType<typeof httpServer> | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const contexts: BrowserContext[] = [];
    const nextLogs: string[] = [];
    const pageErrors: string[] = [];
    let actualApiPort = 0;
    try {
      actualApiPort = Number(new URL(lab.guest.baseUrl).port);
      if (actualApiPort === nextPort) nextPort = await freePort();
      const standalone = resolve('apps/web/.next/standalone/apps/web');
      await readFile(join(standalone, 'server.js'));
      next = spawn(process.execPath, ['server.js'], {
        cwd: standalone,
        env: {
          // The web child receives no database, Redis, session or audit credentials.
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          LANG: process.env.LANG,
          TZ: process.env.TZ,
          NEXT_PUBLIC_API_BASE_URL: '/api',
          NODE_ENV: 'production',
          HOSTNAME: '127.0.0.1',
          PORT: String(nextPort),
          NEXT_TELEMETRY_DISABLED: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      next.once('error', () => nextLogs.push('Owned Next could not start'));
      next.stdout?.on('data', (c) => nextLogs.push(String(c)));
      next.stderr?.on('data', (c) => nextLogs.push(String(c)));
      proxy = httpServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1:3000');
        const backend = u.pathname.startsWith('/api/v1/');
        const upstream = httpRequest(
          {
            hostname: '127.0.0.1',
            port: backend ? actualApiPort : nextPort,
            path: backend
              ? u.pathname.slice(4) + u.search
              : u.pathname + u.search,
            method: req.method,
            headers: req.headers,
          },
          (incoming) => {
            res.writeHead(incoming.statusCode ?? 502, incoming.headers);
            incoming.pipe(res);
          },
        );
        upstream.on('error', () => {
          if (!res.headersSent) res.writeHead(502);
          res.end('Owned test upstream unavailable');
        });
        req.pipe(upstream);
      });
      await new Promise<void>((ok, fail) => {
        proxy!.once('error', fail);
        proxy!.listen(3000, '127.0.0.1', ok);
      });
      let initial = '';
      for (let i = 0; i < 80; i++) {
        try {
          const r = await fetch(url + path, {
            signal: AbortSignal.timeout(2000),
          });
          if (r.ok) {
            initial = await r.text();
            break;
          }
        } catch {
          /* owned service startup */
        }
        await new Promise((ok) => setTimeout(ok, 250));
      }
      expect(initial).toContain('noindex');
      expect(initial).not.toContain(synthetic);
      browser = await chromium.launch({
        executablePath: process.env.R1_018_BROWSER_CHROMIUM ?? '/tmp/chromium',
        args: ['--disable-dev-shm-usage', '--no-sandbox'],
      });
      const mk = async (width: number) => {
        const context = await browser!.newContext({
          viewport: { width, height: 900 },
        });
        contexts.push(context);
        const p = await context.newPage();
        p.on('pageerror', (e) => {
          pageErrors.push(e.name);
        });
        return p;
      };
      const writer = await browserActor(
        lab,
        [contentRead, contentWrite],
        'browser-writer',
      );
      const publisher = await browserActor(
        lab,
        [contentRead, contentPublish],
        'browser-publisher',
      );
      const other = await lab.actor(
        [contentRead, contentWrite],
        'browser-other',
      );
      const reader = await browserActor(lab, [contentRead], 'browser-reader');
      const wp = await mk(360),
        pp = await mk(1280);
      await login(wp, writer);
      log('real login via Nest/staff session, mobile width 360');
      const rows = new Map<
        Kind,
        { slug: string; draft: Receipt; pub?: Receipt; publishRequest?: string }
      >();
      for (const kind of ['SERVICE', 'PANEL', 'ARTICLE', 'CASE'] as const) {
        const slug = 'qa-browser-' + ids[kind] + '-' + lab.runId;
        const draft = await createPage(wp, kind, slug);
        expect((await rootRow(lab, draft.id)).current_draft_revision_id).toBe(
          draft.currentDraftRevisionId,
        );
        expect(
          (await lab.guest.request('GET', publicContent + '/' + slug)).status,
        ).toBe(404);
        await previewPage(wp, draft);
        if (kind === 'ARTICLE')
          await screenshot(wp, 'actual-mobile-article-preview.png');
        rows.set(kind, { slug, draft });
        log(
          '360 real create + protected preview ' +
            kind +
            '; anonymous unpublished 404',
        );
      }
      const service = rows.get('SERVICE')!;
      http(
        await lab.guest.request(
          'GET',
          staffPages +
            '/' +
            service.draft.id +
            '/preview?revisionId=' +
            service.draft.currentDraftRevisionId,
        ),
        401,
        'AUTH_REQUIRED',
      );
      await tab(wp, 'Публикация');
      expect(
        await wp
          .getByText('Необходимо отдельное право публикации.')
          .isVisible(),
      ).toBe(true);
      log('anonymous protected preview denied and writer cannot publish');
      await login(pp, publisher);
      log('real publisher login, desktop 1280');
      for (const kind of ['SERVICE', 'PANEL', 'ARTICLE', 'CASE'] as const) {
        const row = rows.get(kind)!;
        await open(pp, titles[kind]);
        expect(await field(pp, 'title').isEditable()).toBe(false);
        await safeDOM(pp);
        await previewPage(pp, row.draft);
        if (kind === 'PANEL')
          await screenshot(pp, 'actual-desktop-panel-preview.png');
        const { cur, requestId } = await publishPage(pp, row.draft, kind);
        row.pub = cur;
        row.publishRequest = requestId;
        const publicResult = await lab.guest.request(
          'GET',
          publicContent + '/' + row.slug,
        );
        http(publicResult, 200);
        const p = data(publicResult);
        expect(p.content).toMatchObject({ kind, title: titles[kind] });
        const raw = JSON.stringify(publicResult.body);
        for (const denied of [
          synthetic,
          proof,
          row.draft.id,
          row.draft.currentDraftRevisionId!,
        ])
          expect(raw).not.toContain(denied);
        expect((await rootRow(lab, row.draft.id)).published_revision_id).toBe(
          cur.publishedRevisionId,
        );
        const audit = await lab.owner.query(
          "SELECT action,request_id::text AS request FROM audit_event WHERE entity_type='ContentPage' AND entity_id=$1::uuid AND outcome='SUCCESS' AND action='content.page.published'",
          [cur.id],
        );
        expect(audit.rows).toEqual([
          { action: 'content.page.published', request: requestId },
        ]);
        log(
          '1280 actual publisher read-only ' +
            kind +
            '; exact publish pointer, anonymous 200, private projection and audit',
        );
      }
      // Writer has the old page selected; explicitly reopen after publication.
      await open(wp, titles.SERVICE);
      await field(wp, 'title').fill('Первый обновлённый учебный вариант');
      const save1 = await responseFor(
        wp,
        'PUT',
        staffPages + '/' + service.draft.id + '/draft',
        200,
        () =>
          wp
            .getByRole('button', { name: 'Сохранить черновик', exact: true })
            .click(),
      );
      await idle(wp);
      const newer = await readReceipt(save1);
      expect(newer.publishedRevisionId).toBe(service.pub!.publishedRevisionId);
      let live = data(
        await lab.guest.request('GET', publicContent + '/' + service.slug),
      );
      expect(live.content).toMatchObject({ title: titles.SERVICE });
      await previewPage(wp, newer);
      expect(
        await wp
          .getByRole('article')
          .getByText('Первый обновлённый учебный вариант', { exact: true })
          .isVisible(),
      ).toBe(true);
      await tab(wp, 'Черновик');
      await field(wp, 'title').fill('Локальные учебные правки');
      // Another real actor's HTTP save bumps the exact persisted version before UI submits.
      const current = data(
        await other.agent.request('GET', staffPages + '/' + service.draft.id),
      );
      const latest = current.latestRevision as {
        payload: Record<string, unknown>;
      };
      const change = await other.agent.write(
        'PUT',
        staffPages + '/' + service.draft.id + '/draft',
        {
          expectedVersion: newer.version,
          payload: { ...latest.payload, title: 'Другая серверная редакция' },
          sourceReference: synthetic,
        },
      );
      http(change, 200);
      const conflict = await responseFor(
        wp,
        'PUT',
        staffPages + '/' + service.draft.id + '/draft',
        409,
        () =>
          wp
            .getByRole('button', { name: 'Сохранить черновик', exact: true })
            .click(),
      );
      await idle(wp);
      expect((await conflict.json()).code).toBe('VERSION_CONFLICT');
      expect(await field(wp, 'title').inputValue()).toBe(
        'Локальные учебные правки',
      );
      await wp.getByRole('button', { name: 'Проверить состояние' }).click();
      await idle(wp);
      expect(
        await wp
          .getByText('Другая серверная редакция', { exact: true })
          .first()
          .isVisible(),
      ).toBe(true);
      await wp
        .getByRole('button', { name: 'Перенести мои правки в новый ввод' })
        .click();
      const recovered = await responseFor(
        wp,
        'PUT',
        staffPages + '/' + service.draft.id + '/draft',
        200,
        () =>
          wp
            .getByRole('button', { name: 'Сохранить черновик', exact: true })
            .click(),
      );
      await idle(wp);
      const recoveredReceipt = await readReceipt(recovered);
      expect(recoveredReceipt.publishedRevisionId).toBe(
        service.pub!.publishedRevisionId,
      );
      live = data(
        await lab.guest.request('GET', publicContent + '/' + service.slug),
      );
      expect(live.content).toMatchObject({ title: titles.SERVICE });
      log(
        'actual save retains old public revision; real independent writer 409 and explicit local recovery',
      );
      await pp.getByRole('button', { name: 'Обновить список' }).click();
      await idle(pp);
      await open(pp, 'Локальные учебные правки');
      await tab(pp, 'Публикация');
      await pp.getByLabel('Причина').selectOption('CONTENT_CORRECTION');
      await pp
        .getByRole('button', { name: 'Снять с публикации', exact: true })
        .click();
      const withdraw = await responseFor(
        pp,
        'POST',
        staffPages + '/' + service.draft.id + '/withdraw',
        200,
        () =>
          pp.getByRole('button', { name: 'Подтвердить', exact: true }).click(),
      );
      await idle(pp);
      const withdrawn = await readReceipt(withdraw);
      expect(withdrawn.state).toBe('WITHDRAWN');
      expect(withdrawn.currentDraftRevisionId).toBeNull();
      http(
        await lab.guest.request('GET', publicContent + '/' + service.slug),
        404,
        'NOT_FOUND',
      );
      const final = await rootRow(lab, withdrawn.id);
      expect(final.published_revision_id).toBeNull();
      expect(final.current_draft_revision_id).toBeNull();
      const decisions = await lab.owner.query(
        'SELECT action,revision_id::text FROM content_publication_decision WHERE page_id=$1::uuid ORDER BY version',
        [withdrawn.id],
      );
      expect(decisions.rows.map((x) => x.action)).toEqual([
        'PUBLISH',
        'WITHDRAW',
      ]);
      const withdrawalAudit = await lab.owner.query(
        "SELECT request_id::text AS request FROM audit_event WHERE entity_type='ContentPage' AND entity_id=$1::uuid AND outcome='SUCCESS' AND action='content.page.withdrawn'",
        [withdrawn.id],
      );
      expect(withdrawalAudit.rows).toEqual([
        { request: withdraw.headers()['x-request-id'] },
      ]);
      log(
        'actual withdraw clears published and draft pointers, public 404, immutable decisions and audit',
      );
      // Reader must have no editing or publish controls.
      const rp = await mk(1280);
      await login(rp, reader);
      await open(rp, titles.ARTICLE);
      expect(await field(rp, 'title').isEditable()).toBe(false);
      expect(
        await rp
          .getByRole('button', { name: 'Сохранить черновик', exact: true })
          .count(),
      ).toBe(0);
      await tab(rp, 'Публикация');
      expect(
        await rp
          .getByText('Необходимо отдельное право публикации.')
          .isVisible(),
      ).toBe(true);
      const denied = await reader.agent.write(
        'PUT',
        staffPages + '/' + rows.get('ARTICLE')!.draft.id + '/draft',
        {
          expectedVersion: rows.get('ARTICLE')!.pub!.version,
          payload: latest.payload,
          sourceReference: null,
        },
      );
      expect(denied.status).toBe(403);
      log('actual reader role cannot write or publish, direct HTTP 403');
      // Verify public listing excludes withdrawn service, all other published rows still exist.
      const list = await lab.guest.request(
        'GET',
        publicContent + '?kind=SERVICE&pageSize=24',
      );
      http(list, 200);
      expect(JSON.stringify(list.body)).not.toContain(service.slug);
      for (const k of ['PANEL', 'ARTICLE', 'CASE'] as const) {
        const row = rows.get(k)!;
        http(
          await lab.guest.request('GET', publicContent + '/' + row.slug),
          200,
        );
      }
      expect(
        await wp.evaluate(() => ({
          local: localStorage.length,
          session: sessionStorage.length,
        })),
      ).toEqual({ local: 0, session: 0 });
      log(
        'public list excludes withdrawn; remaining template projections 200; no browser storage',
      );
      expect(pageErrors, 'browser JavaScript errors').toEqual([]);
      // No new public routes were enabled: proof stays at anonymous API, not public UI.
      await writeFile(
        join(out, 'browser-checks.json'),
        JSON.stringify(
          {
            syntheticOnly: true,
            checks: notes,
            rows: [...rows].map(([kind, row]) => ({
              kind,
              slug: row.slug,
              created: row.draft.id,
              published: row.pub?.publishedRevisionId,
              publishRequest: row.publishRequest,
            })),
            nextPort,
            actualApiPort,
          },
          null,
          2,
        ),
      );
    } finally {
      const cleanupErrors: string[] = [];
      const cleanup = async (label: string, fn: () => Promise<unknown>) => {
        try {
          await fn();
        } catch {
          cleanupErrors.push(label);
        }
      };
      for (const context of contexts)
        await cleanup('browser context', () => context.close());
      if (browser) await cleanup('browser', () => browser!.close());
      if (proxy?.listening)
        await cleanup(
          'proxy',
          () =>
            new Promise<void>((ok, fail) =>
              proxy!.close((e) => (e ? fail(e) : ok())),
            ),
        );
      if (next?.pid) await cleanup('Next', () => stopChild(next!));
      await cleanup('Nest lab', () => lab.close());
      await writeFile(join(out, 'next.log'), nextLogs.join(''));
      const allClosed = await Promise.all([
        closed(3000),
        closed(nextPort),
        ...(actualApiPort ? [closed(actualApiPort)] : []),
      ]);
      await writeFile(
        join(out, 'browser-cleanup.json'),
        JSON.stringify(
          {
            proxy: allClosed[0],
            next: allClosed[1],
            nest: allClosed[2],
            nextPort,
            actualApiPort,
            cleanupErrors,
          },
          null,
          2,
        ),
      );
      expect(cleanupErrors, 'all owned cleanup calls successful').toEqual([]);
      expect(
        allClosed.every(Boolean),
        'owned browser/Nest/Next ports released',
      ).toBe(true);
      console.log(
        'PASS BROWSER owned browser, proxy, Next and Nest stopped; ports released',
      );
    }
  },
  220000,
);
