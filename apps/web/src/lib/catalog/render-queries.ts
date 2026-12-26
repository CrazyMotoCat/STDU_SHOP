import { cache } from 'react';
import { getPublicProduct, resolveCategoryPath } from './api';

// React's server-render cache is scoped to the current request. The public API
// still uses no-store; later requests must see publication and archive changes.
export const getProductForRender = cache(getPublicProduct);

const categoryPathForRender = cache((slug: string, ...ancestors: string[]) =>
  resolveCategoryPath(ancestors, slug),
);

export function getCategoryPathForRender(ancestors: string[], slug: string) {
  // Primitive arguments allow independently parsed ancestor arrays to share
  // a result without merging different category paths or reusing old data.
  return categoryPathForRender(slug, ...ancestors);
}
