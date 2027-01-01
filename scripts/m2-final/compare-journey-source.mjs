import assert from 'node:assert/strict';

export const readComparisonSelection = (page) =>
  page.evaluate(() =>
    (sessionStorage.getItem('stdu.catalog.comparison.v1') ?? '')
      .split(',')
      .filter(Boolean),
  );

// The native back link loads a fresh document. Its SSR comparison selection
// is empty until hydration reads the actual tab's sessionStorage. Establish
// the real source state before installing a destination-only asset fault.
export async function awaitCompareSource(page, source, destination, items) {
  await page.waitForURL((u) => u.href === source.href, { waitUntil: 'commit' });
  const summary = page.getByRole('complementary', {
    name: 'Выбранное оборудование',
  });
  await summary.getByText('Выбрано 2 из 4', { exact: true }).waitFor();
  const link = summary.getByRole('link', { name: 'Открыть сравнение' });
  await link.waitFor();
  const href = await link.getAttribute('href');
  assert.ok(href, 'Expected a real source comparison anchor');
  assert.equal(new URL(href, source).href, destination.href);
  assert.deepEqual(await readComparisonSelection(page), items);
  return link;
}

// Count/intercept only real script requests initiated by the exact main-frame
// comparison document. A late source catalog chunk (or prefetch/subframe) is
// neither a destination fault nor evidence that its React was disabled.
export function isCompareDocumentScript(
  { url, referer, resourceType, mainFrame },
  destination,
) {
  if (!destination || resourceType !== 'script' || !mainFrame || !referer)
    return false;
  try {
    const requestUrl = new URL(url);
    const referrer = new URL(referer);
    return (
      requestUrl.origin === destination.origin &&
      /^\/_next\/static\/[^?#]+\.js$/.test(requestUrl.pathname) &&
      referrer.pathname === '/catalog/compare' &&
      referrer.href === destination.href
    );
  } catch {
    return false;
  }
}

// A failed-transport witness follows an acknowledged abort, not merely an
// attempted one that might be canceled while the document is changing. A
// delayed-transport witness is made when the actual request enters the hold.
export async function faultCompareScript(route, mode, held, witness) {
  assert.ok(['failed', 'delayed'].includes(mode));
  if (mode === 'failed') {
    await route.abort('failed');
    witness();
  } else {
    witness();
    await held;
    await route.continue();
  }
}
