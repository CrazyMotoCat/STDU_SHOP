import { readdir } from 'node:fs/promises';
import { m23CleanDirectEnv } from '../../scripts/m23-acceptance-stand.mjs';
import {
  startOwned,
  browserCloser,
} from '../../../../scripts/m2-final/owned-process.mjs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';

// The opt-in native proof uses only a disposable runtime's actual Nest API.
// This helper starts its own web process; Playwright never mocks API responses.
export async function withM2RelationsBrowser(
  apiUrl: string,
  webUrl: string,
  run: (
    open: (email: string, password: string, sku: string) => Promise<Page>,
  ) => Promise<void>,
) {
  const api = new URL(apiUrl);
  const web = new URL(webUrl);
  for (const url of [api, web]) {
    if (
      url.protocol !== 'http:' ||
      url.hostname !== '127.0.0.1' ||
      !url.port ||
      url.href !== url.origin + '/'
    )
      throw new Error(
        'Relations browser proof requires explicit disposable loopback origins.',
      );
  }
  if (api.origin === web.origin)
    throw new Error('Relations proof needs distinct local web/API listeners.');
  const probePort = async () => {
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(Number(web.port), '127.0.0.1', () =>
        probe.close((error) => (error ? reject(error) : resolve())),
      );
    });
  };
  await probePort();
  const webDir = fileURLToPath(
    new URL('../../../../apps/web/', import.meta.url),
  );
  if ((await readdir(webDir)).some((name) => name.startsWith('.env')))
    throw new Error(
      'Refusing local Next environment files in the disposable browser proof.',
    );
  const owned = startOwned(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          '../../../../apps/web/node_modules/next/dist/bin/next',
          import.meta.url,
        ),
      ),
      'dev',
      '--webpack',
      '--hostname',
      '127.0.0.1',
      '--port',
      web.port,
    ],
    {
      cwd: webDir,
      env: m23CleanDirectEnv({
        NEXT_PUBLIC_API_BASE_URL: api.origin,
        NEXT_TELEMETRY_DISABLED: '1',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const webProcess = owned.p;
  let output = '';
  webProcess.stdout?.on('data', (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-12000);
  });
  webProcess.stderr?.on('data', (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-12000);
  });
  let browser: Browser | undefined;
  const failures: string[] = [];
  try {
    let ready = false;
    for (let n = 0; n < 45; n++) {
      if (webProcess.exitCode !== null || webProcess.signalCode !== null)
        throw new Error('Owned relations web process exited. ' + output);
      if (!/Ready in/.test(output)) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
      try {
        const response = await fetch(web.origin + '/staff/catalog/products', {
          signal: AbortSignal.timeout(2000),
        });
        if (
          response.ok &&
          webProcess.exitCode === null &&
          webProcess.signalCode === null
        ) {
          ready = true;
          break;
        }
      } catch {
        /* waiting for actual local route */
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (!ready)
      throw new Error(
        'Owned relations web route did not become ready. ' + output,
      );
    browser = await chromium.launch({ env: m23CleanDirectEnv() });
    const open = async (email: string, password: string, sku: string) => {
      const page = await browser!.newPage({
        viewport: { width: 1440, height: 900 },
      });
      page.setDefaultTimeout(20000);
      page.on('pageerror', (error) => failures.push(error.message));
      await page.route('**/*', (route) => {
        const requestOrigin = new URL(route.request().url()).origin;
        return requestOrigin === api.origin ||
          (requestOrigin === web.origin &&
            ['GET', 'HEAD'].includes(route.request().method()))
          ? route.continue()
          : route.abort();
      });
      await page.goto(web.origin + '/staff/catalog/products');
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Пароль', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Войти', exact: true }).click();
      await page.getByRole('button', { name: new RegExp(sku) }).click();
      await page.getByRole('heading', { name: 'Карточка товара' }).waitFor();
      return page;
    };
    await run(open);
    if (failures.length)
      throw new Error('Relations browser page errors: ' + failures.join('; '));
  } finally {
    try {
      if (browser) await browserCloser(browser, () => undefined)();
    } finally {
      // The reviewed Linux subreaper waits for exact descendants, not only
      // the Next leader. The outer native lab separately owns Chromium/Nest
      // and the remaining synthetic services and verifies their teardown.
      await owned.stop();
      await probePort();
    }
  }
}
