import type { components as selection } from '@stdu/catalog-client/selection-schema';
import { catalogTestSiteEnabled } from './test-site-config';
import {
  testSiteBrands,
  testSiteCategories,
  testSiteProduct,
  testSiteProducts,
} from './test-site';
import type { components, operations } from '@stdu/catalog-client/schema';
import {
  brandContextFromQuery,
  brandDirectoryParams,
  filterDirectoryParams,
  parseBrandPage,
  parseFilterPage,
  validBrandContext,
  validDirectoryCursor,
  validDirectorySlug,
  type BrandContext,
  type DirectoryPage,
  type FilterDefinition,
  type PublicBrand,
} from './directories';

type CategoryList = components['schemas']['PublicCatalogCategoryListResponse'];
type ProductList = components['schemas']['PublicCatalogProductListResponse'];
type ProductDetail = components['schemas']['PublicCatalogProductResponse'];
export type PublicCategory = components['schemas']['PublicCatalogCategory'];
export type PublicProductCard =
  components['schemas']['PublicCatalogProductCard'];
export type PublicProduct = components['schemas']['PublicCatalogProduct'];
export type PublicAttribute = components['schemas']['PublicAttributeValue'];
export type PublicProductQuery = NonNullable<
  operations['searchPublicCatalogProducts']['parameters']['query']
>;

export type ApiResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: 'not-found' | 'validation' | 'unavailable' | 'invalid-response';
    };

const apiBaseUrl = () =>
  (process.env.API_INTERNAL_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function readJson<T>(
  path: string,
  params?: URLSearchParams,
): Promise<ApiResult<T>> {
  const url = new URL(`${apiBaseUrl()}${path}`);
  if (params) url.search = params.toString();

  try {
    const response = await fetch(url, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });

    if (response.status === 404) return { ok: false, kind: 'not-found' };
    if (response.status === 400) return { ok: false, kind: 'validation' };
    if (!response.ok) return { ok: false, kind: 'unavailable' };

    const payload: unknown = await response.json();
    if (!isRecord(payload) || !('data' in payload))
      return { ok: false, kind: 'invalid-response' };

    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, kind: 'unavailable' };
  }
}

// M2 catalog directories are public reads, not staff endpoints. Keep the
// existing product read contract untouched and validate directory envelopes.
export async function listPublicCatalogBrands(
  context: BrandContext,
  cursor?: string,
): Promise<ApiResult<DirectoryPage<PublicBrand>>> {
  if (!validBrandContext(context) || !validDirectoryCursor(cursor))
    return { ok: false, kind: 'validation' };
  if (catalogTestSiteEnabled()) return testSiteBrands(context, cursor);
  const result = await readJson<unknown>(
    '/v1/public/catalog/brands',
    brandDirectoryParams(context, cursor),
  );
  if (!result.ok) return result;
  const parsed = parseBrandPage(result.data);
  return parsed
    ? { ok: true, data: parsed }
    : { ok: false, kind: 'invalid-response' };
}
export async function listPublicCategoryFilters(
  categorySlug: string,
  cursor?: string,
): Promise<ApiResult<DirectoryPage<FilterDefinition>>> {
  if (!validDirectorySlug(categorySlug) || !validDirectoryCursor(cursor))
    return { ok: false, kind: 'validation' };
  // Staging IEK fixtures deliberately do not model the public filter engine.
  if (catalogTestSiteEnabled()) return { ok: false, kind: 'validation' };
  const result = await readJson<unknown>(
    '/v1/public/catalog/categories/' +
      encodeURIComponent(categorySlug) +
      '/filters',
    filterDirectoryParams(cursor),
  );
  if (!result.ok) return result;
  const parsed = parseFilterPage(result.data);
  return parsed
    ? { ok: true, data: parsed }
    : { ok: false, kind: 'invalid-response' };
}

export function listPublicCategories(
  options: {
    parentSlug?: string;
    cursor?: string;
    pageSize?: number;
  } = {},
) {
  if (catalogTestSiteEnabled())
    return Promise.resolve(testSiteCategories(options));
  const params = new URLSearchParams();
  if (options.parentSlug) params.set('parentSlug', options.parentSlug);
  if (options.cursor) params.set('cursor', options.cursor);
  params.set('pageSize', String(options.pageSize ?? 24));
  return readJson<CategoryList>('/v1/public/catalog/categories', params);
}

export function searchPublicProducts(query: PublicProductQuery) {
  if (catalogTestSiteEnabled()) return Promise.resolve(testSiteProducts(query));
  const params = new URLSearchParams();
  if (query.categorySlug) params.set('categorySlug', query.categorySlug);
  if (query.includeDescendants !== undefined)
    params.set('includeDescendants', String(query.includeDescendants));
  if (query.brandSlug) params.set('brandSlug', query.brandSlug);
  if (query.q) params.set('q', query.q);
  for (const filter of query.filter ?? []) params.append('filter', filter);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined)
    params.set('pageSize', String(query.pageSize));
  if (query.sort) params.set('sort', query.sort);
  return readJson<ProductList>('/v1/public/catalog/products', params);
}

function selectionParams(query: BrandContext, brandSlug?: string) {
  const params = brandDirectoryParams(query);
  params.delete('pageSize');
  params.delete('includeDescendants');
  params.set('scope', query.includeDescendants === false ? 'exact' : 'subtree');
  if (brandSlug) params.set('brandSlug', brandSlug);
  return params;
}

export function searchSelectionProducts(query: PublicProductQuery) {
  const params = selectionParams(brandContextFromQuery(query), query.brandSlug);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined)
    params.set('pageSize', String(query.pageSize));
  if (query.sort) params.set('sort', query.sort);
  return readJson<ProductList>('/v1/public/catalog/selection/products', params);
}

export async function listSelectionAttributes(
  categorySlug: string,
  cursor?: string,
  includeDescendants = true,
): Promise<ApiResult<DirectoryPage<FilterDefinition>>> {
  if (
    !validDirectorySlug(categorySlug) ||
    !validDirectoryCursor(cursor) ||
    typeof includeDescendants !== 'boolean'
  )
    return { ok: false, kind: 'validation' };
  const params = filterDirectoryParams(cursor);
  params.set('categorySlug', categorySlug);
  params.set('scope', includeDescendants ? 'subtree' : 'exact');
  const result = await readJson<unknown>(
    '/v1/public/catalog/selection/attributes',
    params,
  );
  if (!result.ok) return result;
  const parsed = parseFilterPage(result.data);
  return parsed
    ? { ok: true, data: parsed }
    : { ok: false, kind: 'invalid-response' };
}

type SelectionResponse = selection['schemas']['CatalogSelectionFacetsResponse'];
type Choice = { value: string; count: number };
export type SelectionCounts = {
  total: number;
  brands: SelectionResponse['data']['brands'];
  facets: Record<string, Choice[] | null>;
};

export async function countSelectionFacets(
  context: unknown,
  brandSlug: unknown,
  codes: unknown,
): Promise<SelectionCounts | null> {
  if (
    !validBrandContext(context) ||
    (brandSlug !== undefined && !validDirectorySlug(brandSlug)) ||
    !Array.isArray(codes) ||
    codes.length > 24 ||
    new Set(codes).size !== codes.length ||
    !codes.every(
      (code) => typeof code === 'string' && /^[a-z][a-z0-9_]{1,79}$/.test(code),
    )
  )
    return null;
  const params = selectionParams(context, brandSlug);
  for (const code of codes as string[]) params.append('facet', code);
  if (params.toString().length > 6144) return null;
  const result = await readJson<{ data: unknown }>(
    '/v1/public/catalog/selection/facets',
    params,
  );
  const data = result.ok ? result.data.data : null;
  const count = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const brand = (
    value: unknown,
  ): value is SelectionResponse['data']['brands']['values'][number] =>
    isRecord(value) &&
    validDirectorySlug(value.slug) &&
    typeof value.name === 'string' &&
    count(value.count);
  const choices = (value: unknown): value is Choice[] =>
    Array.isArray(value) &&
    value.length <= 200 &&
    value.every(
      (choice) =>
        isRecord(choice) &&
        typeof choice.value === 'string' &&
        count(choice.count) &&
        choice.count > 0,
    );
  if (
    !isRecord(data) ||
    !count(data.total) ||
    !isRecord(data.brands) ||
    (data.brands.status !== 'complete' && data.brands.status !== 'limited') ||
    !Array.isArray(data.brands.values) ||
    data.brands.values.length > 200 ||
    !data.brands.values.every(brand) ||
    (data.brands.selected !== null && !brand(data.brands.selected)) ||
    !Array.isArray(data.facets) ||
    data.facets.length !== codes.length
  )
    return null;
  const facets: SelectionCounts['facets'] = {};
  for (const facet of data.facets) {
    if (
      !isRecord(facet) ||
      typeof facet.code !== 'string' ||
      !codes.includes(facet.code) ||
      Object.hasOwn(facets, facet.code) ||
      !choices(facet.values)
    )
      return null;
    if (facet.status === 'complete') facets[facet.code] = facet.values;
    else if (
      (facet.status === 'limit_exceeded' || facet.status === 'unsupported') &&
      !facet.values.length
    )
      facets[facet.code] = null;
    else return null;
  }
  return {
    total: data.total,
    brands: {
      status: data.brands.status,
      values: data.brands.values,
      selected: data.brands.selected,
    },
    facets,
  };
}

export function getPublicProduct(slug: string) {
  if (catalogTestSiteEnabled()) return Promise.resolve(testSiteProduct(slug));
  return readJson<ProductDetail>(
    `/v1/public/catalog/products/${encodeURIComponent(slug)}`,
  );
}

export type CategoryPathResult =
  | { ok: true; path: PublicCategory[] }
  | { ok: false; kind: 'not-found' | 'unavailable' | 'invalid-response' };

type DirectChildResult =
  | ApiResult<PublicCategory>
  | { ok: false; kind: 'not-found'; completeChildren: PublicCategory[] };

async function findDirectChild(
  parentSlug: string | undefined,
  targetSlug: string,
  collectCompletedScan = false,
): Promise<DirectChildResult> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  const children: PublicCategory[] | undefined = collectCompletedScan
    ? []
    : undefined;

  do {
    const page = await listPublicCategories({
      parentSlug,
      cursor,
      pageSize: 100,
    });
    if (!page.ok) return page;
    const match = page.data.data.find(
      (category) => category.slug === targetSlug,
    );
    if (match) return { ok: true, data: match };
    children?.push(...page.data.data);
    cursor = page.data.meta.nextCursor ?? undefined;
    if (cursor && seen.has(cursor))
      return { ok: false, kind: 'invalid-response' };
    if (cursor) seen.add(cursor);
  } while (cursor);

  // Only successful exhaustion proves that every root page was observed.
  // An upstream 404 or cursor/error response is not a complete scan.
  return children
    ? { ok: false, kind: 'not-found', completeChildren: children }
    : { ok: false, kind: 'not-found' };
}

function categoryPathError(
  result: Exclude<ApiResult<unknown>, { ok: true }>,
): CategoryPathResult {
  if (result.kind === 'not-found' || result.kind === 'unavailable')
    return { ok: false, kind: result.kind };
  return { ok: false, kind: 'invalid-response' };
}

async function allDirectChildren(
  parentSlug?: string,
): Promise<ApiResult<PublicCategory[]>> {
  const categories: PublicCategory[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await listPublicCategories({
      parentSlug,
      cursor,
      pageSize: 100,
    });
    if (!page.ok) return page;
    categories.push(...page.data.data);
    cursor = page.data.meta.nextCursor ?? undefined;
    if (cursor && seen.has(cursor))
      return { ok: false, kind: 'invalid-response' };
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { ok: true, data: categories };
}

async function findAnyCategoryPath(
  targetSlug: string,
  completeRootScan?: PublicCategory[],
): Promise<CategoryPathResult> {
  const roots: ApiResult<PublicCategory[]> =
    completeRootScan === undefined
      ? await allDirectChildren()
      : { ok: true, data: completeRootScan };
  if (!roots.ok) return categoryPathError(roots);
  const queue = roots.data.map((category) => ({ path: [category] }));
  const visited = new Set(roots.data.map((category) => category.slug));

  for (let index = 0; index < queue.length; index += 1) {
    const entry = queue[index];
    if (!entry) continue;
    const parent = entry.path.at(-1);
    if (!parent) continue;

    const children = await allDirectChildren(parent.slug);
    if (!children.ok) {
      if (children.kind === 'not-found') continue;
      return categoryPathError(children);
    }
    for (const child of children.data) {
      if (child.slug === targetSlug)
        return { ok: true, path: [...entry.path, child] };
      if (!visited.has(child.slug)) {
        visited.add(child.slug);
        queue.push({ path: [...entry.path, child] });
      }
    }
  }

  return { ok: false, kind: 'not-found' };
}

export async function resolveCategoryPath(
  ancestors: string[],
  targetSlug: string,
): Promise<CategoryPathResult> {
  if (ancestors.length === 0) {
    const root = await findDirectChild(undefined, targetSlug, true);
    if (root.ok) return { ok: true, path: [root.data] };
    if (root.kind !== 'not-found') return categoryPathError(root);
    // Canonical nested slugs already paid for the complete root scan. Reuse
    // it only within this lookup; preserve the previous fresh fallback if
    // an upstream 404 interrupted the scan instead of exhausting it.
    return findAnyCategoryPath(
      targetSlug,
      'completeChildren' in root ? root.completeChildren : undefined,
    );
  }

  const path: PublicCategory[] = [];
  let parentSlug: string | undefined;
  for (const slug of [...ancestors, targetSlug]) {
    const category = await findDirectChild(parentSlug, slug);
    if (!category.ok) return categoryPathError(category);
    path.push(category.data);
    parentSlug = category.data.slug;
  }
  return { ok: true, path };
}

export function formatAttributeValue(attribute: PublicAttribute): string {
  let value: string;
  if (typeof attribute.value === 'string') value = attribute.value;
  else if (typeof attribute.value === 'number') value = String(attribute.value);
  else if (typeof attribute.value === 'boolean')
    value = attribute.value ? 'Да' : 'Нет';
  else value = attribute.value.label;

  const unit = attribute.unitLabel?.trim() || attribute.unitCode?.trim();
  if (!value.trim()) return 'Не указано';
  return unit ? `${value} ${unit}` : value;
}
