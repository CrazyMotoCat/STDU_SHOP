import { chromium } from 'playwright';
import { renderQuotePrintHtml } from './projection.js';
import type { PublicQuote } from './types.js';

const LAUNCH_MS = 15_000;
const RENDER_MS = 15_000;
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 12 * 1024 * 1024;

function rendererEnv() {
  const env: Record<string, string> = { TZ: 'UTC', LANG: 'C.UTF-8' };
  // In particular, do not hand STAFF bearer keys from the lab server to Chromium.
  for (const key of [
    'PATH',
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SYSTEMROOT',
    'WINDIR',
    'USERPROFILE',
    'LOCALAPPDATA',
    'XDG_RUNTIME_DIR',
    'XDG_CACHE_HOME',
    'LD_LIBRARY_PATH',
    'FONTCONFIG_PATH',
    'FONTCONFIG_FILE',
  ]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return env;
}

/** PDF is rendered from safe allowlisted text only; never navigate to the portal URL. */
export async function renderQuotePdf(quote: PublicQuote): Promise<Buffer> {
  const html = renderQuotePrintHtml(quote);
  if (Buffer.byteLength(html) > MAX_INPUT_BYTES)
    throw new Error('QUOTE_PDF_SIZE');
  const browser = await chromium.launch({
    headless: true,
    timeout: LAUNCH_MS,
    executablePath: process.env.QUOTE_LAB_CHROMIUM_PATH || undefined,
    env: rendererEnv(),
    args: [
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('QUOTE_PDF_TIMEOUT')),
        RENDER_MS,
      );
      timer.unref();
    });
    const render = async () => {
      const context = await browser.newContext({
        offline: true,
        javaScriptEnabled: false,
        serviceWorkers: 'block',
        acceptDownloads: false,
        locale: 'ru-RU',
        timezoneId: 'UTC',
      });
      context.setDefaultTimeout(RENDER_MS);
      let attemptedNetwork = false;
      await context.route('**/*', (route) => {
        attemptedNetwork = true;
        return route.abort();
      });
      const page = await context.newPage();
      await page.emulateMedia({ media: 'print' });
      await page.setContent(html, { waitUntil: 'load', timeout: RENDER_MS });
      const output = await page.pdf({
        format: 'A4',
        preferCSSPageSize: true,
        printBackground: true,
        displayHeaderFooter: false,
        tagged: true,
      });
      if (attemptedNetwork) throw new Error('QUOTE_PDF_RESOURCE');
      if (output.length > MAX_PDF_BYTES) throw new Error('QUOTE_PDF_SIZE');
      return output;
    };
    return await Promise.race([render(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    // Closing the browser also terminates an outstanding print job on deadline
    // and closes every context, route and page owned by this invocation.
    await browser.close();
  }
}
