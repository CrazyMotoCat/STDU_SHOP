import { StaffError } from '../identity/errors.js';
import { Prisma } from '../generated/prisma/client.js';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CODE = /^[a-z][a-z0-9_]{1,79}$/;
type Condition = { code: string; operator: string; value: string };

function invalid(field: string, code: string): never {
  throw new StaffError('VALIDATION_ERROR', [{ field, code }]);
}

export function parseSelectionQuery(
  url: string,
  value: unknown,
  kind: 'products' | 'facets' | 'attributes',
) {
  const offset = url.indexOf('?');
  if (offset >= 0 && Buffer.byteLength(url.slice(offset + 1)) > 6144)
    invalid('query', 'OUT_OF_RANGE');
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid('query', 'INVALID_FILTER');
  const raw = value as Record<string, unknown>;
  const fields = {
    products: ['q', 'brandSlug', 'filter', 'page', 'pageSize', 'sort'],
    facets: ['q', 'brandSlug', 'filter', 'facet'],
    attributes: ['cursor', 'pageSize'],
  };
  const allowed = new Set(['categorySlug', 'scope', ...fields[kind]]);
  const scalar: Record<string, string> = {};
  const repeated: { facet?: string[]; filter?: string[] } = {};
  for (const [field, input] of Object.entries(raw)) {
    if (!allowed.has(field)) invalid(field, 'UNKNOWN_FIELD');
    if (field === 'filter' || field === 'facet') {
      const list = Array.isArray(input) ? input : [input];
      if (list.length < 1 || list.length > (field === 'filter' ? 40 : 24))
        invalid(field, 'OUT_OF_RANGE');
      if (
        !list.every(
          (item): item is string =>
            typeof item === 'string' && !item.includes('\0'),
        )
      )
        invalid(field, 'INVALID_FILTER');
      if (new Set(list).size !== list.length)
        invalid(field, 'DUPLICATE_FILTER');
      if (field === 'facet' && list.some((item) => !CODE.test(item)))
        invalid(field, 'INVALID_FILTER');
      repeated[field] = field === 'facet' ? [...list].sort() : list;
    } else {
      if (typeof input !== 'string' || input.includes('\0'))
        invalid(field, 'INVALID_FILTER');
      scalar[field] = input;
    }
  }
  const scope = scalar.scope ?? 'subtree';
  if (scope !== 'exact' && scope !== 'subtree')
    invalid('scope', 'INVALID_ENUM');
  for (const field of ['categorySlug', 'brandSlug']) {
    const slug = scalar[field];
    if (slug !== undefined && (slug.length > 120 || !SLUG.test(slug)))
      invalid(field, 'INVALID_SLUG');
  }
  if (
    !scalar.categorySlug &&
    (kind === 'attributes' ||
      scope === 'exact' ||
      repeated.filter ||
      repeated.facet)
  )
    invalid('categorySlug', 'INCOMPATIBLE_CATEGORY_SCOPE');
  return {
    ...scalar,
    ...repeated,
    scope,
    categorySlug: scalar.categorySlug,
    cursor: scalar.cursor,
    pageSize: scalar.pageSize,
  };
}

export function selectionFilterGroups(filters: Condition[]) {
  const groups = new Map<string, Condition[]>();
  for (const filter of filters) {
    const group = groups.get(filter.code);
    if (group) group.push(filter);
    else groups.set(filter.code, [filter]);
  }
  return groups;
}

// Call only after validating each individual operand and operator.
export function validateSelectionGroup(group: Condition[]) {
  if (group.length < 2) return;
  if (group.every(({ operator }) => operator === 'eq')) return;
  const lower = group.find(({ operator }) => operator === 'gte');
  const upper = group.find(({ operator }) => operator === 'lte');
  if (group.length !== 2 || !lower || !upper)
    invalid('filter', 'INCOMPATIBLE_OPERATORS');
  if (new Prisma.Decimal(lower.value).gt(upper.value))
    invalid('filter', 'INVALID_RANGE');
}
