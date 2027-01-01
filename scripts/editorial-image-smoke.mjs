import assert from 'node:assert/strict';

// Only bundled editorial imagery. Product/media proof assets must remain byte-identical.
const photos = {
  cinematic: { file: 'hero-control-cinematic.webp', width: 1280, height: 720 },
  dispatch: { file: 'cabinet-dispatch.webp', width: 1200, height: 1178 },
  industrial: { file: 'cabinet-industrial.webp', width: 720, height: 956 },
};
const heroCases = [
  ['/', /^Шкаф управления:/, photos.cinematic],
  ['/catalog', /^Пример промышленного шкафа/, photos.industrial],
  ['/panels', /^Открытый шкаф управления/, photos.industrial],
  ['/engineering', /^Открытый шкаф диспетчеризации/, photos.dispatch],
];

export async function assertPublicEditorialImages(browser, baseUrl) {
  // The phone crosses the old 384w -> 640w jump; the tablet crosses the 760px grid breakpoint.
  // A separate high-density phone guards against saving bytes by sending a blurry file.
  for (const [width, dpr] of [
    [320, 1],
    [390, 1],
    [768, 1],
    [375, 2],
  ]) {
    for (const [path, name, photo] of heroCases) {
      const context = await browser.newContext({
        viewport: { width, height: width < 600 ? 812 : 1000 },
        deviceScaleFactor: dpr,
        reducedMotion: 'reduce',
      });
      const label = `${path} at ${width}px / DPR ${dpr}`;
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      try {
        const page = await context.newPage();
        const source = '/images/engineering/' + photo.file;
        const isHeroRequest = (url) =>
          url.pathname === '/_next/image' &&
          url.searchParams.get('url') === source;
        await page.route(isHeroRequest, async (route) => {
          await gate;
          await route.continue();
        });
        const response = await page.goto(new URL(path, baseUrl).href, {
          waitUntil: 'domcontentloaded',
        });
        assert.equal(response?.status(), 200, label);
        const image = page.getByRole('img', { name });
        const reserved = await image.boundingBox();
        assert.ok(
          reserved?.width && reserved.height,
          label + ': space reserved before download',
        );
        release();
        const measured = await image.evaluate(async (img) => {
          await img.decode();
          const rect = img.getBoundingClientRect();
          const transfers = performance.getEntriesByName(
            img.currentSrc,
            'resource',
          );
          return {
            width: rect.width,
            height: rect.height,
            currentSrc: img.currentSrc,
            bytes: transfers.reduce(
              (sum, item) => sum + item.encodedBodySize,
              0,
            ),
            requests: transfers.length,
            overflow: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        const url = new URL(measured.currentSrc);
        assert.ok(
          isHeroRequest(url),
          label + ': same-origin optimized editorial source',
        );
        assert.equal(url.origin, new URL(baseUrl).origin, label);
        assert.equal(
          measured.requests,
          1,
          label + ': selected hero variant requested once',
        );
        assert.ok(measured.bytes > 0, label + ': received an image body');
        assert.equal(
          measured.overflow,
          false,
          label + ': no horizontal overflow',
        );
        assert.ok(
          Math.abs(measured.width - reserved.width) <= 1 &&
            Math.abs(measured.height - reserved.height) <= 1,
          label + ': image decode must not resize its frame',
        );

        // object-fit: cover may need more pixels than the visible width on tall tablets.
        // Next does not upscale originals, even when the candidate URL advertises a larger width.
        const needed = Math.min(
          photo.width,
          Math.max(
            measured.width,
            (measured.height * photo.width) / photo.height,
          ) * dpr,
        );
        const selected = Math.min(
          photo.width,
          Number(url.searchParams.get('w')),
        );
        assert.ok(
          selected >= needed * 0.98 && selected <= needed * 1.3,
          `${label}: selected ${selected}px for a ${Math.round(needed)}px cover crop`,
        );
      } finally {
        release();
        await context.close();
      }
    }
  }
}
