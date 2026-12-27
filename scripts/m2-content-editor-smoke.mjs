import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const portServer = createServer().listen(0, '127.0.0.1');
await once(portServer, 'listening');
const port = portServer.address().port;
await new Promise((resolve) => portServer.close(resolve));
const url = 'http://127.0.0.1:' + port,
  app = '/staff/content/pages';
const out = process.env.M2_CONTENT_SCREENSHOTS;
if (out) await mkdir(out, { recursive: true });
const next = spawn(
  process.execPath,
  [
    'node_modules/next/dist/bin/next',
    'dev',
    '--hostname',
    '127.0.0.1',
    '--port',
    String(port),
  ],
  {
    cwd: root + 'apps/web',
    env: {
      ...process.env,
      NEXT_PUBLIC_API_BASE_URL: '/fixture',
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
next.stdout.pipe(process.stdout);
next.stderr.pipe(process.stderr);
const base = {
  title: '',
  description: 'Синтетическое описание',
  sortOrder: 1,
  seoTitle: null,
  seoDescription: null,
};
const shared = {
  inputs: ['Учебный ввод'],
  items: [{ title: 'Позиция', description: 'Пояснение' }],
  options: [],
  documents: [],
};
const initial = [
  {
    ...base,
    ...shared,
    kind: 'SERVICE',
    title: 'Учебная услуга',
    overviewIntro: 'Обзорный учебный текст',
    overviewBullets: ['Обзорный пункт'],
  },
  {
    ...base,
    ...shared,
    kind: 'PANEL',
    title: 'Учебный щит',
    panelMode: 'STANDARD',
    bom: [
      {
        name: 'Тестовая деталь',
        quantity: '2',
        unit: 'шт.',
        reference: { kind: 'PRODUCT', productSlug: 'synthetic-product' },
      },
    ],
  },
  {
    ...base,
    kind: 'ARTICLE',
    title: 'Учебная статья',
    introduction: 'Введение',
    explanation: 'Объяснение',
    conclusions: 'Выводы',
    recommendations: [],
  },
  {
    ...base,
    kind: 'CASE',
    title: 'Учебный кейс',
    objectDescription: 'Учебный объект',
    task: 'Задача',
    workPerformed: 'Работа',
    result: 'Результат',
  },
];
const stamp = '2026-01-01T00:00:00.000Z';
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
function fixture(role) {
  const permissions =
    role === 'all'
      ? ['read', 'write', 'publish']
      : role === 'reader'
        ? ['read']
        : role === 'none'
          ? []
          : role === 'writer'
            ? ['read', 'write']
            : ['read', 'publish'];
  const state = {
    role,
    permissions,
    userId: uid(900),
    login: role !== 'anonymous',
    lose: false,
    createLose: '',
    stale: false,
    requests: [],
    pages: [],
    num: 1000,
  };
  function rev(payload, n, source = 'SYNTHETIC_SOURCE') {
    return {
      id: uid(++state.num),
      revisionNo: n,
      schemaVersion: 1,
      createdAt: stamp,
      payload: structuredClone(payload),
      sourceReference: source,
    };
  }
  for (let i = 0; i < 4; i++) {
    const payload = initial[i],
      latest = rev(payload, 2),
      published =
        i === 0
          ? rev({ ...payload, title: 'Прежняя опубликованная услуга' }, 1)
          : null;
    state.pages.push({
      id: uid(i + 1),
      kind: payload.kind,
      slug: 'demo-' + payload.kind.toLowerCase(),
      version: 3,
      currentDraftRevisionId: latest.id,
      publishedRevisionId: published?.id ?? null,
      latestRevisionId: latest.id,
      latestRevisionNo: 2,
      state: published ? 'PUBLISHED_WITH_DRAFT' : 'DRAFT_ONLY',
      createdAt: stamp,
      updatedAt: stamp,
      latestRevision: latest,
      publishedRevision: published,
      history: {
        kind: 'REVISIONS',
        items: [latest, ...(published ? [published] : [])].map(
          ({ payload: unused, ...r }) => {
            void unused;
            return r;
          },
        ),
        pageSize: 20,
        nextCursor: null,
      },
    });
  }
  const receipt = (p) =>
    Object.fromEntries(
      [
        'id',
        'version',
        'currentDraftRevisionId',
        'publishedRevisionId',
        'latestRevisionId',
        'latestRevisionNo',
        'state',
      ].map((key) => [key, p[key]]),
    );
  const update = (p, payload, source) => {
    const r = rev(payload, p.latestRevisionNo + 1, source);
    p.latestRevision = r;
    p.latestRevisionId = r.id;
    p.latestRevisionNo = r.revisionNo;
    p.currentDraftRevisionId = r.id;
    p.version++;
    p.state = p.publishedRevision
      ? 'PUBLISHED_WITH_DRAFT'
      : p.state.startsWith('WITHDRAWN')
        ? 'WITHDRAWN_WITH_DRAFT'
        : 'DRAFT_ONLY';
    return r;
  };
  async function route(r) {
    const request = r.request(),
      u = new URL(request.url()),
      method = request.method(),
      path = u.pathname.replace('/fixture/v1/staff', '');
    const respond = (data, status = 200, extra = {}) =>
      r.fulfill({
        status,
        json: { data, meta: { requestId: uid(999), ...extra } },
      });
    const error = (status, code) =>
      r.fulfill({ status, json: { code, message: code, requestId: uid(999) } });
    if (path === '/auth/csrf') return respond({ token: 'synthetic' });
    if (path === '/auth/login') {
      state.login = true;
      return respond({ id: state.userId });
    }
    if (!state.login) return error(401, 'AUTH_REQUIRED');
    if (path === '/auth/me') return respond({ id: state.userId });
    if (path === '/auth/me/permissions')
      return respond({
        permissions: state.permissions.map((x) => 'content.pages.' + x),
        passwordChangeRequired: false,
      });
    if (path === '/auth/logout') {
      state.login = false;
      return respond({ success: true });
    }
    if (!state.permissions.includes('read')) return error(403, 'FORBIDDEN');
    if (path === '/content/pages' && method === 'GET') {
      assert.equal(u.searchParams.get('pageSize'), '50');
      const kind = u.searchParams.get('kind');
      return respond(
        state.pages
          .filter((p) => !kind || p.kind === kind)
          .map((p) => ({
            ...receipt(p),
            kind: p.kind,
            slug: p.slug,
            title: p.latestRevision.payload.title,
            createdAt: stamp,
            updatedAt: stamp,
          })),
        200,
        { pageSize: 50, nextCursor: null },
      );
    }
    if (path === '/content/pages' && method === 'POST') {
      if (!state.permissions.includes('write')) return error(403, 'FORBIDDEN');
      const b = request.postDataJSON();
      assert.deepEqual(Object.keys(b).sort(), [
        'payload',
        'slug',
        'sourceReference',
      ]);
      if (state.pages.some((x) => x.slug === b.slug))
        return error(409, 'SLUG_CONFLICT');
      if (state.createLose === 'before') {
        state.createLose = '';
        state.requests.push({ path, body: b });
        return r.abort('failed');
      }
      const latest = rev(b.payload, 1, b.sourceReference),
        p = {
          id: uid(++state.num),
          kind: b.payload.kind,
          slug: b.slug,
          version: 1,
          currentDraftRevisionId: latest.id,
          publishedRevisionId: null,
          latestRevisionId: latest.id,
          latestRevisionNo: 1,
          state: 'DRAFT_ONLY',
          createdAt: stamp,
          updatedAt: stamp,
          latestRevision: latest,
          publishedRevision: null,
          history: {
            kind: 'REVISIONS',
            items: [],
            pageSize: 20,
            nextCursor: null,
          },
        };
      state.pages.push(p);
      state.requests.push({ path, body: b });
      if (state.createLose === 'committed') {
        state.createLose = '';
        return r.abort('failed');
      }
      return respond(receipt(p), 201);
    }
    const seg = path.split('/'),
      p = state.pages.find((x) => x.id === seg[3]);
    if (!p) return error(404, 'NOT_FOUND');
    if (method === 'GET' && !seg[4]) {
      assert.equal(u.searchParams.get('history'), 'REVISIONS');
      assert.equal(u.searchParams.get('pageSize'), '20');
      return respond(p);
    }
    if (method === 'GET' && seg[4] === 'preview') {
      if (!p.currentDraftRevisionId)
        return error(409, 'INVALID_STATE_TRANSITION');
      if (u.searchParams.get('revisionId') !== p.currentDraftRevisionId)
        return error(409, 'VERSION_CONFLICT');
      const content = structuredClone(p.latestRevision.payload);
      if (content.kind === 'PANEL')
        content.bom[0].reference = { kind: 'UNAVAILABLE' };
      const issues =
        content.kind === 'PANEL'
          ? [{ field: 'bom.0.reference', code: 'PRODUCT_NOT_PUBLISHED' }]
          : [];
      return respond({
        id: p.id,
        version: p.version,
        draftRevisionId: p.currentDraftRevisionId,
        draftRevisionNo: p.latestRevisionNo,
        publishedRevisionNo: p.publishedRevision?.revisionNo ?? null,
        slug: p.slug,
        canonicalPath:
          '/' +
          {
            SERVICE: 'engineering',
            PANEL: 'panels',
            ARTICLE: 'articles',
            CASE: 'cases',
          }[p.kind] +
          '/' +
          p.slug,
        readyForReview: !issues.length,
        issues,
        content,
      });
    }
    const b = request.postDataJSON();
    state.requests.push({ path, body: b });
    assert.equal(request.headers()['x-csrf-token'], 'synthetic');
    if (seg[4] === 'draft' && state.stale) {
      state.stale = false;
      update(
        p,
        { ...p.latestRevision.payload, title: 'Изменено другим редактором' },
        p.latestRevision.sourceReference,
      );
      return error(409, 'VERSION_CONFLICT');
    }
    if (b.expectedVersion !== p.version) return error(409, 'VERSION_CONFLICT');
    if (seg[4] === 'draft') {
      if (!state.permissions.includes('write')) return error(403, 'FORBIDDEN');
      assert.equal(method, 'PUT');
      assert.deepEqual(Object.keys(b).sort(), [
        'expectedVersion',
        'payload',
        'sourceReference',
      ]);
      update(p, b.payload, b.sourceReference);
      if (state.lose) {
        state.lose = false;
        return r.abort('failed');
      }
      return respond(receipt(p));
    }
    if (!state.permissions.includes('publish')) return error(403, 'FORBIDDEN');
    if (seg[4] === 'publish') {
      assert.deepEqual(Object.keys(b).sort(), [
        'confirmFactsAndRights',
        'draftRevisionId',
        'engineeringApprovalReference',
        'expectedVersion',
        'ownerApprovalReference',
      ]);
      assert.equal(b.draftRevisionId, p.currentDraftRevisionId);
      assert.equal(b.confirmFactsAndRights, true);
      p.publishedRevision = p.latestRevision;
      p.publishedRevisionId = p.latestRevision.id;
      p.currentDraftRevisionId = null;
      p.version++;
      p.state = 'PUBLISHED';
      return respond(receipt(p));
    }
    if (seg[4] === 'withdraw') {
      assert.equal(b.publishedRevisionId, p.publishedRevisionId);
      assert.equal(b.reason, 'CONTENT_CORRECTION');
      p.publishedRevision = null;
      p.publishedRevisionId = null;
      p.currentDraftRevisionId = null;
      p.version++;
      p.state = 'WITHDRAWN';
      return respond(receipt(p));
    }
    return error(404, 'NOT_FOUND');
  }
  return { state, route };
}
const checks = [];
function ok(label) {
  checks.push(label);
  console.log('PASS ' + label);
}
let browser;
try {
  let available = false;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(url + app, { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        available = true;
        break;
      }
    } catch {
      /* Wait for the owned Next server. */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert(available, 'Next dev failed to start');
  const ssr = await (await fetch(url + app)).text();
  assert(!ssr.includes('SYNTHETIC_SOURCE'));
  assert(ssr.includes('noindex'));
  ok('staff initial HTML noindex; no fixture sources');
  browser = await chromium.launch({
    executablePath: process.env.M2_CONTENT_CHROMIUM || undefined,
    args: ['--disable-dev-shm-usage', '--no-sandbox'],
  });
  for (const width of [360, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
    });
    const fx = fixture('all');
    await context.route('**/fixture/v1/staff/**', fx.route);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const select = async (name) => {
      await page
        .getByRole('button', { name: new RegExp(name) })
        .first()
        .click();
    };
    const idle = async () => {
      await page.getByRole('button', { name: 'Обновить список' }).waitFor();
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('button')).find(
            (b) => b.textContent === 'Обновить список',
          )?.disabled,
      );
    };
    const overflow = async () =>
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        'horizontal overflow at ' + width,
      );
    const record = async (title) => {
      await idle();
      await select(title);
      await idle();
    };
    const tab = async (name) => {
      await page.getByRole('button', { name, exact: true }).click();
      await idle();
    };
    await page.goto(url + app);
    await page.getByRole('button', { name: /Учебная услуга/ }).waitFor();
    await idle();
    await record('Учебная услуга');
    await overflow();
    if (out)
      await page.screenshot({ path: out + '/staff-editor-' + width + '.png' });
    await page.locator('#field-title').fill('Новая учебная редакция');
    await tab('Предпросмотр');
    assert(await page.getByText('Предпросмотр черновика №2').isVisible());
    assert(
      !(await page
        .getByRole('article')
        .getByText('Новая учебная редакция')
        .count()),
    );
    assert(
      !(await page.getByRole('article').getByText('SYNTHETIC_SOURCE').count()),
    );
    await tab('Публикация');
    assert(
      await page
        .getByRole('button', { name: /Опубликовать редакцию/ })
        .isDisabled(),
    );
    ok(width + ' dirty preview exact saved revision, publication blocked');
    await tab('Черновик');
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await idle();
    assert.equal(
      fx.state.pages[0].publishedRevision.payload.title,
      'Прежняя опубликованная услуга',
    );
    assert.equal(
      fx.state.pages[0].latestRevision.payload.title,
      'Новая учебная редакция',
    );
    ok(width + ' save preserves older live pointer');
    await page.locator('#field-title').fill('Локальные правки');
    fx.state.stale = true;
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await idle();
    assert(await page.getByText('Конфликт редакций').isVisible());
    assert.equal(
      await page.locator('#field-title').inputValue(),
      'Локальные правки',
    );
    await page.getByRole('button', { name: 'Проверить состояние' }).click();
    await idle();
    assert(
      await page
        .getByText('Изменено другим редактором', { exact: true })
        .first()
        .isVisible(),
    );
    await page
      .getByRole('button', { name: 'Перенести мои правки в новый ввод' })
      .click();
    assert.equal(
      await page.locator('#field-title').inputValue(),
      'Локальные правки',
    );
    fx.state.lose = true;
    await page.getByRole('button', { name: 'Сохранить черновик' }).click();
    await idle();
    assert(await page.getByText('Результат не подтверждён').isVisible());
    assert(
      await page
        .getByRole('button', { name: 'Сохранить черновик' })
        .isDisabled(),
    );
    await page.getByRole('button', { name: 'Проверить состояние' }).click();
    await idle();
    await page
      .getByRole('button', { name: 'Открыть актуальную редакцию' })
      .click();
    assert.equal(
      await page.locator('#field-title').inputValue(),
      'Локальные правки',
    );
    ok(
      width + ' conflict and lost response preserve input; no automatic retry',
    );
    await tab('Публикация');
    await page.getByLabel('Основание одобрения владельцем').fill('SYN_OWNER');
    await page
      .getByLabel('Факты и права подтверждены для этой редакции')
      .check();
    await page.getByRole('button', { name: /Опубликовать редакцию/ }).click();
    await page
      .getByRole('button', { name: 'Отмена', exact: true })
      .and(page.locator(':focus'))
      .waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Опубликовать редакцию/ }).click();
    await page
      .getByRole('button', { name: 'Подтвердить', exact: true })
      .click();
    await idle();
    assert.equal(
      fx.state.pages[0].publishedRevision.payload.title,
      'Локальные правки',
    );
    assert.equal(fx.state.pages[0].currentDraftRevisionId, null);
    await tab('Публикация');
    await page.getByLabel('Причина').selectOption('CONTENT_CORRECTION');
    await page
      .getByRole('button', { name: 'Снять с публикации', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Подтвердить', exact: true })
      .click();
    await idle();
    assert.equal(fx.state.pages[0].publishedRevisionId, null);
    await tab('Публикация');
    assert(
      await page
        .getByRole('button', { name: 'Опубликовать', exact: true })
        .isDisabled(),
    );
    ok(width + ' exact publish/withdraw, confirm keyboard focus');
    for (const name of ['Учебный щит', 'Учебная статья', 'Учебный кейс']) {
      await record(name);
      await overflow();
      await tab('Предпросмотр');
      assert(await page.getByRole('article').isVisible());
      await overflow();
      if (name === 'Учебный щит') {
        assert(await page.getByText('Ссылка на товар недоступна').isVisible());
        assert(
          !(await page
            .getByRole('article')
            .getByText('synthetic-product')
            .count()),
        );
        await tab('Публикация');
        assert(
          await page.getByText('Черновик не готов к публикации:').isVisible(),
        );
        assert(
          await page.getByRole('button', { name: /Опубликовать/ }).isDisabled(),
        );
      }
      if (out && name === 'Учебная статья')
        await page.screenshot({
          path: out + '/article-preview-' + width + '.png',
        });
    }
    ok(
      width +
        ' all template render paths; unavailable linked product and no horizontal overflow',
    );
    await page.getByRole('button', { name: 'Новая страница' }).click();
    await page
      .getByLabel('Шаблон новой страницы', { exact: true })
      .selectOption('ARTICLE');
    await page.getByLabel('Постоянный slug').fill('demo-new-article');
    await page.locator('#field-title').fill('Новая статья');
    await page.getByRole('button', { name: 'Создать черновик' }).click();
    await idle();
    assert.equal(fx.state.pages.at(-1).latestRevision.payload.kind, 'ARTICLE');
    ok(width + ' create fixed Article JSON');
    for (const mode of ['before', 'committed']) {
      await page.getByRole('button', { name: 'Новая страница' }).click();
      await page.getByLabel('Постоянный slug').fill('demo-unknown-' + mode);
      await page.locator('#field-title').fill('Unknown ' + mode);
      fx.state.createLose = mode;
      const n = fx.state.requests.length;
      await page.getByRole('button', { name: 'Создать черновик' }).click();
      await idle();
      assert(await page.getByText('Результат не подтверждён').isVisible());
      await page.getByRole('button', { name: 'Проверить состояние' }).click();
      await idle();
      assert.equal(fx.state.requests.length, n + 1);
      if (mode === 'before') {
        assert(
          await page
            .getByRole('button', {
              name: 'Повторить создание с тем же адресом',
            })
            .isVisible(),
        );
        assert(!(await page.getByLabel('Постоянный slug').isEditable()));
        page.once('dialog', (d) => d.accept());
        await page
          .getByRole('button', { name: 'Повторить создание с тем же адресом' })
          .click();
        await idle();
        assert.equal(
          fx.state.requests.at(-1).body.slug,
          'demo-unknown-' + mode,
        );
      } else {
        await page
          .getByRole('button', { name: 'Открыть актуальную редакцию' })
          .click();
        assert.equal(
          fx.state.pages.filter((x) => x.slug === 'demo-unknown-' + mode)
            .length,
          1,
        );
      }
    }
    ok(
      width +
        ' unknown create: bounded readback, same exact manual retry; committed result not duplicated',
    );

    assert.deepEqual(errors, []);
    await context.close();
  }
  for (const role of ['reader', 'writer', 'publisher', 'none']) {
    const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      }),
      fx = fixture(role);
    await ctx.route('**/fixture/v1/staff/**', fx.route);
    const p = await ctx.newPage();
    await p.goto(url + app);
    if (role === 'none') {
      await p.getByText('Нет доступа к контенту.').waitFor();
      assert(
        !(await p.getByRole('button', { name: /Учебная услуга/ }).count()),
      );
      await ctx.close();
      ok('no read means no content');
      continue;
    }
    await p.getByRole('button', { name: /Учебная услуга/ }).click();
    await p.locator('#field-title').waitFor();
    assert.equal(
      await p.locator('#field-title').isEditable(),
      role === 'writer',
    );
    await p.getByRole('button', { name: 'Публикация', exact: true }).click();
    if (role === 'publisher')
      await p.getByLabel('Основание одобрения владельцем').waitFor();
    else await p.getByText('Необходимо отдельное право публикации.').waitFor();
    assert.equal(
      await p.getByRole('button', { name: /Опубликовать редакцию/ }).count(),
      role === 'publisher' ? 1 : 0,
    );
    await ctx.close();
    ok(role + ' correct editor/publisher gates');
  }

  {
    const ctx = await browser.newContext(),
      fx = fixture('writer');
    await ctx.route('**/fixture/v1/staff/**', fx.route);
    const p = await ctx.newPage();
    await p.goto(url + app);
    await p.getByRole('button', { name: /Учебная услуга/ }).click();
    await p.locator('#field-title').waitFor();
    await p.locator('#field-title').fill('Локальный непубличный ввод');
    const before = fx.state.requests.length;
    fx.state.permissions = ['read'];
    await p.getByRole('button', { name: 'Сохранить черновик' }).click();
    await p.getByText('Разрешение отозвано. Операция не отправлена.').waitFor();
    assert.equal(fx.state.requests.length, before);
    assert.equal(
      await p.locator('#field-title').inputValue(),
      'Локальный непубличный ввод',
    );
    fx.state.permissions = ['read', 'write'];
    fx.state.login = false;
    await p.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange')),
    );
    await p.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
    assert.equal(await p.locator('#field-title').count(), 0);
    fx.state.login = true;
    await p.getByRole('button', { name: 'Проверить сессию' }).click();
    await p.getByRole('button', { name: 'Восстановить мой ввод' }).click();
    await p.locator('#field-title').waitFor();
    assert.equal(
      await p.locator('#field-title').inputValue(),
      'Локальный непубличный ввод',
    );
    await p
      .getByRole('button', { name: 'Перенести мои правки в новый ввод' })
      .click();
    fx.state.userId = uid(901);
    await p.getByRole('button', { name: 'Обновить список' }).click();
    await p.getByRole('heading', { name: 'Вход сотрудника' }).waitFor();
    assert.equal(await p.locator('#field-title').count(), 0);
    await p.getByRole('button', { name: 'Проверить сессию' }).click();
    await p.getByRole('button', { name: /Учебная услуга/ }).waitFor();
    assert(
      !(await p.getByRole('button', { name: 'Восстановить мой ввод' }).count()),
    );
    assert(!(await p.getByText('Локальный непубличный ввод').count()));
    await ctx.close();
    ok(
      'fresh write permission, visibility session loss & same-actor recovery, changed actor sees no previous form',
    );
  }
  {
    const ctx = await browser.newContext(),
      fx = fixture('publisher');
    await ctx.route('**/fixture/v1/staff/**', fx.route);
    const p = await ctx.newPage();
    await p.goto(url + app);
    await p.getByRole('button', { name: /Учебная услуга/ }).click();
    await p.locator('#field-title').waitFor();
    await p.getByRole('button', { name: 'Публикация', exact: true }).click();
    await p.getByLabel('Основание одобрения владельцем').fill('SYN_OWNER');
    await p.getByLabel('Факты и права подтверждены для этой редакции').check();
    await p.getByRole('button', { name: /Опубликовать редакцию/ }).click();
    fx.state.permissions = ['read'];
    await p.getByRole('button', { name: 'Подтвердить', exact: true }).click();
    await p.getByText('Разрешение отозвано. Операция не отправлена.').waitFor();
    assert.equal(fx.state.requests.length, 0);
    assert(!(await p.locator('dialog').evaluate((el) => el.open)));
    await ctx.close();
    ok('publish permission revalidated after confirmation; modal closes');
  }
  console.log(
    'PASS ' +
      checks.length +
      ' synthetic browser scenarios (not backend integration).',
  );
} finally {
  await browser?.close();
  next.kill('SIGTERM');
  await Promise.race([
    once(next, 'exit'),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
}
