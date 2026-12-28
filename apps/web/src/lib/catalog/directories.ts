// Read-side types are shared with public catalog OpenAPI 1.1.0.
import type { components, operations } from '@stdu/catalog-client/schema';
import type { PublicProductQuery } from './api';

export type PublicBrand = components['schemas']['PublicBrand'];
export type FilterDefinition =
  components['schemas']['PublicCatalogCategoryFilter'];
export type FilterValueType = FilterDefinition['valueType'];
export type FilterOperator = FilterDefinition['operators'][number];
export type DirectoryPage<T> = {
  data: T[];
  meta: components['schemas']['PublicCatalogDirectoryCursorPageMeta'];
};
export type BrandContext = Pick<
  NonNullable<operations['listPublicCatalogBrands']['parameters']['query']>,
  'q' | 'categorySlug' | 'includeDescendants' | 'filter'
>;

export const brandDirectorySize = 24;
export const filterDirectorySize = 10;
const operatorSet: Record<FilterValueType, readonly FilterOperator[]> = {
  TEXT: ['eq', 'contains'],
  DECIMAL: ['eq', 'gte', 'lte'],
  INTEGER: ['eq', 'gte', 'lte'],
  BOOLEAN: ['eq'],
  ENUM: ['eq'],
};
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function str(value: unknown, max: number): value is string {
  return typeof value === 'string' && Array.from(value).length <= max;
}
export function validDirectorySlug(value: unknown): value is string {
  return str(value, 120) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}
export function validDirectoryCursor(
  value: unknown,
): value is string | undefined {
  return (
    value === undefined || (str(value, 256) && /^[A-Za-z0-9_-]+$/.test(value))
  );
}
// Server Action requests are untrusted. Never accept a URL, header, extra query
// field, caller-supplied pageSize, or a context larger than the public contract.
export function validBrandContext(value: unknown): value is BrandContext {
  if (
    !record(value) ||
    Object.keys(value).some(
      (key) =>
        !['q', 'categorySlug', 'includeDescendants', 'filter'].includes(key),
    )
  )
    return false;
  return (
    (value.q === undefined || str(value.q, 128)) &&
    (value.categorySlug === undefined ||
      validDirectorySlug(value.categorySlug)) &&
    (value.includeDescendants === undefined ||
      typeof value.includeDescendants === 'boolean') &&
    (value.filter === undefined ||
      (Array.isArray(value.filter) &&
        value.filter.length <= 40 &&
        value.filter.every((f) => str(f, 240))))
  );
}
export function brandContextFromQuery(query: PublicProductQuery): BrandContext {
  const { q, categorySlug, includeDescendants, filter } = query;
  return {
    ...(q !== undefined ? { q } : {}),
    ...(categorySlug !== undefined ? { categorySlug } : {}),
    ...(includeDescendants !== undefined ? { includeDescendants } : {}),
    ...(filter !== undefined ? { filter } : {}),
  };
}
export function brandDirectoryParams(context: BrandContext, cursor?: string) {
  const params = new URLSearchParams({ pageSize: String(brandDirectorySize) });
  if (context.q !== undefined) params.set('q', context.q);
  if (context.categorySlug !== undefined)
    params.set('categorySlug', context.categorySlug);
  if (context.includeDescendants !== undefined)
    params.set('includeDescendants', String(context.includeDescendants));
  for (const filter of context.filter ?? []) params.append('filter', filter);
  if (cursor) params.set('cursor', cursor);
  return params;
}
export function filterDirectoryParams(cursor?: string) {
  const params = new URLSearchParams({ pageSize: String(filterDirectorySize) });
  if (cursor) params.set('cursor', cursor);
  return params;
}
function isBrand(value: unknown): value is PublicBrand {
  return (
    record(value) &&
    validDirectorySlug(value.slug) &&
    str(value.name, 160) &&
    value.name.length > 0
  );
}
function isOption(value: unknown): value is { code: string; label: string } {
  return (
    record(value) &&
    str(value.code, 80) &&
    /^[a-z][a-z0-9_-]{0,79}$/.test(value.code) &&
    str(value.label, 160) &&
    value.label.length > 0
  );
}
function isFilter(value: unknown): value is FilterDefinition {
  if (
    !record(value) ||
    !str(value.code, 80) ||
    !/^[a-z][a-z0-9_]{1,79}$/.test(value.code) ||
    !str(value.label, 160) ||
    value.label.length === 0 ||
    typeof value.valueType !== 'string' ||
    !Object.hasOwn(operatorSet, value.valueType) ||
    (value.unitCode !== null && !str(value.unitCode, 32)) ||
    (value.unitLabel !== null && !str(value.unitLabel, 48)) ||
    !Array.isArray(value.operators)
  )
    return false;
  const expected = operatorSet[value.valueType as FilterValueType];
  if (
    value.operators.length !== expected.length ||
    !expected.every(
      (op, index) =>
        Array.isArray(value.operators) && value.operators[index] === op,
    )
  )
    return false;
  return value.valueType === 'ENUM'
    ? Array.isArray(value.enumOptions) &&
        value.enumOptions.length >= 1 &&
        value.enumOptions.length <= 200 &&
        value.enumOptions.every(isOption) &&
        new Set(value.enumOptions.map((option) => option.code)).size ===
          value.enumOptions.length
    : value.enumOptions === undefined;
}
function parsePage<T>(
  value: unknown,
  max: number,
  item: (entry: unknown) => entry is T,
  key: (entry: T) => string,
): DirectoryPage<T> | undefined {
  if (
    !record(value) ||
    !Array.isArray(value.data) ||
    !value.data.every(item) ||
    !record(value.meta) ||
    typeof value.meta.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value.meta.requestId,
    ) ||
    !Number.isInteger(value.meta.pageSize) ||
    Number(value.meta.pageSize) < 1 ||
    Number(value.meta.pageSize) > max ||
    value.data.length > Number(value.meta.pageSize) ||
    !('nextCursor' in value.meta) ||
    (value.meta.nextCursor !== null &&
      (value.meta.nextCursor === undefined ||
        !validDirectoryCursor(value.meta.nextCursor))) ||
    new Set(value.data.map(key)).size !== value.data.length
  )
    return undefined;
  return {
    data: value.data,
    meta: {
      requestId: value.meta.requestId,
      pageSize: Number(value.meta.pageSize),
      nextCursor: value.meta.nextCursor as string | null,
    },
  };
}
export function parseBrandPage(
  value: unknown,
): DirectoryPage<PublicBrand> | undefined {
  const page = parsePage(
    value,
    brandDirectorySize,
    isBrand,
    (entry) => entry.slug,
  );
  return (
    page && {
      ...page,
      data: page.data.map(({ slug, name }) => ({ slug, name })),
    }
  );
}
export function parseFilterPage(
  value: unknown,
): DirectoryPage<FilterDefinition> | undefined {
  const page = parsePage(
    value,
    filterDirectorySize,
    isFilter,
    (entry) => entry.code,
  );
  return (
    page && {
      ...page,
      data: page.data.map(
        ({
          code,
          label,
          valueType,
          unitCode,
          unitLabel,
          operators,
          enumOptions,
        }) => ({
          code,
          label,
          valueType,
          unitCode,
          unitLabel,
          operators,
          ...(enumOptions !== undefined
            ? {
                enumOptions: enumOptions.map((option) => ({
                  code: option.code,
                  label: option.label,
                })),
              }
            : {}),
        }),
      ),
    }
  );
}
