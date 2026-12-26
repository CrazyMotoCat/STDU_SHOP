import type { listPublicCategories, searchPublicProducts } from './catalog/api';

const PAGE_SIZE = 100;
const MAX_REQUESTS = 250;
const MAX_DURATION_MS = 15_000;

type CatalogReader = {
  listPublicCategories: typeof listPublicCategories;
  searchPublicProducts: typeof searchPublicProducts;
};

function validSlug(slug: unknown, maxLength: number): slug is string {
  return (
    typeof slug === 'string' &&
    slug.length <= maxLength &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
  );
}

// Each section has its own request/time budget. Include only URLs actually
// returned by the public API; never guess descendants or reuse a stale list.
async function categoryPaths(read: CatalogReader['listPublicCategories']) {
  const paths = new Set<string>();
  const parents: Array<string | undefined> = [undefined];
  const deadline = Date.now() + MAX_DURATION_MS;
  let requests = 0;
  for (const parentSlug of parents) {
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    do {
      if (requests >= MAX_REQUESTS || Date.now() >= deadline) return [...paths];
      requests += 1;
      const result = await read({ parentSlug, cursor, pageSize: PAGE_SIZE });
      if (!result.ok || !Array.isArray(result.data.data)) return [...paths];
      for (const category of result.data.data.slice(0, PAGE_SIZE)) {
        if (!validSlug(category?.slug, 120)) continue;
        const path = '/catalog/category/' + category.slug;
        if (paths.has(path)) continue;
        paths.add(path);
        parents.push(category.slug);
      }
      const next = result.data.meta?.nextCursor;
      if (next === null) break;
      if (
        typeof next !== 'string' ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(next) ||
        seenCursors.has(next)
      )
        return [...paths];
      seenCursors.add(next);
      cursor = next;
    } while (cursor);
  }
  return [...paths];
}

async function productPaths(read: CatalogReader['searchPublicProducts']) {
  const paths = new Set<string>();
  const deadline = Date.now() + MAX_DURATION_MS;
  for (let page = 1; page <= MAX_REQUESTS && Date.now() < deadline; page += 1) {
    const result = await read({ page, pageSize: PAGE_SIZE, sort: 'name_asc' });
    if (!result.ok || !Array.isArray(result.data.data)) break;
    const meta = result.data.meta;
    if (
      meta?.page !== page ||
      meta.pageSize !== PAGE_SIZE ||
      !Number.isSafeInteger(meta.totalPages) ||
      meta.totalPages < 0
    )
      break;
    for (const product of result.data.data.slice(0, PAGE_SIZE)) {
      if (validSlug(product?.slug, 160))
        paths.add('/catalog/product/' + product.slug);
    }
    if (page >= meta.totalPages || result.data.data.length === 0) break;
  }
  return [...paths];
}

export async function collectCatalogSitemapPaths(reader: CatalogReader) {
  const [categories, products] = await Promise.all([
    categoryPaths(reader.listPublicCategories),
    productPaths(reader.searchPublicProducts),
  ]);
  // A single sitemap may have at most 50,000 entries including static URLs.
  return [...categories, ...products].slice(0, 49_996);
}
