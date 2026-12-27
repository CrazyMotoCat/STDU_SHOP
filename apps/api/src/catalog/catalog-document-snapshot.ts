import { StaffError } from '../identity/errors.js';

// V2 wire uses generic canonical UUID, unlike the historical V1 v4 parser.
// A valid-form absent object must reach the authoritative database lookup.
export function v2CatalogUuid(value: string, field: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new StaffError('VALIDATION_ERROR', [{ field, code: 'INVALID_UUID' }]);
  return value.toLowerCase();
}

type Reference = { id: string; name: string; slug: string; state: string };
type Definition = {
  id: string;
  categoryId: string;
  code: string;
  label: string;
  valueType: string;
  unitCode: string | null;
  unitLabel: string | null;
  filterable: boolean;
  searchable: boolean;
  comparable: boolean;
  state: string;
  enumOptions: { code: string; label: string }[] | null;
};
type Value = {
  attributeDefinitionId: string;
  categoryId: string;
  valueType: string;
  codeSnapshot: string;
  labelSnapshot: string;
  unitCodeSnapshot: string | null;
  unitLabelSnapshot: string | null;
  filterableSnapshot: boolean;
  searchableSnapshot: boolean;
  comparableSnapshot: boolean;
  enumCodeValue: string | null;
  enumLabelSnapshot: string | null;
};
export type V2LegacySnapshot = {
  brandId: string | null;
  categoryId: string;
  brandNameSnapshot: string | null;
  brandSlugSnapshot: string | null;
  categoryNameSnapshot: string;
  categorySlugSnapshot: string;
  attributeValues: Value[];
};
/** The V2-only editor cannot silently re-snapshot V1 technical content. Old
 * SQL guards demand current active definitions and relation targets on a new
 * revision. Reject a changed-set save if an authorized V1 refresh is needed.
 * Equal-set no-op is evaluated before this check; V1 writer remains untouched. */
export function assertV2LegacySnapshotCurrent(
  base: V2LegacySnapshot,
  refs: {
    brand: Reference | null;
    category: Reference | null;
    attributes: Definition[];
  },
  relationsCurrent: boolean,
) {
  const notReady = () => {
    throw new StaffError('PUBLICATION_NOT_READY');
  };
  if (
    !relationsCurrent ||
    !refs.category ||
    refs.category.state !== 'ACTIVE' ||
    refs.category.id !== base.categoryId ||
    refs.category.name !== base.categoryNameSnapshot ||
    refs.category.slug !== base.categorySlugSnapshot
  )
    notReady();
  if (base.brandId === null) {
    if (
      base.brandNameSnapshot !== null ||
      base.brandSlugSnapshot !== null ||
      refs.brand !== null
    )
      notReady();
  } else if (
    !refs.brand ||
    refs.brand.state !== 'ACTIVE' ||
    refs.brand.id !== base.brandId ||
    refs.brand.name !== base.brandNameSnapshot ||
    refs.brand.slug !== base.brandSlugSnapshot
  )
    notReady();
  const byId = new Map(refs.attributes.map((d) => [d.id, d]));
  for (const snapshot of base.attributeValues) {
    const d = byId.get(snapshot.attributeDefinitionId);
    if (
      !d ||
      d.state !== 'ACTIVE' ||
      d.categoryId !== base.categoryId ||
      d.categoryId !== snapshot.categoryId ||
      d.valueType !== snapshot.valueType ||
      d.code !== snapshot.codeSnapshot ||
      d.label !== snapshot.labelSnapshot ||
      d.unitCode !== snapshot.unitCodeSnapshot ||
      d.unitLabel !== snapshot.unitLabelSnapshot ||
      d.filterable !== snapshot.filterableSnapshot ||
      d.searchable !== snapshot.searchableSnapshot ||
      d.comparable !== snapshot.comparableSnapshot
    )
      notReady();
    if (
      snapshot.valueType === 'ENUM' &&
      !d?.enumOptions?.some(
        (option) =>
          option.code === snapshot.enumCodeValue &&
          option.label === snapshot.enumLabelSnapshot,
      )
    )
      notReady();
  }
}
