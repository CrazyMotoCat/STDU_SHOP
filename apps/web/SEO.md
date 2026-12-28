# Public indexing

SEO configuration is read by the web production build and dynamic catalog
rendering. Supply the same three server environment variables to the build
(`pnpm --filter @stdu/web build`) and the web runtime:

- `APP_ENV=production`
- `PUBLIC_WEB_ORIGIN`: the explicitly configured public HTTPS origin, without a
  path, credentials, query, or fragment. Local names and IP addresses are rejected.
- `PUBLIC_SITE_INDEXING_ENABLED=true`

Rebuild web after changing these values. Do not reuse an indexing-enabled build
for a preview environment. Missing, invalid, or disabled configuration produces
`Disallow: /`, an empty sitemap, and noindex metadata.

The sitemap includes /, /catalog, /panels, /engineering and category/product
paths actually returned by the public catalog API. Collection uses bounded
pagination, request and time budgets; never infer or reuse archived URLs. Query
variants of a catalog listing keep its canonical path and are marked noindex.
Service detail, comparison and brand pages remain noindex until separately
approved. Staff pages inherit noindex; /request-quote retains its own noindex.
Both staff and quote paths are excluded in robots.txt. Robots directives do not
provide authorization.

For an isolated SEO acceptance run, use a reserved synthetic HTTPS origin and
matching build/runtime settings, check published and archived fixture records
in the sitemap, canonical URLs and noindex query variants, then separately
build for `APP_ENV=test` and verify disallow, empty sitemap and noindex HTML.
Never enable production indexing to run a test.
