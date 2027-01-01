import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CatalogResults,
  ProductPagination,
  ProductSearchForm,
} from './catalog-ui';

const pathname = '/catalog/category/breakers';
const params = {
  q: 'frozen-sku',
  brandSlug: 'late-brand',
  sort: 'brand_asc',
  view: 'list',
  includeDescendants: 'false',
  filter: ['current:gte:15', 'current:lte:16'],
  pageSize: '17',
  page: '9',
};
const requestId = 'c0d80fb5-68c7-4615-bc99-db53650258ee';
const meta = { requestId, pageSize: 17, page: 9, total: 125, totalPages: 8 };

function renderSearch(pageSize: number) {
  return renderToStaticMarkup(
    <ProductSearchForm
      products={[]}
      action={pathname}
      searchParams={{ ...params, pageSize: String(pageSize) }}
      query={{
        q: params.q,
        brandSlug: params.brandSlug,
        sort: 'brand_asc',
        pageSize,
        includeDescendants: false,
      }}
      brandDirectory={{
        ok: true,
        data: { data: [], meta: { requestId, pageSize: 24, nextCursor: null } },
      }}
      brandContext={{ q: params.q, categorySlug: 'breakers' }}
      categorySlug="breakers"
    />,
  );
}

describe('M2 real catalog pagination edge cases', () => {
  it('displays the current valid non-preset page size rather than a different form value', () => {
    const html = renderSearch(17);
    const option = html.match(/<option\b[^>]*>17<\/option>/)?.[0];
    expect(option).toBeDefined();
    expect(option).toContain('value="17"');
    expect(option).toContain('selected=""');
    const regular = renderSearch(48);
    expect(regular.match(/<option\b[^>]*>48<\/option>/)?.[0]).toContain(
      'selected=""',
    );
    expect(regular.match(/<option\b[^>]*>17<\/option>/)).toBeNull();
  });
  it('offers the last valid page without resetting a stale positive query', () => {
    const out = renderToStaticMarkup(
      <CatalogResults
        resetHref="/catalog/category/breakers"
        products={[]}
        meta={meta}
        pathname={pathname}
        searchParams={params}
      />,
    );
    expect(out).toContain('Страница недоступна');
    expect(out).not.toContain('Ничего не найдено');
    expect(out).toContain('Перейти на последнюю страницу');
    const hrefs = Array.from(out.matchAll(/href="([^"]+)"/g), (match) =>
      match[1]!.replaceAll('&amp;', '&'),
    );
    const candidate = hrefs.find((href) => href.endsWith('#products-heading'));
    expect(candidate).toBeDefined();
    const dest = new URL(candidate!, 'https://catalog.invalid');
    expect(dest.pathname).toBe(pathname);
    for (const [key, value] of Object.entries(params)) {
      expect(dest.searchParams.getAll(key)).toEqual(
        key === 'page' ? ['8'] : Array.isArray(value) ? value : [value],
      );
    }
  });
  it('clamps a stale previous-page link to the last available page', () => {
    const out = renderToStaticMarkup(
      <ProductPagination
        meta={{ ...meta, page: 99 }}
        pathname={pathname}
        searchParams={{ ...params, page: '99' }}
      />,
    );
    expect(out).toContain('page=8');
    expect(out).not.toContain('page=98');
  });
  it('keeps the normal empty-result reset for a truly empty query', () => {
    const out = renderToStaticMarkup(
      <CatalogResults
        resetHref="/catalog/category/breakers"
        products={[]}
        meta={{ ...meta, page: 1, total: 0, totalPages: 0 }}
        pathname={pathname}
        searchParams={params}
      />,
    );
    expect(out).toContain('Ничего не найдено');
    expect(out).toContain('Показать без фильтров');
    expect(out).not.toContain('Перейти на последнюю страницу');
  });
});
