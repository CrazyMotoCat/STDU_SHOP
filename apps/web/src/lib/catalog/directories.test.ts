import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  brandContextFromQuery,
  brandDirectoryParams,
  filterDirectoryParams,
  parseBrandPage,
  parseFilterPage,
  validBrandContext,
  validDirectoryCursor,
  type FilterDefinition,
} from './directories';
import { listPublicCatalogBrands, listPublicCategoryFilters } from './api';
import { browseCategoryHref, technicalFilterHref } from './query';
import {
  buildFilters,
  readFilters,
  operatorsFor,
} from '../../components/catalog/technical-filters';

const definition = (
  code: string,
  valueType: FilterDefinition['valueType'],
  operators: FilterDefinition['operators'],
): FilterDefinition => ({
  code,
  label: code,
  valueType,
  unitCode: null,
  unitLabel: null,
  operators,
});
const definitions = [
  definition('current', 'DECIMAL', ['eq', 'gte', 'lte']),
  definition('poles', 'INTEGER', ['eq', 'gte', 'lte']),
  definition('enabled', 'BOOLEAN', ['eq']),
  definition('series', 'TEXT', ['eq', 'contains']),
  {
    ...definition('housing', 'ENUM', ['eq']),
    enumOptions: [{ code: 'metal', label: 'Металл' }],
  },
];
const envelope = (
  data: unknown[],
  nextCursor: string | null = null,
  pageSize = 10,
) => ({
  data,
  meta: {
    requestId: '00000000-0000-4000-8000-000000000001',
    pageSize,
    nextCursor,
  },
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('M2 bounded public directories', () => {
  it('only forwards the context of brand matching, never selected brand, list page or sort', () => {
    const source = {
      q: 'выкл',
      categorySlug: 'breakers',
      includeDescendants: false,
      filter: ['current:gte:1', 'current:lte:6'] as string[],
      brandSlug: 'previous',
      page: 4,
      pageSize: 100,
      sort: 'name_desc' as const,
    };
    const context = brandContextFromQuery(source);
    expect(validBrandContext(context)).toBe(true);
    expect([...brandDirectoryParams(context, 'cursor_1').entries()]).toEqual([
      ['pageSize', '24'],
      ['q', 'выкл'],
      ['categorySlug', 'breakers'],
      ['includeDescendants', 'false'],
      ['filter', 'current:gte:1'],
      ['filter', 'current:lte:6'],
      ['cursor', 'cursor_1'],
    ]);
    expect([...filterDirectoryParams('cursor_2').entries()]).toEqual([
      ['pageSize', '10'],
      ['cursor', 'cursor_2'],
    ]);
  });
  it('rejects action input with additional fields, long context or malformed cursors', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const context of [
      { q: 'a'.repeat(129) },
      { categorySlug: '../staff' },
      { includeDescendants: 'false' },
      { filter: Array(41).fill('code:eq:x') },
      { filter: ['x'.repeat(241)] },
      { url: 'http://evil' },
      { headers: {} },
      { pageSize: 100 },
    ])
      expect(validBrandContext(context)).toBe(false);
    expect(validDirectoryCursor('a'.repeat(257))).toBe(false);
    expect(validDirectoryCursor('../x')).toBe(false);
    expect(await listPublicCategoryFilters('../staff')).toEqual({
      ok: false,
      kind: 'validation',
    });
    expect(await listPublicCatalogBrands({ q: 'x' }, 'a'.repeat(257))).toEqual({
      ok: false,
      kind: 'validation',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('validates envelopes and returns only safe public data fields', () => {
    expect(parseBrandPage({ data: [] })).toBeUndefined();
    expect(
      parseBrandPage(
        envelope([
          { slug: 'a', name: 'A' },
          { slug: 'a', name: 'B' },
        ]),
      ),
    ).toBeUndefined();
    expect(
      parseBrandPage(
        envelope([{ slug: 'a', name: 'A', internal: 'unexpected' }]),
      )?.data,
    ).toEqual([{ slug: 'a', name: 'A' }]);
    expect(parseFilterPage(envelope(definitions))?.data).toEqual(definitions);
    expect(
      parseFilterPage(
        envelope([{ ...definitions[0], operators: ['eq', 'contains'] }]),
      ),
    ).toBeUndefined();
    expect(
      parseFilterPage(envelope([{ ...definitions[0], enumOptions: [] }])),
    ).toBeUndefined();
    expect(
      parseFilterPage(
        envelope([{ ...definitions[4], enumOptions: undefined }]),
      ),
    ).toBeUndefined();
    expect(
      parseFilterPage(envelope([{ ...definitions[4], enumOptions: [] }])),
    ).toBeUndefined();
    expect(
      parseBrandPage(envelope([{ slug: '../bad', name: 'A' }])),
    ).toBeUndefined();
    expect(
      parseFilterPage(envelope([{ ...definitions[0], code: 'x y' }])),
    ).toBeUndefined();
    expect(
      parseFilterPage(
        envelope([{ ...definitions[0], label: 'x'.repeat(161) }]),
      ),
    ).toBeUndefined();
    expect(
      parseFilterPage(
        envelope([{ ...definitions[0], unitLabel: 'x'.repeat(49) }]),
      ),
    ).toBeUndefined();
    expect(
      parseFilterPage(
        envelope([
          {
            ...definitions[4],
            enumOptions: [{ code: 'a', label: 'A', internal: 'removed' }],
          },
        ]),
      )?.data[0]?.enumOptions,
    ).toEqual([{ code: 'a', label: 'A' }]);
    expect(
      parseFilterPage(envelope(definitions, 'bad/cursor')),
    ).toBeUndefined();
  });
  it('uses fixed public HTTP paths and distinguishes empty, 404, validation, malformed and unavailable', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('API_INTERNAL_URL', 'http://catalog-fixture.example');
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(envelope([], null, 24)))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: [], meta: {} }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    expect(
      await listPublicCatalogBrands({
        q: 'пример',
        categorySlug: 'breakers',
        includeDescendants: false,
        filter: ['current:eq:1'],
      }),
    ).toMatchObject({ ok: true, data: { data: [] } });
    expect(await listPublicCategoryFilters('breakers')).toEqual({
      ok: false,
      kind: 'not-found',
    });
    expect(await listPublicCatalogBrands({}, 'cursor')).toEqual({
      ok: false,
      kind: 'validation',
    });
    expect(await listPublicCategoryFilters('breakers')).toEqual({
      ok: false,
      kind: 'invalid-response',
    });
    expect(await listPublicCategoryFilters('breakers')).toEqual({
      ok: false,
      kind: 'unavailable',
    });
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/v1/public/catalog/brands');
    expect(url.searchParams.get('filter')).toBe('current:eq:1');
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    expect(new URL(String(fetch.mock.calls[1]?.[0])).pathname).toBe(
      '/v1/public/catalog/categories/breakers/filters',
    );
  });
  it('keeps test-site directories isolated and no fixture-brand leakage in production', async () => {
    vi.stubEnv('APP_ENV', 'test');
    vi.stubEnv('CATALOG_TEST_SITE_ENABLED', 'true');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(
      await listPublicCatalogBrands({ q: 'AR-M06N-1-C006' }),
    ).toMatchObject({
      ok: true,
      data: { data: [{ slug: 'iek', name: 'IEK' }] },
    });
    expect(await listPublicCategoryFilters('breakers')).toEqual({
      ok: false,
      kind: 'validation',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('technically typed filters use the original URL grammar', () => {
  it('uses only allowed operators and canonical, precise numeric strings', () => {
    expect(operatorsFor(definitions[0])).toEqual(['eq', 'range']);
    expect(operatorsFor(definitions[3])).toEqual(['eq', 'contains']);
    expect(operatorsFor(definitions[2])).toEqual(['eq']);
    const rows = readFilters([
      'current:gte:006,50',
      'current:lte:125.0',
      'poles:eq:0006',
      'enabled:eq:false',
      'housing:eq:old-code',
      'series:contains:AC',
      'legacy:eq:ver:1',
    ]);
    expect(buildFilters(rows, definitions)).toEqual({
      filters: [
        'current:gte:6.5',
        'current:lte:125',
        'poles:eq:6',
        'enabled:eq:false',
        'housing:eq:old-code',
        'series:contains:AC',
        'legacy:eq:ver:1',
      ],
    });
    expect(
      buildFilters(readFilters(['poles:eq:1.5']), definitions),
    ).toMatchObject({ error: { field: 'value' } });
    expect(
      buildFilters(readFilters(['enabled:eq:maybe']), definitions),
    ).toMatchObject({ error: { field: 'value' } });
    expect(
      buildFilters(readFilters(['enabled:contains:true']), definitions),
    ).toMatchObject({ error: { field: 'operator' } });
    expect(
      buildFilters(readFilters(['current:eq:1e2']), definitions),
    ).toMatchObject({ error: { field: 'value' } });
  });
  it('preserves listing context and does not inherit stale technical filters on category switch', () => {
    const href = technicalFilterHref(
      '/catalog/category/breakers',
      'q=ACB&brandSlug=acme&view=table&sort=name_desc&page=4&pageSize=48&ancestor=switchgear',
      'breakers',
      ['current:eq:1'],
    );
    const params = new URL(href, 'http://fixture.example').searchParams;
    expect([...params.entries()]).toEqual([
      ['q', 'ACB'],
      ['brandSlug', 'acme'],
      ['view', 'table'],
      ['sort', 'name_desc'],
      ['pageSize', '48'],
      ['ancestor', 'switchgear'],
      ['categorySlug', 'breakers'],
      ['includeDescendants', 'false'],
      ['filter', 'current:eq:1'],
    ]);
    const switched = new URL(
      browseCategoryHref(
        ['switchgear', 'contactors'],
        Object.fromEntries(params),
      ),
      'http://fixture.example',
    );
    expect([...switched.searchParams.entries()]).toEqual([
      ['ancestor', 'switchgear'],
      ['q', 'ACB'],
      ['brandSlug', 'acme'],
      ['view', 'table'],
      ['sort', 'name_desc'],
      ['pageSize', '48'],
    ]);
    expect(
      new URL(
        browseCategoryHref(['contactors'], { includeDescendants: 'false' }),
        'http://fixture.example',
      ).searchParams.get('includeDescendants'),
    ).toBe('false');
  });
});
