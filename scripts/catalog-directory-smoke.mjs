import assert from 'node:assert/strict';

export async function assertCatalogDirectoryUi(
  browser,
  baseUrl,
  fixture,
  productQueries,
) {
  for (const width of [360, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const browserErrors = [];
    const externalRequests = [];
    page.on('pageerror', (error) => browserErrors.push(error.message));
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== new URL(baseUrl).origin)
        externalRequests.push(request.url());
    });
    const navigate = async (path) =>
      page.goto(new URL(path, baseUrl).href, { waitUntil: 'networkidle' });
    const noOverflow = async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    const showFilters = async () => {
      const toggle = page.getByRole('button', { name: /^Фильтры/ });
      if (
        (await toggle.isVisible()) &&
        (await toggle.getAttribute('aria-expanded')) === 'false'
      )
        await toggle.click();
    };
    const openDetails = async (id) => {
      const details = page.locator('#' + id);
      if ((await details.getAttribute('open')) === null)
        await details.locator('summary').click();
    };
    const brandSelect = page.getByLabel('Бренд', { exact: true });
    const scope =
      '/catalog/category/breakers?ancestor=switchgear&view=list&sort=name_desc&q=ACB-100&brandSlug=acme-electric';
    try {
      if (width === 360) {
        const response = await page.request.get(
          new URL('/catalog?q=directory-fixture', baseUrl).href,
        );
        assert.equal(response.status(), 200);
        const html = await response.text();
        assert.match(html, /<option[^>]*value="directory-01"/);
        assert.doesNotMatch(html, /<option[^>]*value="zz-late-brand"/);
      }
      await navigate(
        '/catalog?q=directory-fixture&view=list&sort=name_desc&page=2',
      );
      await showFilters();
      await openDetails('catalog-search-options');
      assert.equal(await brandSelect.locator('option').count(), 25);
      assert.equal(
        await brandSelect.locator('option[value="zz-late-brand"]').count(),
        0,
      );
      assert.ok(
        fixture.brandQueries.some(
          (q) =>
            q.get('q') === 'directory-fixture' &&
            !q.has('cursor') &&
            q.get('pageSize') === '24',
        ),
      );
      assert.ok(
        !productQueries.some(
          (q) =>
            q.get('q') === 'directory-fixture' && q.get('pageSize') === '100',
        ),
        'No 100-product workaround.',
      );
      await brandSelect.selectOption('directory-01');
      const more = page.getByRole('button', { name: 'Загрузить ещё бренды' });
      await more.focus();
      const before = fixture.brandQueries.filter(
        (q) => q.get('cursor') === 'fixture-brand-next',
      ).length;
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      const complete = page.getByRole('button', {
        name: 'Все бренды загружены',
      });
      await complete.waitFor();
      assert.equal(await complete.getAttribute('aria-disabled'), 'true');
      assert.ok(await complete.evaluate((el) => el === document.activeElement));
      assert.equal(await brandSelect.inputValue(), 'directory-01');
      assert.equal(
        fixture.brandQueries.filter(
          (q) => q.get('cursor') === 'fixture-brand-next',
        ).length,
        before + 1,
      );
      const next = fixture.brandQueries
        .filter((q) => q.get('cursor') === 'fixture-brand-next')
        .at(-1);
      assert.equal(next.get('q'), 'directory-fixture');
      for (const key of ['brandSlug', 'page', 'sort'])
        assert.equal(next.has(key), false);
      await brandSelect.selectOption('zz-late-brand');
      await page.getByRole('button', { name: 'Найти', exact: true }).click();
      await page.waitForURL(/brandSlug=zz-late-brand/);
      await page.waitForLoadState('networkidle');
      const selected = new URL(page.url()).searchParams;
      assert.equal(selected.get('q'), 'directory-fixture');
      assert.equal(selected.get('sort'), 'name_desc');
      assert.equal(selected.get('view'), 'list');
      assert.equal(selected.has('page'), false);
      await showFilters();
      assert.equal(await brandSelect.inputValue(), 'zz-late-brand');
      // Keep the applied off-page brand available when the visitor changes
      // their mind in the form before actually submitting new GET parameters.
      await brandSelect.selectOption('directory-01');
      assert.equal(
        await brandSelect.locator('option[value="zz-late-brand"]').count(),
        1,
      );
      await brandSelect.selectOption('zz-late-brand');
      assert.equal(
        new URL(page.url()).searchParams.get('brandSlug'),
        'zz-late-brand',
      );
      await page
        .getByText('directory-fixture · Выключатель 25-0', { exact: true })
        .first()
        .waitFor();
      await noOverflow();

      // An empty context must not clear the selected brand or masquerade as an outage.
      await navigate('/catalog?q=directory-no-results&brandSlug=zz-late-brand');
      await showFilters();
      assert.equal(await brandSelect.inputValue(), 'zz-late-brand');
      await page
        .getByText('Нет брендов для текущих условий.', { exact: true })
        .waitFor();
      assert.equal(
        await page.getByText(/Не удалось загрузить список брендов/).count(),
        0,
      );
      fixture.controls.failBrands = true;
      await navigate('/catalog?q=directory-fixture&brandSlug=zz-late-brand');
      await showFilters();
      await page.getByText(/Не удалось загрузить список брендов/).waitFor();
      assert.equal(await brandSelect.inputValue(), 'zz-late-brand');
      fixture.controls.failBrands = false;
      await page
        .getByRole('button', { name: 'Повторить загрузку брендов' })
        .click();
      await page
        .getByRole('button', { name: 'Загрузить ещё бренды' })
        .waitFor();
      assert.equal(await brandSelect.inputValue(), 'zz-late-brand');

      if (width === 360) {
        await navigate('/catalog?q=directory-loop');
        await showFilters();
        await openDetails('catalog-search-options');
        await page
          .getByRole('button', { name: 'Загрузить ещё бренды' })
          .click();
        const blocked = page.getByRole('button', {
          name: 'Продолжение списка недоступно',
        });
        await blocked.waitFor();
        assert.equal(await blocked.getAttribute('aria-disabled'), 'true');
        const attempts = fixture.brandQueries.filter(
          (q) => q.get('q') === 'directory-loop',
        ).length;
        await blocked.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        assert.equal(
          fixture.brandQueries.filter((q) => q.get('q') === 'directory-loop')
            .length,
          attempts,
        );
        assert.equal(await brandSelect.locator('option').count(), 25);
      }

      await navigate(scope);
      await showFilters();
      await openDetails('catalog-technical-filters');
      const technical = page.getByRole('region', {
        name: 'Технический фильтр',
      });
      const add = technical.getByRole('button', { name: 'Добавить условие' });
      await add.focus();
      await page.keyboard.press('Enter');
      const first = technical.locator('fieldset').nth(0);
      const characteristic = first.getByLabel('Характеристика', {
        exact: true,
      });
      // The form requests focus in the next animation frame after adding a row.
      await characteristic.and(page.locator(':focus')).waitFor({
        state: 'visible',
        timeout: 5000,
      });
      await characteristic.selectOption('designation');
      const operator = first.getByLabel('Условие', { exact: true });
      assert.deepEqual(
        await operator
          .locator('option')
          .evaluateAll((els) => els.map((el) => el.value)),
        ['eq', 'contains'],
      );
      await characteristic.selectOption('rated_current');
      assert.deepEqual(
        await operator
          .locator('option')
          .evaluateAll((els) => els.map((el) => el.value)),
        ['eq', 'range'],
      );
      await operator.selectOption('range');
      await first.getByLabel('От', { exact: true }).fill('006,50');
      await first.getByLabel('До', { exact: true }).fill('125');
      const load = technical.getByRole('button', {
        name: 'Загрузить ещё характеристики',
      });
      const requests = fixture.filterQueries.filter(
        (q) => q.params.get('cursor') === 'fixture-filter-next',
      ).length;
      await load.click();
      await technical
        .getByRole('button', { name: 'Все характеристики загружены' })
        .waitFor();
      assert.equal(
        fixture.filterQueries.filter(
          (q) => q.params.get('cursor') === 'fixture-filter-next',
        ).length,
        requests + 1,
      );
      assert.equal(
        await first.getByLabel('От', { exact: true }).inputValue(),
        '006,50',
      );
      assert.equal(await characteristic.inputValue(), 'rated_current');
      const filterQuery = fixture.filterQueries.at(-1);
      assert.equal(filterQuery.slug, 'breakers');
      for (const key of ['q', 'brandSlug', 'filter', 'includeDescendants'])
        assert.equal(filterQuery.params.has(key), false);

      await add.click();
      const second = technical.locator('fieldset').nth(1);
      await second
        .getByLabel('Характеристика', { exact: true })
        .selectOption('aux_contact');
      assert.equal(
        await second
          .getByLabel('Условие', { exact: true })
          .locator('option')
          .count(),
        1,
      );
      await second
        .getByLabel('Значение', { exact: true })
        .selectOption('false');
      await add.click();
      const third = technical.locator('fieldset').nth(2);
      await third
        .getByLabel('Характеристика', { exact: true })
        .selectOption('zzz_late_enum');
      await third
        .getByLabel('Значение', { exact: true })
        .selectOption('industrial');
      await add.click();
      const fourth = technical.locator('fieldset').nth(3);
      await fourth
        .getByLabel('Характеристика', { exact: true })
        .selectOption('current_int');
      await fourth.getByLabel('Значение', { exact: true }).fill('1,5');
      const apply = technical.getByRole('button', {
        name: /Применить фильтры/,
      });
      const invalid = fourth.getByLabel('Значение', { exact: true });
      const validationAlert = technical
        .getByRole('alert')
        .filter({ hasText: /целое число/ });
      const unappliedUrl = page.url();
      const assertInvalidInteger = async () => {
        await validationAlert.waitFor();
        // The alert may be committed before the next animation-frame focus
        // callback. Wait for the exact focused control, not merely its
        // presence or a one-shot snapshot after the alert.
        await invalid.and(page.locator(':focus')).waitFor({
          state: 'visible',
          timeout: 5000,
        });
        assert.equal(await invalid.getAttribute('aria-invalid'), 'true');
        assert.equal(
          await validationAlert.getAttribute('id'),
          'technical-error',
        );
        assert.equal(
          await invalid.getAttribute('aria-describedby'),
          'technical-error',
        );
        assert.equal(await invalid.inputValue(), '1,5');
        assert.equal(page.url(), unappliedUrl);
      };
      await apply.click();
      await assertInvalidInteger();
      // Repeat via keyboard from the apply button, not the already-focused
      // input. The existing alert must not mask a lost focus transfer.
      await apply.focus();
      assert.ok(await apply.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Enter');
      await assertInvalidInteger();
      await invalid.fill('006');
      await validationAlert.waitFor({ state: 'hidden' });
      assert.equal(await invalid.getAttribute('aria-invalid'), 'false');
      await noOverflow();
      assert.ok(
        await technical
          .locator('fieldset')
          .evaluateAll((els) =>
            els.every((el) => el.scrollWidth <= el.clientWidth),
          ),
      );
      await apply.click();
      await page.waitForURL(
        (url) => url.searchParams.getAll('filter').length === 5,
      );
      await page.waitForLoadState('networkidle');
      const applied = new URL(page.url()).searchParams;
      assert.deepEqual(applied.getAll('filter'), [
        'rated_current:gte:6.5',
        'rated_current:lte:125',
        'aux_contact:eq:false',
        'zzz_late_enum:eq:industrial',
        'current_int:eq:6',
      ]);
      for (const [k, v] of [
        ['categorySlug', 'breakers'],
        ['includeDescendants', 'false'],
        ['q', 'ACB-100'],
        ['brandSlug', 'acme-electric'],
        ['view', 'list'],
        ['sort', 'name_desc'],
        ['ancestor', 'switchgear'],
      ])
        assert.equal(applied.get(k), v);
      await showFilters();
      // A late-page selection survives the GET navigation even before that page is loaded again.
      const legacy = technical.locator('fieldset').nth(2);
      assert.equal(
        await legacy.getByLabel('Код', { exact: true }).inputValue(),
        'zzz_late_enum',
      );
      assert.equal(
        await legacy.getByLabel('Значение', { exact: true }).inputValue(),
        'industrial',
      );
      await technical
        .getByRole('button', { name: 'Загрузить ещё характеристики' })
        .click();
      await legacy
        .getByLabel('Значение', { exact: true })
        .locator('option[value="industrial"]')
        .waitFor({ state: 'attached' });
      assert.equal(
        await legacy.getByLabel('Значение', { exact: true }).inputValue(),
        'industrial',
      );

      fixture.controls.failFilters = true;
      await navigate(
        scope + '&includeDescendants=false&filter=legacy_code%3Aeq%3Aold',
      );
      await showFilters();
      await technical
        .getByText(/Не удалось загрузить характеристики/)
        .waitFor();
      assert.equal(
        await technical.getByLabel('Код', { exact: true }).inputValue(),
        'legacy_code',
      );
      assert.equal(
        await technical.getByLabel('Значение', { exact: true }).inputValue(),
        'old',
      );
      fixture.controls.failFilters = false;
      await technical
        .getByRole('button', { name: 'Повторить загрузку характеристик' })
        .click();
      await technical
        .getByRole('button', { name: 'Загрузить ещё характеристики' })
        .waitFor();
      assert.equal(
        await technical.getByLabel('Значение', { exact: true }).inputValue(),
        'old',
      );
      await noOverflow();
      assert.deepEqual(browserErrors, []);
      assert.deepEqual(externalRequests, []);
      console.log(`PASS M2 catalog directories UI at ${width}px`);
    } finally {
      fixture.controls.failBrands = false;
      fixture.controls.failFilters = false;
      await context.close();
    }
  }
}
