import assert from 'node:assert/strict';
import { collectCatalogSitemapPaths } from '../../../../apps/web/src/lib/catalog-sitemap.ts';

// Invoke the real path collector, not the public indexing switch. No HTTP
// endpoint is exposed here, nothing is submitted, and the fixture is loopback-only.
const [api, category, prefix] = process.argv.slice(2);
const url = new URL(api);
assert.equal(url.protocol, 'http:');
assert.equal(url.hostname, '127.0.0.1');
assert.ok(
  Number(url.port) > 1024 &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname === '/',
);
assert.match(category, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
assert.match(prefix, /^m2-scale-[a-z0-9]{6,24}$/);
const reads = { categories: 0, products: 0 };
async function read(endpoint, params) {
  const request = new URL('/v1/public/catalog/' + endpoint, api);
  for (const [k, v] of Object.entries(params))
    if (v !== undefined) request.searchParams.set(k, String(v));
  const result = await fetch(request, {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(result.status, 200, endpoint + ' status');
  reads[endpoint]++;
  return { ok: true, data: await result.json() };
}
const paths = await collectCatalogSitemapPaths({
  listPublicCategories: (params) => read('categories', params),
  searchPublicProducts: (params) => read('products', params),
});
const stem = '/catalog/product/' + prefix + '-';
const expected = Array.from(
  { length: 125 },
  (_, i) => stem + String(i + 1).padStart(3, '0'),
);
assert.deepEqual(
  paths.filter((path) => path.startsWith(stem)).sort(),
  expected,
);
assert.ok(paths.includes('/catalog/category/' + category));
assert.ok(!paths.includes(stem + 'draft') && !paths.includes(stem + 'archive'));
assert.ok(reads.products >= 2);
console.log(
  JSON.stringify({
    included: 125,
    excluded: ['draft', 'archive'],
    productPages: reads.products,
    categoryReads: reads.categories,
  }),
);
