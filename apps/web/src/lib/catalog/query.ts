import type { operations } from '@stdu/catalog-client/schema';
import type { PublicProductQuery } from './api';

export type PageSearchParams = Record<string, string | string[] | undefined>;

const productQueryKeys = [
  'categorySlug',
  'includeDescendants',
  'brandSlug',
  'q',
  'filter',
  'page',
  'pageSize',
  'sort',
] as const;

export function valuesFor(params: PageSearchParams, key: string): string[] {
  const value = params[key];
  if (Array.isArray(value)) return value.filter(Boolean);
  return value ? [value] : [];
}

export function firstValue(params: PageSearchParams, key: string) {
  return valuesFor(params, key)[0] ?? '';
}

export function appendSearchParams(
  target: URLSearchParams,
  source: PageSearchParams,
  omitted: string[] = [],
) {
  const skip = new Set(omitted);
  for (const [key, value] of Object.entries(source)) {
    if (skip.has(key) || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value])
      target.append(key, item);
  }
}

export function hrefWithQuery(
  pathname: string,
  source: PageSearchParams,
  updates: Record<string, string | undefined>,
  options: { omit?: string[]; resetPage?: boolean } = {},
) {
  const params = new URLSearchParams();
  appendSearchParams(params, source, options.omit);
  if (options.resetPage) params.delete('page');
  for (const [key, value] of Object.entries(updates)) {
    params.delete(key);
    if (value !== undefined && value !== '') params.set(key, value);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function categoryHref(slugs: string[]) {
  const [slug, ...ancestors] = [...slugs].reverse();
  if (!slug) return '/catalog';
  const pathname = `/catalog/category/${encodeURIComponent(slug)}`;
  const params = new URLSearchParams();
  for (const ancestor of ancestors.reverse())
    params.append('ancestor', ancestor);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

// A new category has its own attribute definitions, ancestry and cursors.
export function browseCategoryHref(
  slugs: string[],
  params: PageSearchParams,
  carryTechnicalFilters = false,
) {
  const path = categoryHref(slugs);
  const query = new URLSearchParams();
  for (const key of ['q', 'brandSlug', 'view', 'sort', 'pageSize']) {
    const value = firstValue(params, key);
    if (value) query.set(key, value);
  }
  // Preserve an independently selected scope, not the old technical filter's
  // forced exact-category scope. Category path/cursor/page must still reset.
  const include = firstValue(params, 'includeDescendants');
  const filters = valuesFor(params, 'filter');
  if (carryTechnicalFilters && slugs.length > 1 && filters.length) {
    query.set('carryFilters', include === 'false' ? 'exact' : 'tree');
    for (const filter of filters) query.append('filter', filter);
  }
  if (
    slugs.length &&
    !valuesFor(params, 'filter').length &&
    (include === 'true' || include === 'false')
  )
    query.set('includeDescendants', include);
  if (!query.size) return path;
  return path + (path.includes('?') ? '&' : '?') + query.toString();
}

export type ProductSort = NonNullable<
  NonNullable<
    operations['searchPublicCatalogProducts']['parameters']['query']
  >['sort']
>;

const productSorts: ProductSort[] = [
  'name_asc',
  'name_desc',
  'brand_asc',
  'part_number_asc',
];

function numberParam(
  value: string,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  if (!/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

export function productQueryFromSearchParams(
  params: PageSearchParams,
  overrides: Partial<PublicProductQuery> = {},
): PublicProductQuery {
  const requestedSort = firstValue(params, 'sort');
  const page = numberParam(firstValue(params, 'page'), 1, 1, 10_000);
  const pageSize = numberParam(firstValue(params, 'pageSize'), 24, 1, 100);
  const includeValue = firstValue(params, 'includeDescendants');
  const query: PublicProductQuery = {
    page,
    pageSize,
    sort: productSorts.includes(requestedSort as ProductSort)
      ? (requestedSort as ProductSort)
      : 'name_asc',
    ...(firstValue(params, 'categorySlug')
      ? { categorySlug: firstValue(params, 'categorySlug') }
      : {}),
    ...(firstValue(params, 'brandSlug')
      ? { brandSlug: firstValue(params, 'brandSlug') }
      : {}),
    ...(firstValue(params, 'q')
      ? { q: firstValue(params, 'q').slice(0, 128) }
      : {}),
    ...(includeValue === 'true' || includeValue === 'false'
      ? { includeDescendants: includeValue === 'true' }
      : {}),
    ...(valuesFor(params, 'filter').length
      ? { filter: valuesFor(params, 'filter') }
      : {}),
  };

  return { ...query, ...overrides };
}

export function productFiltersFromSearchParams(params: PageSearchParams) {
  return valuesFor(params, 'filter');
}

export function categoryAncestorsFromSearchParams(params: PageSearchParams) {
  return valuesFor(params, 'ancestor');
}

// Carry only ancestry resolved successfully by the current server render into
// subsequent links/forms for the same category. Never alter an explicit input,
// the current URL, its product query, or the canonical metadata.
export function categoryNavigationParams(
  params: PageSearchParams,
  targetSlug: string | undefined,
  resolvedPath: readonly string[],
): PageSearchParams {
  if (
    params.ancestor !== undefined ||
    !targetSlug ||
    resolvedPath.length < 2 ||
    resolvedPath.at(-1) !== targetSlug ||
    new Set(resolvedPath).size !== resolvedPath.length ||
    resolvedPath.some(
      (slug) =>
        typeof slug !== 'string' ||
        slug.length > 120 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug),
    )
  )
    return params;
  return { ...params, ancestor: resolvedPath.slice(0, -1) };
}

export function preserveQueryString(
  params: PageSearchParams,
  omit: string[] = [],
) {
  const query = new URLSearchParams();
  appendSearchParams(query, params, omit);
  return query.toString();
}

export function technicalFilterHref(
  action: string,
  preservedQuery: string,
  categorySlug: string,
  filters: string[],
) {
  const query = new URLSearchParams(preservedQuery);
  query.delete('filter');
  query.delete('page');
  query.delete('categoryCursor');
  query.set('categorySlug', categorySlug);
  query.set('includeDescendants', 'false');
  for (const filter of filters) query.append('filter', filter);
  return `${action}?${query.toString()}`;
}

export function safeProductQueryKeys() {
  return productQueryKeys;
}

const listingKeys = [...productQueryKeys, 'view', 'ancestor', 'categoryCursor'];

// Only copy catalog state. Never accept a URL as the return destination.
export function listingQuery(params: PageSearchParams) {
  const values = new URLSearchParams();
  for (const name of listingKeys) {
    for (const value of valuesFor(params, name)) values.append(name, value);
  }
  return values;
}

export function productLinkSuffix(pathname: string, params: PageSearchParams) {
  const values = listingQuery(params);
  const category = pathname.match(
    /^\/catalog\/category\/([a-z0-9]+(?:-[a-z0-9]+)*)$/,
  )?.[1];
  if (category) values.set('fromCategory', category);
  if (!values.size) return '';
  values.set('from', 'listing');
  return '?' + values.toString();
}

export function listingOrigin(params: PageSearchParams) {
  if (firstValue(params, 'from') !== 'listing') return undefined;
  const category = firstValue(params, 'fromCategory');
  const path =
    category.length <= 160 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(category)
      ? categoryHref([category])
      : '/catalog';
  const query = listingQuery(params);
  return {
    backHref:
      path + (query.size ? '?' + query.toString() : '') + '#products-heading',
    suffix: productLinkSuffix(path, params),
  };
}
