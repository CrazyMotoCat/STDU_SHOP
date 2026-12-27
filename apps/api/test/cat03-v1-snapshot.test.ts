import { describe, expect, it } from 'vitest';
import {
  assertV2LegacySnapshotCurrent,
  v2CatalogUuid,
  type V2LegacySnapshot,
} from '../src/catalog/catalog-document-snapshot.js';
import { StaffError } from '../src/identity/errors.js';
function fixture() {
  const base: V2LegacySnapshot = {
    brandId: 'brand',
    categoryId: 'category',
    brandNameSnapshot: 'Old Brand',
    brandSlugSnapshot: 'brand',
    categoryNameSnapshot: 'Old Category',
    categorySlugSnapshot: 'category',
    attributeValues: [
      {
        attributeDefinitionId: 'enum',
        categoryId: 'category',
        valueType: 'ENUM',
        codeSnapshot: 'rating',
        labelSnapshot: 'Rating',
        unitCodeSnapshot: null,
        unitLabelSnapshot: null,
        filterableSnapshot: true,
        searchableSnapshot: false,
        comparableSnapshot: true,
        enumCodeValue: 'a',
        enumLabelSnapshot: 'A',
      },
    ],
  };
  const refs = {
    brand: { id: 'brand', name: 'Old Brand', slug: 'brand', state: 'ACTIVE' },
    category: {
      id: 'category',
      name: 'Old Category',
      slug: 'category',
      state: 'ACTIVE',
    },
    attributes: [
      {
        id: 'enum',
        categoryId: 'category',
        code: 'rating',
        label: 'Rating',
        valueType: 'ENUM',
        unitCode: null,
        unitLabel: null,
        filterable: true,
        searchable: false,
        comparable: true,
        state: 'ACTIVE',
        enumOptions: [{ code: 'a', label: 'A' }],
      },
    ],
  };
  return { base, refs };
}
function notReady(run: () => void) {
  try {
    run();
    throw new Error('unexpected changed V1 snapshot');
  } catch (error) {
    expect(error).toBeInstanceOf(StaffError);
    expect((error as StaffError).getStatus()).toBe(409);
    expect((error as StaffError).code).toBe('PUBLICATION_NOT_READY');
  }
}
describe('CAT-03 V2-only draft changed-set exact V1 snapshot guard', () => {
  it('allows unchanged exact current references/relations without requiring V1 permission', () => {
    const { base, refs } = fixture();
    expect(() => assertV2LegacySnapshotCurrent(base, refs, true)).not.toThrow();
  });
  for (const field of ['name', 'slug', 'state', 'id'] as const) {
    it(`rejects category ${field} drift`, () => {
      const { base, refs } = fixture();
      refs.category[field] = 'changed';
      notReady(() => assertV2LegacySnapshotCurrent(base, refs, true));
    });
    it(`rejects brand ${field} drift`, () => {
      const { base, refs } = fixture();
      refs.brand[field] = 'changed';
      notReady(() => assertV2LegacySnapshotCurrent(base, refs, true));
    });
  }
  for (const field of [
    'categoryId',
    'code',
    'label',
    'valueType',
    'state',
  ] as const)
    it(`rejects attribute ${field} drift`, () => {
      const { base, refs } = fixture();
      refs.attributes[0]![field] = 'changed';
      notReady(() => assertV2LegacySnapshotCurrent(base, refs, true));
    });
  for (const flag of ['filterable', 'searchable', 'comparable'] as const)
    it(`rejects attribute ${flag} drift`, () => {
      const { base, refs } = fixture();
      refs.attributes[0]![flag] = !refs.attributes[0]![flag];
      notReady(() => assertV2LegacySnapshotCurrent(base, refs, true));
    });
  it('rejects unit code/label or enum label drift, missing definition and stale relation without mutation', () => {
    const { base, refs } = fixture();
    const definition = refs.attributes[0]!;
    notReady(() =>
      assertV2LegacySnapshotCurrent(
        base,
        {
          ...refs,
          attributes: [{ ...definition, unitCode: 'V', unitLabel: 'Volt' }],
        },
        true,
      ),
    );
    notReady(() =>
      assertV2LegacySnapshotCurrent(
        base,
        {
          ...refs,
          attributes: [
            { ...definition, enumOptions: [{ code: 'a', label: 'B' }] },
          ],
        },
        true,
      ),
    );
    notReady(() =>
      assertV2LegacySnapshotCurrent(base, { ...refs, attributes: [] }, true),
    );
    notReady(() => assertV2LegacySnapshotCurrent(base, refs, false));
  });
  it('matches generic V2 UUID parser without changing legacy v4 parser', () => {
    expect(
      v2CatalogUuid('CA730003-AAAA-1000-8000-000000000001', 'productId'),
    ).toBe('ca730003-aaaa-1000-8000-000000000001');
    expect(
      v2CatalogUuid('00000000-0000-0000-0000-000000000000', 'baseRevisionId'),
    ).toBe('00000000-0000-0000-0000-000000000000');
    try {
      v2CatalogUuid('malformed', 'productId');
      throw new Error('unexpected acceptance');
    } catch (error) {
      expect(error).toBeInstanceOf(StaffError);
      expect((error as StaffError).getStatus()).toBe(400);
    }
  });
});
