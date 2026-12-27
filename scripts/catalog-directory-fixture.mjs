// Isolated UI-smoke directory adapter. This is not a backend eligibility test.
export function createCatalogDirectoryFixture(sampleCards, demoCards) {
  const specialRows = Array.from({ length: 25 }, (_, index) => {
    const n = String(index + 1).padStart(2, '0');
    const brand =
      index === 24
        ? {
            slug: 'zz-late-brand',
            name: 'Производитель низковольтной аппаратуры с очень длинным названием в каталоге',
          }
        : { slug: `directory-${n}`, name: `Тестовый бренд ${n}` };
    return Array.from({ length: 5 }, (_, product) => ({
      ...sampleCards[0],
      slug: `directory-product-${n}-${product}`,
      displayName: `directory-fixture · Выключатель ${n}-${product}`,
      originalPartNumber: `DIR-${n}-${product}`,
      brand,
    }));
  }).flat();
  const definition = (
    code,
    label,
    valueType,
    unit = null,
    operators = ['eq'],
    enumOptions,
  ) => ({
    code,
    label,
    valueType,
    unitCode: unit,
    unitLabel: unit,
    operators,
    ...(enumOptions !== undefined ? { enumOptions } : {}),
  });
  const definitions = [
    definition('aux_contact', 'Вспомогательный контакт', 'BOOLEAN'),
    definition('current_int', 'Целое количество полюсов', 'INTEGER', null, [
      'eq',
      'gte',
      'lte',
    ]),
    definition('designation', 'Обозначение оборудования', 'TEXT', null, [
      'eq',
      'contains',
    ]),
    definition('extra_1', 'Дополнительная характеристика 1', 'TEXT', null, [
      'eq',
      'contains',
    ]),
    definition('extra_2', 'Дополнительная характеристика 2', 'TEXT', null, [
      'eq',
      'contains',
    ]),
    definition('extra_3', 'Дополнительная характеристика 3', 'TEXT', null, [
      'eq',
      'contains',
    ]),
    definition('extra_4', 'Дополнительная характеристика 4', 'TEXT', null, [
      'eq',
      'contains',
    ]),
    definition('extra_5', 'Дополнительная характеристика 5', 'TEXT', null, [
      'eq',
      'contains',
    ]),
    definition('rated_current', 'Номинальный ток', 'DECIMAL', 'А', [
      'eq',
      'gte',
      'lte',
    ]),
    definition(
      'series_type',
      'Тип устройства',
      'ENUM',
      null,
      ['eq'],
      [
        { code: 'ac', label: 'Переменный ток' },
        { code: 'dc', label: 'Постоянный ток' },
      ],
    ),
    definition(
      'zzz_late_enum',
      'Исполнение корпуса автоматического выключателя для чрезвычайно длинного названия характеристики',
      'ENUM',
      null,
      ['eq'],
      [
        {
          code: 'industrial',
          label: 'Промышленное исполнение с длинным русским названием',
        },
        { code: 'standard', label: 'Стандартное' },
      ],
    ),
  ];
  const brandQueries = [];
  const filterQueries = [];
  const controls = { failBrands: false, failFilters: false };
  function productRows(params, includeBrand = true) {
    const q = params.get('q')?.toLowerCase();
    let rows =
      q === 'iek-demo'
        ? [...demoCards]
        : q === 'directory-fixture' || q === 'directory-loop'
          ? [...specialRows]
          : [...sampleCards];
    if (q && !['iek-demo', 'directory-fixture', 'directory-loop'].includes(q))
      rows = rows.filter((product) =>
        [
          product.displayName,
          product.brand?.name,
          product.manufacturerName,
          product.originalPartNumber,
          product.modification,
        ]
          .filter(Boolean)
          .some((value) => value.toLowerCase().includes(q)),
      );
    const brand = params.get('brandSlug');
    if (includeBrand && brand)
      rows = rows.filter((product) => product.brand?.slug === brand);
    return rows;
  }
  function handle(url, response, json, envelope) {
    const params = url.searchParams;
    if (url.pathname === '/v1/public/catalog/brands') {
      brandQueries.push(new URLSearchParams(params));
      if (controls.failBrands) {
        response.writeHead(503).end();
        return true;
      }
      if (
        [...params.keys()].some(
          (key) =>
            ![
              'q',
              'categorySlug',
              'includeDescendants',
              'filter',
              'cursor',
              'pageSize',
            ].includes(key),
        )
      ) {
        response.writeHead(400).end();
        return true;
      }
      const brands = new Map();
      for (const product of productRows(params, false))
        if (product.brand) brands.set(product.brand.slug, product.brand);
      const rows = [...brands.values()].sort((a, b) =>
        a.slug.localeCompare(b.slug),
      );
      const size = Number(params.get('pageSize') ?? 24);
      const cursor = params.get('cursor');
      if (cursor && cursor !== 'fixture-brand-next') {
        response.writeHead(400).end();
        return true;
      }
      const offset = cursor ? size : 0;
      const nextCursor =
        params.get('q') === 'directory-loop' && cursor
          ? cursor
          : offset + size < rows.length
            ? 'fixture-brand-next'
            : null;
      json(
        response,
        envelope(rows.slice(offset, offset + size), {
          pageSize: size,
          nextCursor,
        }),
      );
      return true;
    }
    const match = /^\/v1\/public\/catalog\/categories\/([^/]+)\/filters$/.exec(
      url.pathname,
    );
    if (!match) return false;
    const slug = match[1];
    filterQueries.push({ slug, params: new URLSearchParams(params) });
    if (controls.failFilters) {
      response.writeHead(503).end();
      return true;
    }
    if (
      [...params.keys()].some((key) => !['cursor', 'pageSize'].includes(key))
    ) {
      response.writeHead(400).end();
      return true;
    }
    const cursor = params.get('cursor');
    if (cursor && cursor !== 'fixture-filter-next') {
      response.writeHead(400).end();
      return true;
    }
    const size = Number(params.get('pageSize') ?? 10),
      offset = cursor ? size : 0;
    const rows = slug === 'breakers' ? definitions : [];
    json(
      response,
      envelope(rows.slice(offset, offset + size), {
        pageSize: size,
        nextCursor: offset + size < rows.length ? 'fixture-filter-next' : null,
      }),
    );
    return true;
  }
  return {
    handle,
    productRows,
    brandQueries,
    filterQueries,
    controls,
    definitions,
  };
}
