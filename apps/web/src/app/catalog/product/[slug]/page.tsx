import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PublicPassportDocuments } from '../../../../components/catalog/public-passport-documents';
import {
  CatalogError,
  ProductDetailView,
} from '../../../../components/catalog/catalog-ui';
import { getProductForRender } from '../../../../lib/catalog/render-queries';

import {
  listingOrigin,
  type PageSearchParams,
} from '../../../../lib/catalog/query';
import {
  getBreadcrumbJsonLd,
  getPublicPageMetadata,
  NO_INDEX_ROBOTS,
} from '../../../../lib/seo';

type RouteProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<PageSearchParams>;
};

export async function generateMetadata({
  params,
}: RouteProps): Promise<Metadata> {
  const { slug } = await params;
  const result = await getProductForRender(slug);
  if (
    !result.ok &&
    (result.kind === 'not-found' || result.kind === 'validation')
  ) {
    notFound();
  }
  if (!result.ok)
    return {
      title: 'Карточка оборудования | STDU SHOP',
      robots: NO_INDEX_ROBOTS,
    };
  const product = result.data.data;
  return {
    ...getPublicPageMetadata(
      '/catalog/product/' + encodeURIComponent(product.slug),
    ),
    title: `${product.displayName} — ${product.originalPartNumber ?? product.category.name} | STDU SHOP`,
    description:
      product.summary ??
      `Технические характеристики ${product.displayName}. Цена по запросу.`,
  };
}

export default async function ProductPage({
  params,
  searchParams,
}: RouteProps) {
  const { slug } = await params;
  const result = await getProductForRender(slug);
  if (
    !result.ok &&
    (result.kind === 'not-found' || result.kind === 'validation')
  ) {
    notFound();
  }
  if (result.ok) {
    const product = result.data.data;
    const breadcrumbs = getBreadcrumbJsonLd([
      { name: 'Каталог', path: '/catalog' },
      {
        name: product.category.name,
        path: '/catalog/category/' + encodeURIComponent(product.category.slug),
      },
      {
        name: product.displayName,
        path: '/catalog/product/' + encodeURIComponent(product.slug),
      },
    ]);
    const origin = listingOrigin(await searchParams);
    // A real navigation, not a same-page fragment, must re-read the no-store list.
    const retryHref = `/catalog/product/${encodeURIComponent(product.slug)}${origin?.suffix ?? ''}`;
    return (
      <>
        {breadcrumbs && (
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: breadcrumbs }}
          />
        )}
        <ProductDetailView
          product={product}
          {...origin}
          documentation={
            <Suspense
              fallback={<p role="status">Проверяем доступность паспорта…</p>}
            >
              <PublicPassportDocuments
                slug={product.slug}
                retryHref={retryHref}
              />
            </Suspense>
          }
        />
      </>
    );
  }
  return (
    <main id="main" className="container">
      <CatalogError
        kind={result.kind === 'validation' ? 'validation' : 'unavailable'}
      />
    </main>
  );
}
