import assert from 'node:assert/strict';

// Only repeated product links in catalog views opt out of speculative detail
// reads; navigation to the product on an explicit click must still succeed.
export async function assertListingProductNavigation(browser, baseUrl) {
  for (const view of ['grid', 'list', 'table']) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      reducedMotion: 'reduce',
    });
    try {
      const page = await context.newPage();
      const speculative = [];
      const record = (request) => {
        if (new URL(request.url()).pathname.startsWith('/catalog/product/'))
          speculative.push(request.url());
      };
      page.on('request', record);
      await page.goto(
        new URL('/catalog?pageSize=3&view=' + view, baseUrl).href,
        {
          waitUntil: 'networkidle',
        },
      );
      const links = page.locator('main a[href^="/catalog/product/"]');
      const count = await links.count();
      assert.ok(count >= 2, view + ': product links available');
      // Viewport and pointer intent are both speculative, not consent to open a
      // detail page. Exercise both title and action links without clicking.
      for (let index = 0; index < count; index += 1) {
        const link = links.nth(index);
        await link.scrollIntoViewIfNeeded();
        await link.hover();
      }
      await page.waitForTimeout(1000);
      assert.deepEqual(
        speculative,
        [],
        view + ': no speculative detail requests',
      );
      page.off('request', record);
      const name = (await links.first().innerText()).trim();
      await links.first().click();
      await page.waitForURL(/\/catalog\/product\//);
      await page
        .getByRole('heading', { level: 1, name, exact: true })
        .waitFor();
    } finally {
      await context.close();
    }
  }
}
