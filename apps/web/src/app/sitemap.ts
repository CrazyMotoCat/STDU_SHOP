import type { MetadataRoute } from 'next';
import { getPublicSeoConfig } from '../lib/seo';
import { listPublicCategories, searchPublicProducts } from '../lib/catalog/api';
import { collectCatalogSitemapPaths } from '../lib/catalog-sitemap';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { origin, indexingEnabled } = getPublicSeoConfig();
  if (!indexingEnabled || !origin) return [];
  const paths = await collectCatalogSitemapPaths({
    listPublicCategories,
    searchPublicProducts,
  });
  return ['/', '/catalog', '/panels', '/engineering', ...paths].map((path) => ({
    url: new URL(path, origin).href,
  }));
}
