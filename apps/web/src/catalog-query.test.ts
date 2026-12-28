import { describe, expect, it } from 'vitest';
import {
  browseCategoryHref,
  categoryAncestorsFromSearchParams,
  categoryHref,
  categoryNavigationParams,
  hrefWithQuery,
  listingOrigin,
  preserveQueryString,
  productLinkSuffix,
  productFiltersFromSearchParams,
  productQueryFromSearchParams,
  technicalFilterHref,
  type PageSearchParams,
} from './lib/catalog/query';
import { isCatalogListingVariant } from './lib/seo';

describe('public catalog URL contract', () => {
  it('parses the frozen search, sort and pagination parameters', () => {
    const query = productQueryFromSearchParams({
      q: '   ACB-100   ',
      brandSlug: 'acme',
      sort: 'part_number_asc',
      page: '4',
      pageSize: '48',
      categorySlug: 'breakers',
      includeDescendants: 'true',
      filter: ['voltage:gte:220', 'poles:eq:3'],
    });

    expect(query).toMatchObject({
      q: '   ACB-100   ',
      brandSlug: 'acme',
      sort: 'part_number_asc',
      page: 4,
      pageSize: 48,
      categorySlug: 'breakers',
      includeDescendants: true,
      filter: ['voltage:gte:220', 'poles:eq:3'],
    });
    expect(
      productFiltersFromSearchParams({ filter: ['a:eq:1', 'b:eq:2'] }),
    ).toEqual(['a:eq:1', 'b:eq:2']);
  });

  it('falls back to safe pagination and sort values for malformed URLs', () => {
    expect(
      productQueryFromSearchParams({
        page: '0',
        pageSize: '1000',
        sort: 'random',
      }),
    ).toMatchObject({ page: 1, pageSize: 24, sort: 'name_asc' });
  });

  it('carries the parent path in a nested category URL', () => {
    expect(categoryHref(['switchgear', 'breakers', 'mcb'])).toBe(
      '/catalog/category/mcb?ancestor=switchgear&ancestor=breakers',
    );
  });

  it('preserves filters when switching views or pages', () => {
    const source = {
      q: 'ACB',
      categorySlug: 'breakers',
      includeDescendants: 'false',
      filter: ['voltage:gte:220'],
      page: '2',
      view: 'grid',
    };

    expect(
      hrefWithQuery('/catalog/category/breakers', source, { view: 'table' }),
    ).toBe(
      '/catalog/category/breakers?q=ACB&categorySlug=breakers&includeDescendants=false&filter=voltage%3Agte%3A220&page=2&view=table',
    );
  });

  it('always scopes technical filters to one category and explicitly disables descendants', () => {
    const href = technicalFilterHref(
      '/catalog/category/breakers',
      'q=ACB&page=3&categoryCursor=stale&filter=old%3Aeq%3A1',
      'breakers',
      ['voltage:gte:220', 'poles:eq:3'],
    );
    const query = new URL(href, 'http://localhost').searchParams;

    expect(query.get('categorySlug')).toBe('breakers');
    expect(query.get('includeDescendants')).toBe('false');
    expect(query.getAll('filter')).toEqual(['voltage:gte:220', 'poles:eq:3']);
    expect(query.get('page')).toBeNull();
    expect(query.get('categoryCursor')).toBeNull();
  });

  it('carries only current resolved ancestors into same-category navigation without changing the product query or original URL parameters', () => {
    const input: PageSearchParams = {
      q: 'ACB',
      brandSlug: 'acme',
      categorySlug: 'mcb',
      includeDescendants: 'false',
      filter: ['voltage:gte:220', 'poles:eq:3'],
      sort: 'part_number_asc',
      page: '2',
      pageSize: '48',
      categoryCursor: 'child-cursor',
      view: 'grid',
    };
    const path = ['switchgear', 'breakers', 'mcb'];
    const nav = categoryNavigationParams(input, 'mcb', path);
    expect(nav).not.toBe(input);
    expect(nav).toEqual({ ...input, ancestor: ['switchgear', 'breakers'] });
    expect(input.ancestor).toBeUndefined();
    expect(path).toEqual(['switchgear', 'breakers', 'mcb']);
    expect(categoryAncestorsFromSearchParams(nav)).toEqual([
      'switchgear',
      'breakers',
    ]);
    expect(productQueryFromSearchParams(nav)).toEqual(
      productQueryFromSearchParams(input),
    );
    const pathname = '/catalog/category/mcb';
    const switchView = new URL(
      hrefWithQuery(pathname, nav, { view: 'table' }),
      'https://catalog.example',
    );
    expect(switchView.searchParams.getAll('ancestor')).toEqual([
      'switchgear',
      'breakers',
    ]);
    expect(switchView.searchParams.getAll('filter')).toEqual(input.filter);
    expect(switchView.searchParams.get('page')).toBe('2');
    expect(switchView.searchParams.get('view')).toBe('table');
    const changedFilters = new URL(
      technicalFilterHref(pathname, preserveQueryString(nav), 'mcb', [
        'voltage:gte:230',
      ]),
      'https://catalog.example',
    );
    expect(changedFilters.searchParams.getAll('ancestor')).toEqual([
      'switchgear',
      'breakers',
    ]);
    expect(changedFilters.searchParams.getAll('filter')).toEqual([
      'voltage:gte:230',
    ]);
    expect(changedFilters.searchParams.get('includeDescendants')).toBe('false');
    expect(changedFilters.searchParams.get('page')).toBeNull();
    expect(changedFilters.searchParams.get('categoryCursor')).toBeNull();

    // Results and search suggestions already encode listing context; the
    // resolved ancestry now survives the product's back-to-results link.
    const suffix = new URLSearchParams(productLinkSuffix(pathname, nav));
    const productParams: PageSearchParams = {};
    for (const key of new Set(suffix.keys())) {
      const values = suffix.getAll(key);
      productParams[key] = values.length === 1 ? values[0] : values;
    }
    const back = new URL(
      listingOrigin(productParams)!.backHref,
      'https://catalog.example',
    );
    expect(back.pathname).toBe(pathname);
    expect(back.searchParams.getAll('ancestor')).toEqual([
      'switchgear',
      'breakers',
    ]);
    expect(back.searchParams.getAll('filter')).toEqual(input.filter);
    expect(back.hash).toBe('#products-heading');

    // Changing category still uses that category's own resolved path, not
    // the old ancestors, cursor, or technical filters.
    const other = new URL(
      browseCategoryHref(['automation', 'relays'], nav),
      'https://catalog.example',
    );
    expect(other.pathname).toBe('/catalog/category/relays');
    expect(other.searchParams.getAll('ancestor')).toEqual(['automation']);
    expect(other.searchParams.getAll('filter')).toEqual([]);
    expect(other.searchParams.get('categoryCursor')).toBeNull();
    expect(other.searchParams.get('page')).toBeNull();
    expect(other.searchParams.get('includeDescendants')).toBeNull();
    expect(other.searchParams.get('q')).toBe('ACB');
    expect(other.searchParams.get('brandSlug')).toBe('acme');
  });

  it('never replaces explicit, empty, wrong, or stale user ancestry', () => {
    const path = ['switchgear', 'breakers', 'mcb'];
    for (const ancestor of [
      'switchgear',
      ['switchgear', 'breakers'],
      '',
      [],
      ['old-parent', 'wrong-branch'],
    ]) {
      const input: PageSearchParams = { ancestor, q: 'ACB' };
      expect(categoryNavigationParams(input, 'mcb', path)).toBe(input);
    }
  });

  it('does not invent ancestry for root, catalog, unresolved, mismatched, invalid or cyclic paths', () => {
    const input: PageSearchParams = { q: 'ACB' };
    for (const [target, path] of [
      [undefined, []],
      [undefined, ['switchgear', 'mcb']],
      ['switchgear', ['switchgear']],
      ['mcb', []],
      ['mcb', ['switchgear', 'breakers']],
      ['mcb', ['switchgear', 'bad/parent', 'mcb']],
      ['mcb', ['switchgear', 'switchgear', 'mcb']],
      ['mcb', ['x'.repeat(121), 'mcb']],
    ] as Array<[string | undefined, string[]]>) {
      expect(categoryNavigationParams(input, target, path)).toBe(input);
    }
  });

  it('ancestor-only navigation is not a listing variant and never changes index policy classification', () => {
    const original: PageSearchParams = {};
    const nav = categoryNavigationParams(original, 'mcb', [
      'switchgear',
      'mcb',
    ]);
    expect(isCatalogListingVariant(original)).toBe(false);
    expect(isCatalogListingVariant(nav)).toBe(false);
    const filtered = { q: 'ACB' };
    expect(isCatalogListingVariant(filtered)).toBe(true);
    expect(
      isCatalogListingVariant(
        categoryNavigationParams(filtered, 'mcb', ['switchgear', 'mcb']),
      ),
    ).toBe(true);
  });
});
