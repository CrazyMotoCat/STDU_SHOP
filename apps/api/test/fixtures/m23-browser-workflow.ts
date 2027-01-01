import type { Page } from 'playwright';
import { expect } from 'vitest';
import { obj, str } from './m23-catalog-source.js';

export async function visitGuestProduct(
  page: Page,
  ctx: {
    slug: string;
    sku: string;
    baseTitle: string;
    newTitle: string;
    checkSafe: (v: unknown) => void;
  },
  title: string,
) {
  const { slug, sku, baseTitle, newTitle, checkSafe } = ctx;
  const response = await page.goto('/catalog?q=' + encodeURIComponent(sku));
  expect(response?.status()).toBe(200);
  const link = page.getByRole('link', { name: title, exact: true }).first();
  await link.waitFor();
  expect(
    await page
      .getByText('Цена по запросу', { exact: true })
      .first()
      .isVisible(),
  ).toBe(true);
  const listText = await page.locator('main').innerText();
  const privateMoney =
    /(?:\b1[ \u00a0\u202f]?250(?:[,.]00)?|\b9[ \u00a0\u202f]?731[.,]49)\s*(?:RUB|₽|руб)/iu;
  expect(listText).not.toMatch(privateMoney);

  checkSafe(listText);
  await link.click();
  await page.waitForURL((u) => u.pathname === '/catalog/product/' + slug);
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  await page.getByText('Цена по запросу', { exact: true }).waitFor();
  expect(await page.locator('main').innerText()).not.toMatch(privateMoney);
  await page
    .getByText('Паспорт изделия пока не опубликован.', {
      exact: true,
    })
    .waitFor();
  const html = await page.content();
  checkSafe(html);
  if (title === baseTitle) {
    expect(html).not.toContain(newTitle);
    expect(listText).not.toContain(newTitle);
  }
  const href = await page
    .locator('a[href^="/request-quote?"]')
    .first()
    .getAttribute('href');
  const query = new URL(href!, 'http://127.0.0.1').searchParams;
  expect(query.get('kind')).toBe('equipment');
  expect(query.get('product')).toBe(`${sku} — ${title}`);
}

export async function openNamedReview(
  review: Page,
  runId: string,
  rowId: string,
) {
  const paths: string[] = [];
  review.on('response', (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/v1/') || r.status() >= 400)
      paths.push(`${r.status()} ${p}`);
  });
  review.on('pageerror', (err) => paths.push(err.name + ': ' + err.message));
  review.on('requestfailed', (r) =>
    paths.push(
      (r.failure()?.errorText ?? 'failed') + ' ' + new URL(r.url()).pathname,
    ),
  );
  const runPage = (cursor: string | null) =>
    review.waitForResponse(
      (r) => {
        const url = new URL(r.url());
        return (
          r.request().method() === 'GET' &&
          url.pathname === '/v1/staff/ingestion/runs' &&
          url.searchParams.get('limit') === '20' &&
          url.searchParams.get('cursor') === cursor &&
          r.status() === 200
        );
      },
      { timeout: 20_000 },
    );
  const readPage = async (response: Awaited<ReturnType<typeof runPage>>) => {
    const body = obj(await response.json());
    expect(Array.isArray(body.data)).toBe(true);
    const ids = (body.data as unknown[]).map((row) => str(obj(row).id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort());
    expect(ids.length).toBeLessThanOrEqual(20);
    const next = body.nextCursor === null ? null : str(body.nextCursor);
    if (next !== null) expect(next).toBe(ids.at(-1));
    // The real API response is not a substitute for rendering it in the UI.
    const rendered = review.getByTestId(/^run-[0-9a-f-]+$/);
    await expect
      .poll(() => rendered.count(), { timeout: 10_000 })
      .toBe(ids.length);
    for (const id of ids) await review.getByTestId('run-' + id).waitFor();
    return { ids, next };
  };
  const runSection = review.locator('section').filter({
    has: review.getByRole('heading', { name: 'Запуски', exact: true }),
  });
  const pageCounts: number[] = [];
  try {
    const [initial] = await Promise.all([
      runPage(null),
      review.goto('/staff/suppliers/ingestion'),
    ]);
    const first = await readPage(initial);
    pageCounts.push(first.ids.length);
    let current = first;
    const visited = new Set<string>();
    const nextPage = async () => {
      const cursor = current.next;
      if (cursor === null || visited.has(cursor) || visited.size >= 19)
        throw new Error('Named run absent from bounded non-repeating pages');
      visited.add(cursor);
      const [response] = await Promise.all([
        runPage(cursor),
        runSection
          .getByRole('button', { name: 'Следующие запуски', exact: true })
          .click(),
      ]);
      const page = await readPage(response);
      expect(page.ids.every((id) => id > cursor)).toBe(true);
      pageCounts.push(page.ids.length);
      return page;
    };
    if (first.ids.includes(runId) && first.next !== null) {
      // The preceding stock runtime suite leaves multiple pages of real runs.
      // Even if a random UUID lands on page one, prove the available forward
      // and back pagination path rather than making its exercise random.
      await nextPage();
      const [response] = await Promise.all([
        runPage(null),
        runSection
          .getByRole('button', { name: 'Первая страница', exact: true })
          .click(),
      ]);
      current = await readPage(response);
      expect(current).toEqual(first);
    } else {
      while (!current.ids.includes(runId)) current = await nextPage();
    }
    expect(current.ids).toContain(runId);
    console.log(
      `M23_REVIEW_RUN_PAGES ${JSON.stringify({ pages: pageCounts, namedRunId: runId, namedRunInFirstPage: first.ids.includes(runId), distinctCursors: visited.size })}`,
    );
    await review.getByTestId('run-' + runId).click({ timeout: 15_000 });
  } catch (error) {
    throw new Error(
      'Named manual source run not visible in authenticated browser: ' +
        JSON.stringify({
          pageCounts,
          headings: await review.getByRole('heading').allTextContents(),
          alerts: await review.getByRole('alert').allTextContents(),
          paths: paths.slice(-30),
        }),
      { cause: error },
    );
  }
  await review.getByTestId('row-' + rowId).click();
  await review.getByLabel('ID существующего предложения').waitFor();
  const post = async (path: string, click: () => Promise<void>) => {
    const answer = review.waitForResponse(
      (r) =>
        r.request().method() === 'POST' && new URL(r.url()).pathname === path,
    );
    await click();
    const response = await answer;
    expect(response.status(), path).toBe(200);
    return obj((await response.json()).data);
  };

  return post;
}
