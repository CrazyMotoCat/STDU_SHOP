import type { PublicAttribute, PublicProduct } from '../../lib/catalog/api';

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

export function comparisonHref(items: string[]) {
  const params = new URLSearchParams();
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
    return { key, label, cells, different: new Set(values).size > 1 };
  });
}
