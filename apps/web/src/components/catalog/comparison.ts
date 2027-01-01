import type { PublicAttribute, PublicProduct } from '../../lib/catalog/api';

export const comparisonStorageKey = 'stdu.catalog.comparison.v1';
export const limit = 4;
export function validItems(values: string[]) {
  return [
    ...new Set(
      values.filter(
        (s) => s.length <= 160 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s),
      ),
    ),
  ].slice(0, limit);
}

export function comparisonHref(items: string[], suffix: string) {
  const params = new URLSearchParams(suffix);
  for (const item of items) params.append('item', item);
  return '/catalog/compare?' + params.toString();
}

function identity(attribute: PublicAttribute) {
  return JSON.stringify([
    attribute.attributeCode,
    attribute.valueType,
    attribute.unitCode,
    attribute.unitLabel,
  ]);
}

export function comparisonRows(products: PublicProduct[]) {
  const labels = new Map<string, string>();
  const columns = products.map((product) => {
    const column = new Map<string, PublicAttribute>();
    for (const attribute of product.attributes) {
      if (!attribute.comparable) continue;
      const key = identity(attribute);
      labels.set(key, attribute.label);
      column.set(key, attribute);
    }
    return column;
  });
  return Array.from(labels, ([key, label]) => {
    const cells = columns.map((column) => column.get(key));
    const values = cells.map((cell) => {
      const value = cell?.value;
      return typeof value === 'object' ? value.code : value;
    });
    const known = values.filter((value) => value !== undefined);
    return {
      key,
      label,
      cells,
      incomplete: known.length !== cells.length,
      different: new Set(known).size > 1,
    };
  });
}
