import { describe, expect, it } from 'vitest';
import {
  parseSelectionQuery,
  selectionFilterGroups,
  validateSelectionGroup,
} from './catalog-selection-query.js';

const url = '/v1/public/catalog/selection/facets';
const parsed = (
  query: unknown,
  kind: 'facets' | 'products' | 'attributes' = 'facets',
) => parseSelectionQuery(url, query, kind);

describe('public catalog selection query', () => {
  it('accepts a root brand-and-text search and canonicalizes requested facet order', () => {
    expect(parsed({ q: 'кабель', brandSlug: 'iek' })).toMatchObject({
      scope: 'subtree',
    });
    expect(
      parsed({ categorySlug: 'cable', facet: ['shielded', 'coil_length'] })
        .facet,
    ).toEqual(['coil_length', 'shielded']);
  });

  it.each([
    { q: 'ab\0cd' },
    { categorySlug: 'cable', filter: 'outdoor:eq:\0' },
    { categorySlug: ['a', 'b'] },
    { filter: 'outdoor:eq:true' },
    { scope: 'exact' },
    { includeDescendants: 'false' },
    { categorySlug: 'cable', facet: ['outdoor', 'outdoor'] },
    { categorySlug: 'cable', filter: ['outdoor:eq:true', 'outdoor:eq:true'] },
    {
      categorySlug: 'cable',
      facet: Array.from({ length: 25 }, (_, i) => 'attribute_' + i),
    },
  ])('rejects invalid input %j', (query) => {
    expect(() => parsed(query)).toThrow();
  });

  it('rejects oversized raw query text before reading catalog data', () => {
    expect(() =>
      parseSelectionQuery(url + '?q=' + 'a'.repeat(6145), { q: 'x' }, 'facets'),
    ).toThrow();
  });

  it('groups equality choices and accepts ordered decimal bounds without rounding', () => {
    const filters = [
      { code: 'curve', operator: 'eq', value: 'b' },
      { code: 'current', operator: 'gte', value: '-0.12345678901234568' },
      { code: 'current', operator: 'lte', value: '-0.12345678901234567' },
      { code: 'curve', operator: 'eq', value: 'c' },
    ];
    const grouped = selectionFilterGroups(filters);
    expect(grouped.get('curve')?.map(({ value }) => value)).toEqual(['b', 'c']);
    expect(() => validateSelectionGroup(grouped.get('current')!)).not.toThrow();
    expect(() =>
      validateSelectionGroup([
        { code: 'current', operator: 'gte', value: '-0.12345678901234567' },
        { code: 'current', operator: 'lte', value: '-0.12345678901234568' },
      ]),
    ).toThrow();
    expect(() =>
      validateSelectionGroup([
        { code: 'current', operator: 'eq', value: '6' },
        { code: 'current', operator: 'gte', value: '5' },
      ]),
    ).toThrow();
  });
});
