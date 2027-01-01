import assert from 'node:assert/strict';
import { request as httpsRequest, createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { createServer as netServer, connect } from 'node:net';
import selfsigned from 'selfsigned';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { withProcesses } from './process-lifecycle.mjs';
import { root } from './lib.mjs';

export async function reviewUiAcceptance({
  api,
  cookies,
  runId: fixtureRunId,
  rowId: fixtureRowId,
  offerId,
  brandId,
  clear,
  identity,
  identityJourney,
  sourceJourney,
}) {
  const origin = process.env.R1_009A_WEB_ORIGIN;
  assert.match(origin ?? '', /^https:\/\/127\.0\.0\.1:\d+$/);
  const screenshots = resolve(
    root,
    brandId
      ? '.local/r1-009b-create/screenshots'
      : identityJourney?.operation === 'CREATE'
        ? '.local/r1-009b-reconcile-create/screenshots'
        : identity || identityJourney
          ? '.local/r1-009b-reconcile-update/screenshots'
          : clear
            ? '.local/r1-009b-clear/screenshots'
            : '.local/r1-009a/screenshots',
  );
  await mkdir(screenshots, { recursive: true });
  const reservation = netServer();
  await new Promise((ok, fail) => {
    reservation.once('error', fail);
    reservation.listen(0, '127.0.0.1', ok);
  });
  const nextPort = reservation.address().port;
  await new Promise((ok) => reservation.close(ok));
  const certificate = await selfsigned.generate(
    [{ name: 'commonName', value: 'localhost' }],
    { days: 1, keySize: 2048 },
  );
  const proxy = createServer(
    { key: certificate.private, cert: certificate.cert },
    (req, res) => {
      const upstream = new URL(
        req.url,
        req.url.startsWith('/v1/') ? api : 'http://127.0.0.1:' + nextPort,
      );
      const forwarded = httpRequest(
        upstream,
        {
          method: req.method,
          headers: { ...req.headers, 'x-forwarded-proto': 'https' },
        },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      forwarded.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(forwarded);
    },
  );
  const upgrades = new Set();
  proxy.on('upgrade', (req, socket, head) => {
    const upstream = connect(nextPort, '127.0.0.1');
    upgrades.add(socket);
    upgrades.add(upstream);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => {
      upgrades.delete(socket);
      upstream.destroy();
    });
    upstream.on('close', () => {
      upgrades.delete(upstream);
      socket.destroy();
    });
    upstream.on('connect', () => {
      upstream.write(
        req.method +
          ' ' +
          req.url +
          ' HTTP/' +
          req.httpVersion +
          '\r\n' +
          req.rawHeaders.reduce(
            (lines, value, index) =>
              index % 2 === 0 ? lines + value + ': ' : lines + value + '\r\n',
            '',
          ) +
          '\r\n',
      );
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  });
  await new Promise((ok, fail) => {
    proxy.once('error', fail);
    proxy.listen(Number(new URL(origin).port), '127.0.0.1', ok);
  });
  try {
    await withProcesses(
      [
        {
          name: 'r1-009a-web',
          command: process.execPath,
          args: [
            resolve(root, 'apps/web/node_modules/next/dist/bin/next'),
            'dev',
            '--hostname',
            '127.0.0.1',
            '--port',
            String(nextPort),
          ],
          cwd: resolve(root, 'apps/web'),
          capture: true,
          env: { NEXT_PUBLIC_API_BASE_URL: '/', NEXT_TELEMETRY_DISABLED: '1' },
        },
      ],
      async () => {
        let ready = false;
        for (let attempt = 0; attempt < 90; attempt++) {
          try {
            ready = await new Promise((resolveReady) => {
              const req = httpsRequest(
                origin + '/staff/suppliers/ingestion',
                { rejectUnauthorized: false, timeout: 2000 },
                (response) => {
                  response.resume();
                  resolveReady(response.statusCode === 200);
                },
              );
              req.on('error', () => resolveReady(false));
              req.on('timeout', () => {
                req.destroy();
                resolveReady(false);
              });
              req.end();
            });
          } catch {
            /* owned server starting */
          }
          if (ready) break;
          await delay(500);
        }
        assert(ready, 'Owned Next server did not become ready');
        const browser = await chromium.launch({ headless: true });
        try {
          const context = await browser.newContext({
            viewport: { width: 1440, height: 1000 },
            ignoreHTTPSErrors: true,
          });
          await context.addCookies(
            cookies.map(([name, value]) => ({
              name,
              value,
              url: origin,
              httpOnly: true,
              sameSite: 'Lax',
              secure: true,
            })),
          );
          // Fresh source runs and pre-staged fixture runs are mutually exclusive.
          const sourceRows = sourceJourney
            ? await sourceUiFlow({
                context,
                origin,
                sourceJourney,
                screenshots,
              })
            : null;
          const runId = sourceRows?.runId ?? fixtureRunId;
          const rowId = sourceRows?.rowId ?? fixtureRowId;
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', (error) => errors.push(error.message));
          const requests = [];
          page.on('request', (req) => requests.push('REQ ' + req.url()));
          page.on('response', (res) =>
            requests.push('RES ' + res.status() + ' ' + res.url()),
          );
          page.on('requestfailed', (req) => {
            const failure = req.failure()?.errorText;
            // React Strict Mode aborts the initial effect probes. These GETs
            // are independently required to render the workspace/history below.
            const url = new URL(req.url());
            if (
              failure === 'net::ERR_ABORTED' &&
              req.method() === 'GET' &&
              url.origin === origin &&
              (url.pathname === '/v1/staff/auth/me/permissions' ||
                url.pathname ===
                  '/v1/staff/ingestion/rows/' + rowId + '/edit-history')
            )
              return;
            errors.push(req.url() + ' ' + failure);
          });
          page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
          });
          await page.goto(origin + '/staff/suppliers/ingestion');
          try {
            const target = page.getByTestId('run-' + runId);
            const runs = page.locator('[data-testid^="run-"]');
            await runs.first().waitFor();
            for (
              let index = 0;
              index < 4 && !(await target.isVisible());
              index++
            ) {
              const next = page.getByRole('button', {
                name: 'Следующие запуски',
              });
              if (!(await next.isEnabled())) break;
              const previous = await runs.first().getAttribute('data-testid');
              await next.click();
              if (previous)
                await page.getByTestId(previous).waitFor({ state: 'detached' });
              await runs.first().waitFor();
            }
            await target.click();
          } catch (error) {
            await page.screenshot({
              path: resolve(screenshots, 'failure.png'),
              fullPage: true,
            });
            await writeFile(
              resolve(screenshots, 'failure.txt'),
              (await page.locator('body').innerText()) +
                '\n' +
                errors.concat(requests).join('\n'),
            );
            throw error;
          }
          if (brandId) {
            await createUiFlow({ page, rowId, brandId, screenshots });
            assert.deepEqual(errors, []);
            await context.close();
            return;
          }
          await page.getByTestId('row-' + rowId).click();
          if (identityJourney) {
            try {
              await reconcileUpdateUiFlow({
                page,
                context,
                origin,
                runId,
                rowId,
                offerId,
                journey: identityJourney,
                screenshots,
              });
            } catch (error) {
              // Preserve statuses of the selected synthetic row only. Never
              // include response bodies, session tokens or commercial facts.
              console.error(
                'R1-009B identity journey request statuses: ' +
                  JSON.stringify(
                    requests.filter(
                      (entry) =>
                        entry.startsWith('RES ') &&
                        entry.includes(
                          '/v1/staff/ingestion/rows/' + rowId + '/',
                        ),
                    ),
                  ),
              );
              throw error;
            }
            assert.deepEqual(errors, []);
            await context.close();
            return;
          }
          if (identity) {
            const panel = page
              .locator('details')
              .filter({ hasText: 'Ручная сверка идентичности · UPDATE' });
            await panel.locator('summary').click();
            await panel
              .getByText('Квитанция · ' + identity, { exact: true })
              .waitFor();
            for (const width of [1440, 375]) {
              await page.setViewportSize({ width, height: 1000 });
              assert(
                await page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth,
                ),
                'Identity page overflow',
              );
              await panel.screenshot({
                path: resolve(
                  screenshots,
                  'reconciled-update-' + width + '.png',
                ),
              });
            }
            assert.deepEqual(errors, []);
            await context.close();
            return;
          }
          await page.getByLabel('ID существующего предложения').fill(offerId);
          await page
            .getByRole('button', {
              name: 'Сравнить с предложением',
              exact: true,
            })
            .click();
          await page
            .getByRole('region', { name: 'Сравнение редакций' })
            .locator('table')
            .waitFor();
          if (clear) {
            await clearUiFlow({ page, offerId, screenshots });
            assert.deepEqual(errors, []);
            await context.close();
            return;
          }
          for (const width of [1440, 375]) {
            await page.setViewportSize({ width, height: 1000 });
            assert(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
              'Page overflow',
            );
            await page.screenshot({
              path: resolve(screenshots, 'review-' + width + '.png'),
              fullPage: true,
            });
          }
          await page
            .getByLabel('Причина решения')
            .fill('TEST individual review through real browser');
          await page
            .getByRole('button', {
              name: 'Одобрить строку (ACCEPT)',
              exact: true,
            })
            .click();
          if (sourceJourney) {
            await page
              .getByText(
                'Строка одобрена. Применение выполняется отдельным действием.',
                { exact: true },
              )
              .waitFor();
            await sourceJourney.accepted(rowId);
          }
          await page
            .getByRole('button', {
              name: 'Сравнить с предложением',
              exact: true,
            })
            .click();
          await page
            .getByRole('button', {
              name: 'Применить одобренную строку',
              exact: true,
            })
            .click();
          await page
            .getByRole('button', { name: 'Подтвердить APPLY', exact: true })
            .click();
          await page
            .getByText(
              'Изменения применены. Создана новая редакция предложения.',
              { exact: true },
            )
            .waitFor();
          if (sourceRows) {
            // Observe the sibling still pending BEFORE giving its own decision.
            await sourceJourney.applied(rowId, sourceRows.siblingId);
            await page.getByTestId('row-' + sourceRows.siblingId).click();
            const sibling = page.getByRole('region', {
              name: 'Проверка строки 2',
              exact: true,
            });
            await sibling
              .getByLabel('Причина решения')
              .fill('TEST individual rejection of the second supplier row');
            await sibling
              .getByRole('button', {
                name: 'Отклонить строку (REJECT)',
                exact: true,
              })
              .click();
            await page
              .getByText('Строка отклонена.', { exact: true })
              .waitFor();
          }
          assert.deepEqual(errors, []);
          await context.close();
        } finally {
          await browser.close();
        }
      },
    );
  } finally {
    for (const socket of upgrades) socket.destroy();
    proxy.closeAllConnections();
    await new Promise((ok) => proxy.close(ok));
  }
}

// Use the existing signed-in TEST employee and real HTTPS proxy. No HTTP mocks.
async function sourceUiFlow({ context, origin, sourceJourney, screenshots }) {
  const page = await context.newPage();
  const base = '/v1/staff/ingestion';
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const receipt = async (method, path, status, action) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url() === origin + path && res.request().method() === method,
      ),
      action.click(),
    ]);
    assert.equal(response.status(), status);
    const body = await response.json();
    assert.equal(typeof body.data?.id, 'string');
    return body.data;
  };
  const savedNotice = () =>
    page.getByText('Настройки источника сохранены. Обработка не запускалась.', {
      exact: true,
    });
  try {
    await page.goto(origin + '/staff/suppliers/ingestion');
    await button('Создать TEST-источник').click();
    await page
      .getByLabel('Активный поставщик')
      .selectOption(sourceJourney.supplierId);
    await page.getByLabel('Набор данных').selectOption('offers-v1');
    const created = await receipt(
      'POST',
      base + '/sources',
      201,
      button('Сохранить новый источник'),
    );
    await page
      .getByText('TEST-источник создан. Обработка не запускалась.', {
        exact: true,
      })
      .waitFor();
    const sourceId = created.id;
    await sourceJourney.saved(sourceId, 1, 'ENABLED', 50);

    await button('Настроить выбранный источник').click();
    await page.getByLabel('Максимум строк').fill('42');
    const edited = await receipt(
      'PATCH',
      base + '/sources/' + sourceId,
      200,
      button('Сохранить лимиты'),
    );
    assert.equal(edited.id, sourceId);
    await savedNotice().waitFor();
    await sourceJourney.saved(sourceId, 2, 'ENABLED', 42);

    const disabled = await receipt(
      'PATCH',
      base + '/sources/' + sourceId,
      200,
      button('Отключить выбранный источник'),
    );
    assert.equal(disabled.id, sourceId);
    await savedNotice().waitFor();
    await sourceJourney.saved(sourceId, 3, 'DISABLED', 42);

    const enabled = await receipt(
      'PATCH',
      base + '/sources/' + sourceId,
      200,
      button('Включить выбранный источник'),
    );
    assert.equal(enabled.id, sourceId);
    await savedNotice().waitFor();
    await sourceJourney.saved(sourceId, 4, 'ENABLED', 42);

    const run = await receipt(
      'POST',
      base + '/runs',
      201,
      button('Запустить выбранный источник'),
    );
    await page
      .getByText(
        'Запуск поставлен в очередь. Обновите данные после обработки.',
        {
          exact: true,
        },
      )
      .waitFor();
    const rowIds = await sourceJourney.finish(sourceId, run.id);
    assert.equal(rowIds.length, 2);

    // Refresh through the ordinary workspace and find the exact saved run.
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).origin === origin &&
          new URL(response.url()).pathname === base + '/runs',
      ),
      button('Обновить данные').click(),
    ]);
    const target = page.getByTestId('run-' + run.id);
    const runs = page.locator('[data-testid^="run-"]');
    const loading = page.getByText('Загрузка запусков…', { exact: true });
    await loading.waitFor({ state: 'hidden' });
    await runs.first().waitFor();
    for (let index = 0; index < 8 && !(await target.isVisible()); index++) {
      const next = button('Следующие запуски');
      if (!(await next.isEnabled())) break;
      const previous = await runs.first().getAttribute('data-testid');
      await next.click();
      if (previous)
        await page.getByTestId(previous).waitFor({ state: 'detached' });
      await loading.waitFor({ state: 'hidden' });
      await runs.first().waitFor();
    }
    await target.getByText('Завершён', { exact: true }).waitFor();
    await target
      .getByText('Кандидатов 2 · ошибок 0', { exact: true })
      .waitFor();
    await target.click();
    for (const id of rowIds) await page.getByTestId('row-' + id).waitFor();
    assert.deepEqual(errors, []);
    await page.screenshot({
      path: resolve(screenshots, 'source-complete-1440.png'),
      fullPage: true,
    });
    console.log(
      'PASS M3-UI-SOURCE-01 real HTTPS browser → Nest → worker → PG: create/edit/disable/enable/manual run, COMPLETE with two staged candidates',
    );
    return { runId: run.id, rowId: rowIds[0], siblingId: rowIds[1] };
  } finally {
    await page.close();
  }
}

async function createUiFlow({ page, rowId, brandId, screenshots }) {
  let createRequests = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().endsWith('/rows/' + rowId + '/create')
    )
      createRequests++;
  });
  await page.getByTestId('row-' + rowId).click();
  const inspect = page.getByRole('button', {
    name: 'Проверить исходные данные для создания',
  });
  await inspect.click();
  await page
    .getByRole('heading', { name: 'Исходные данные', exact: true })
    .waitFor();
  await page
    .getByLabel('Причина решения')
    .fill('TEST confirmed original supplier identity');
  await page
    .getByRole('button', { name: 'Одобрить строку (ACCEPT)', exact: true })
    .click();
  await page
    .getByText('Строка одобрена. Применение выполняется отдельным действием.', {
      exact: true,
    })
    .waitFor();
  assert.equal(createRequests, 0);
  await inspect.click();
  await page.getByLabel('Подтверждённый бренд').selectOption(brandId);
  await page
    .getByRole('button', { name: 'Предпросмотр создания', exact: true })
    .click();
  const proceed = page.getByRole('button', {
    name: 'Подтвердить точную идентичность и перейти к созданию',
  });
  await proceed.waitFor();
  const acknowledgement = page.getByRole('checkbox', {
    name: 'Архивные совпадения проверены',
  });
  await acknowledgement.waitFor();
  assert.equal(await proceed.isEnabled(), false);
  await acknowledgement.check();

  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      'CREATE page overflow',
    );
    await page
      .getByRole('region', { name: 'Новое предложение поставщика' })
      .screenshot({
        path: resolve(screenshots, 'create-preview-' + width + '.png'),
      });
  }
  await proceed.click();
  const confirmation = page.getByRole('group', {
    name: 'Подтверждение создания',
  });
  await confirmation.waitFor();
  assert.equal(createRequests, 0);
  await confirmation.screenshot({
    path: resolve(screenshots, 'create-confirm-375.png'),
  });
  await confirmation
    .getByRole('button', { name: 'Подтвердить CREATE', exact: true })
    .click();
  await page
    .getByText('Предложение создано. Сохранена первая редакция.', {
      exact: true,
    })
    .waitFor();
  await page.getByText('Создано из staging', { exact: true }).waitFor();
  assert.equal(createRequests, 1);
  await page
    .getByRole('region', { name: 'Проверка строки 1' })
    .screenshot({ path: resolve(screenshots, 'create-result-375.png') });
}

async function clearUiFlow({ page, offerId, screenshots }) {
  await page
    .getByLabel('Причина решения')
    .fill('TEST source withdrew its quotation');
  await page
    .getByRole('button', { name: 'Одобрить строку (ACCEPT)', exact: true })
    .click();
  await page
    .getByText('Строка одобрена. Применение выполняется отдельным действием.', {
      exact: true,
    })
    .waitFor();
  await page.getByLabel('ID существующего предложения').fill(offerId);
  await page
    .getByRole('button', { name: 'Сравнить с предложением', exact: true })
    .click();
  await page.getByText('Явные правки предложения', { exact: true }).click();
  await page
    .getByLabel('Закупочная цена', { exact: true })
    .selectOption('CLEAR');
  await page
    .getByLabel('Причина · Закупочная цена', { exact: true })
    .fill('TEST withdrawal');
  await page.getByLabel('Валюта', { exact: true }).selectOption('CLEAR');
  await page
    .getByLabel('Причина · Валюта', { exact: true })
    .fill('TEST withdrawn quote currency');
  const preview = page.getByRole('button', {
    name: 'Проверить явные правки',
    exact: true,
  });
  await preview.click();
  await page
    .getByRole('button', { name: 'Подтвердить основание из снимка источника' })
    .click();
  await preview.click();
  const confirmation = page.getByRole('checkbox', {
    name: 'Подтверждаю показанные изменения и очистку перечисленных полей',
  });
  await confirmation.waitFor();
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      'CLEAR page overflow',
    );
    await confirmation.locator('xpath=ancestor::details').screenshot({
      path: resolve(screenshots, 'clear-preview-' + width + '.png'),
    });
  }
  await confirmation.check();
  await page
    .getByRole('button', { name: 'Применить явные правки', exact: true })
    .click();
  await page
    .getByText('Явные правки применены. Создана новая редакция.', {
      exact: true,
    })
    .waitFor();
  await page.getByText('История явных правок', { exact: true }).click();
  await page.getByText('Причина · TEST withdrawal', { exact: true }).waitFor();
}

async function reconcileUpdateUiFlow({
  page,
  context,
  origin,
  runId,
  rowId,
  offerId,
  journey,
  screenshots,
}) {
  const kind = journey.operation ?? 'UPDATE';
  const creating = kind === 'CREATE';
  const openPanel = async () => {
    const panel = page
      .locator('details')
      .filter({ hasText: 'Ручная сверка идентичности · ' + kind });
    await panel.waitFor();
    assert.equal(await panel.count(), 1, 'Expected exactly one identity panel');
    if ((await panel.getAttribute('open')) === null)
      await panel.locator('summary').click();
    await panel.and(page.locator('details[open]')).waitFor();
    return panel;
  };
  async function switchEmployee(cookies) {
    await context.clearCookies();
    await context.addCookies(
      cookies.map(([name, value]) => ({
        name,
        value,
        url: origin,
        httpOnly: true,
        sameSite: 'Lax',
        secure: true,
      })),
    );
    await page.reload();
    const target = page.getByTestId('run-' + runId);
    const runs = page.locator('[data-testid^="run-"]');
    await runs.first().waitFor();
    for (let index = 0; index < 4 && !(await target.isVisible()); index++) {
      const next = page.getByRole('button', { name: 'Следующие запуски' });
      if (!(await next.isEnabled())) break;
      const previous = await runs.first().getAttribute('data-testid');
      await next.click();
      if (previous)
        await page.getByTestId(previous).waitFor({ state: 'detached' });
      await runs.first().waitFor();
    }
    await target.click();
    await page.getByTestId('row-' + rowId).click();
    return openPanel();
  }

  await page
    .getByRole('button', { name: 'Проверить исходную идентичность для сверки' })
    .click();
  await page
    .getByLabel('Причина решения')
    .fill('TEST browser confirms the source row');
  await page
    .getByRole('button', { name: 'Одобрить строку (ACCEPT)', exact: true })
    .click();
  await page
    .getByText('Строка одобрена. Применение выполняется отдельным действием.', {
      exact: true,
    })
    .waitFor();
  if (!creating) {
    await page.getByLabel('ID существующего предложения').fill(offerId);
    const compare = page.getByRole('button', {
      name: 'Сравнить с предложением',
      exact: true,
    });
    await compare.and(page.locator(':enabled')).waitFor();
    const rowRead = (operation) =>
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' &&
          url.origin === origin &&
          url.pathname ===
            '/v1/staff/ingestion/rows/' + rowId + '/' + operation &&
          (operation !== 'preview' ||
            url.searchParams.get('offerId') === offerId)
        );
      });
    const [previewResponse, historyResponse, applicationsResponse] =
      await Promise.all([
        rowRead('preview'),
        rowRead('decisions'),
        rowRead('applications'),
        compare.click(),
      ]);
    async function readResult(response, operation) {
      const result = await response.json().catch(() => null);
      assert.equal(
        response.status(),
        200,
        JSON.stringify({
          operation,
          status: response.status(),
          code: result?.code ?? null,
          requestId:
            result?.requestId ?? response.headers()['x-request-id'] ?? null,
        }),
      );
      return result?.data;
    }
    const preview = await readResult(previewResponse, 'reconciliation preview');
    assert.equal(preview?.row?.id, rowId);
    assert.equal(preview?.row?.reviewState, 'ACCEPTED');
    assert.equal(preview?.offer?.id, offerId);
    assert.equal(typeof preview?.offer?.currentRevision?.id, 'string');
    const history = await readResult(
      historyResponse,
      'reconciliation decisions',
    );
    assert(
      Array.isArray(history) &&
        history.some((item) => item.decision === 'ACCEPT'),
    );
    const applications = await readResult(
      applicationsResponse,
      'reconciliation applications',
    );
    assert(Array.isArray(applications) && applications.length === 0);
    await page
      .getByRole('region', { name: 'Сравнение редакций' })
      .locator('table')
      .waitFor();
    // The preview and its accepted decision/application history must finish
    // before opening a native details panel whose form depends on both.
    await compare.and(page.locator(':enabled')).waitFor();
  }

  const requester = await openPanel();
  await requester
    .getByLabel('Идентификатор проверенного доказательства')
    .fill(journey.evidenceId);
  await requester
    .getByLabel('Основание сверки')
    .fill('TEST browser verified document');
  await requester
    .getByRole('button', { name: 'Передать на независимое подтверждение' })
    .click();
  await requester
    .getByRole('heading', { name: kind + ' · Ожидает подтверждения' })
    .waitFor();
  assert.equal(
    await requester
      .getByRole('button', { name: 'Подтвердить сверку', exact: true })
      .count(),
    0,
  );

  const approver = await switchEmployee(journey.approverCookies);
  const ack = approver.getByRole('checkbox', {
    name: 'Архивные совпадения проверены',
  });
  if (await ack.isVisible()) await ack.check();
  await approver
    .getByLabel('Подтверждение доказательства')
    .fill('TEST independent browser reviewer confirms');
  await approver
    .getByRole('button', { name: 'Подтвердить сверку', exact: true })
    .click();
  await approver
    .getByRole('heading', { name: kind + ' · Подтверждено' })
    .waitFor();
  assert.equal(
    await approver
      .getByRole('button', {
        name: creating
          ? 'Создать предложение'
          : 'Применить подтверждённую сверку',
      })
      .count(),
    0,
  );

  const executor = await switchEmployee(journey.executorCookies);
  const executorAck = executor.getByRole('checkbox', {
    name: 'Архивные совпадения проверены',
  });
  if (await executorAck.isVisible()) await executorAck.check();
  await executor
    .getByRole('checkbox', {
      name: creating
        ? 'Подтверждаю создание по показанной идентичности'
        : 'Подтверждаю применение к показанной редакции',
    })
    .check();
  await executor
    .getByRole('button', {
      name: creating
        ? 'Создать предложение'
        : 'Применить подтверждённую сверку',
    })
    .click();
  await executor.getByText(/^Квитанция · /).waitFor();
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      'Identity page overflow',
    );
    await executor.screenshot({
      path: resolve(
        screenshots,
        'reconciled-' + kind.toLowerCase() + '-' + width + '.png',
      ),
    });
  }
}
