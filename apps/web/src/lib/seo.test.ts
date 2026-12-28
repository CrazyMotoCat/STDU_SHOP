import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import robots from '../app/robots';
import sitemap from '../app/sitemap';
import {
  listPublicCategories,
  searchPublicProducts,
  type PublicCategory,
  type PublicProductCard,
} from './catalog/api';
import {
  getBreadcrumbJsonLd,
  getPublicPageMetadata,
  getPublicPageRobots,
  isCatalogListingVariant,
  getPublicSeoConfig,
  NO_INDEX_ROBOTS,
} from './seo';

const publicEnv = {
  APP_ENV: 'production',
  PUBLIC_SITE_INDEXING_ENABLED: 'true',
  PUBLIC_WEB_ORIGIN: 'https://seo-fixture.example/',
};

vi.mock('./catalog/api', () => ({
  listPublicCategories: vi.fn(),
  searchPublicProducts: vi.fn(),
}));

const requestId = '00000000-0000-4000-8000-000000000001';
const categoryPage = (slugs: string[], nextCursor: string | null = null) =>
  ({
    ok: true,
    data: {
      data: slugs.map((slug): PublicCategory => ({
        slug,
        name: slug,
        sortOrder: 0,
      })),
      meta: { requestId, pageSize: 100, nextCursor },
    },
  }) as const;
const productPage = (slugs: string[], page: number, totalPages: number) =>
  ({
    ok: true,
    data: {
      data: slugs.map((slug): PublicProductCard => ({
        slug,
        displayName: slug,
        manufacturerName: null,
        originalPartNumber: null,
        modification: null,
        brand: null,
        category: { slug: 'switchgear', name: 'Электрооборудование' },
        priceDisplay: { kind: 'ON_REQUEST', label: 'Цена по запросу' },
      })),
      meta: { requestId, page, pageSize: 100, totalPages, total: slugs.length },
    },
  }) as const;

function enableIndexing() {
  for (const [key, value] of Object.entries(publicEnv)) vi.stubEnv(key, value);
}

beforeEach(() => {
  vi.mocked(listPublicCategories).mockReset();
  vi.mocked(searchPublicProducts).mockReset();
  vi.mocked(listPublicCategories).mockResolvedValue(categoryPage([]));
  vi.mocked(searchPublicProducts).mockResolvedValue(productPage([], 1, 0));
});
afterEach(() => vi.unstubAllEnvs());

describe('public SEO configuration', () => {
  it('requires explicit production opt-in and a valid public origin', () => {
    expect(getPublicSeoConfig(publicEnv)).toEqual({
      origin: 'https://seo-fixture.example',
      indexingEnabled: true,
    });
    for (const override of [
      { APP_ENV: 'development' },
      { APP_ENV: 'preview' },
      { PUBLIC_SITE_INDEXING_ENABLED: undefined },
      { PUBLIC_SITE_INDEXING_ENABLED: 'false' },
      { PUBLIC_WEB_ORIGIN: undefined },
    ]) {
      expect(
        getPublicSeoConfig({ ...publicEnv, ...override }).indexingEnabled,
      ).toBe(false);
    }
  });

  it.each([
    'not-a-url',
    'http://seo-fixture.example',
    'https://localhost',
    'https://preview.localhost',
    'https://shop.internal',
    'https://127.0.0.1',
    'https://10.0.0.1',
    'https://[::1]',
    'https://user:password@seo-fixture.example',
    'https://seo-fixture.example/path',
    'https://seo-fixture.example?q=1',
    'https://seo-fixture.example/#fragment',
  ])('rejects unsafe or non-origin configuration: %s', (origin) => {
    expect(
      getPublicSeoConfig({ ...publicEnv, PUBLIC_WEB_ORIGIN: origin }),
    ).toEqual({
      origin: undefined,
      indexingEnabled: false,
    });
  });

  it('generates the four static URLs when the public catalog is empty', async () => {
    enableIndexing();
    expect((await sitemap()).map(({ url }) => url)).toEqual([
      'https://seo-fixture.example/',
      'https://seo-fixture.example/catalog',
      'https://seo-fixture.example/panels',
      'https://seo-fixture.example/engineering',
    ]);
    expect(robots()).toEqual({
      rules: {
        userAgent: '*',
        allow: '/',
        disallow: ['/staff', '/request-quote'],
      },
      sitemap: 'https://seo-fixture.example/sitemap.xml',
    });
    expect(getPublicPageRobots().index).toBe(true);
  });

  it('fails closed without inventing absolute URLs', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('PUBLIC_SITE_INDEXING_ENABLED', 'true');
    vi.stubEnv('PUBLIC_WEB_ORIGIN', undefined);
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    expect(await sitemap()).toEqual([]);
    expect(listPublicCategories).not.toHaveBeenCalled();
    expect(searchPublicProducts).not.toHaveBeenCalled();
    expect(getPublicPageRobots()).toEqual(NO_INDEX_ROBOTS);
  });
});

describe('published catalog sitemap', () => {
  it('walks category cursors, descendants and every product page without duplicates', async () => {
    enableIndexing();
    vi.mocked(listPublicCategories).mockImplementation(async (options = {}) => {
      if (options.parentSlug === 'switchgear')
        return categoryPage(['breakers']);
      if (options.parentSlug) return categoryPage([]);
      return options.cursor
        ? categoryPage(['automation'])
        : categoryPage(['switchgear'], 'second');
    });
    vi.mocked(searchPublicProducts).mockImplementation(async ({ page }) =>
      page === 1
        ? productPage(['breaker-24v'], 1, 2)
        : productPage(['breaker-24v', 'breaker-48v', '../staff'], 2, 2),
    );
    expect((await sitemap()).map(({ url }) => url)).toEqual([
      'https://seo-fixture.example/',
      'https://seo-fixture.example/catalog',
      'https://seo-fixture.example/panels',
      'https://seo-fixture.example/engineering',
      'https://seo-fixture.example/catalog/category/switchgear',
      'https://seo-fixture.example/catalog/category/automation',
      'https://seo-fixture.example/catalog/category/breakers',
      'https://seo-fixture.example/catalog/product/breaker-24v',
      'https://seo-fixture.example/catalog/product/breaker-48v',
    ]);
    expect(listPublicCategories).toHaveBeenCalledWith({
      parentSlug: 'switchgear',
      cursor: undefined,
      pageSize: 100,
    });
    expect(searchPublicProducts).toHaveBeenCalledTimes(2);
    vi.mocked(searchPublicProducts).mockResolvedValue(
      productPage(['breaker-48v'], 1, 1),
    );
    expect((await sitemap()).map(({ url }) => url)).not.toContain(
      'https://seo-fixture.example/catalog/product/breaker-24v',
    );
  });

  it('stops repeated cursors and preserves only known URLs on API failure', async () => {
    enableIndexing();
    vi.mocked(listPublicCategories).mockResolvedValue(
      categoryPage(['switchgear'], 'repeat'),
    );
    vi.mocked(searchPublicProducts).mockResolvedValue({
      ok: false,
      kind: 'unavailable',
    });
    const data = await sitemap();
    expect(data).toHaveLength(5);
    expect(listPublicCategories).toHaveBeenCalledTimes(2);
    expect(searchPublicProducts).toHaveBeenCalledTimes(1);
  });

  it('bounds pagination when the catalog is larger than one request budget', async () => {
    enableIndexing();
    vi.mocked(searchPublicProducts).mockImplementation(async ({ page = 1 }) =>
      productPage(['product-' + page], page, 1000),
    );
    expect(await sitemap()).toHaveLength(254);
    expect(searchPublicProducts).toHaveBeenCalledTimes(250);
  });

  it('never queries public data for a test site, even with indexing opt-in', async () => {
    enableIndexing();
    vi.stubEnv('APP_ENV', 'test');
    vi.stubEnv('CATALOG_TEST_SITE_ENABLED', 'true');
    expect(await sitemap()).toEqual([]);
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    expect(listPublicCategories).not.toHaveBeenCalled();
    expect(searchPublicProducts).not.toHaveBeenCalled();
  });

  it('emits canonical without query parameters and suppresses variant indexing', () => {
    enableIndexing();
    expect(isCatalogListingVariant({ ancestor: ['switchgear'] })).toBe(false);
    for (const query of [
      { q: 'ACB' },
      { brandSlug: 'brand' },
      { filter: ['current:gte:10'] },
      { page: '2' },
      { view: 'table' },
    ]) {
      expect(isCatalogListingVariant(query)).toBe(true);
      expect(getPublicPageMetadata('/catalog', true)).toEqual({
        robots: NO_INDEX_ROBOTS,
        alternates: { canonical: 'https://seo-fixture.example/catalog' },
      });
    }
    expect(getPublicPageMetadata('/catalog').robots.index).toBe(true);
  });

  it('serializes only real breadcrumbs and escapes script markup', () => {
    enableIndexing();
    const json = getBreadcrumbJsonLd([
      { name: '</script><img>', path: '/catalog' },
      { name: 'Breaker', path: '/catalog/product/breaker-48v' },
    ]);
    expect(json).not.toContain('<');
    expect(JSON.parse(json!)).toMatchObject({
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          position: 1,
          name: '</script><img>',
          item: 'https://seo-fixture.example/catalog',
        },
        {
          position: 2,
          name: 'Breaker',
          item: 'https://seo-fixture.example/catalog/product/breaker-48v',
        },
      ],
    });
    vi.stubEnv('APP_ENV', 'test');
    expect(
      getBreadcrumbJsonLd([{ name: 'Каталог', path: '/catalog' }]),
    ).toBeNull();
  });
});
