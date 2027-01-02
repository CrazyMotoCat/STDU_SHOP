'use server';

import {
  countSelectionFacets,
  listSelectionAttributes,
  listPublicCatalogBrands,
  listPublicCategoryFilters,
} from '../../lib/catalog/api';
import type { BrandContext } from '../../lib/catalog/directories';

// Read-only UI transports. The API functions validate input, own the fixed
// internal origin/paths and use the exact bounded public query contract.
export async function loadMoreBrands(context: BrandContext, cursor?: string) {
  return listPublicCatalogBrands(context, cursor);
}
export async function loadMoreFilterDefinitions(
  categorySlug: string,
  cursor?: string,
) {
  return listPublicCategoryFilters(categorySlug, cursor);
}

export async function loadSelectionAttributes(
  categorySlug: string,
  cursor: string | undefined,
  includeDescendants: boolean,
) {
  return listSelectionAttributes(categorySlug, cursor, includeDescendants);
}
export async function loadSelectionFacetCounts(
  context: BrandContext,
  brandSlug: string | undefined,
  codes: string[],
) {
  return countSelectionFacets(context, brandSlug, codes);
}
