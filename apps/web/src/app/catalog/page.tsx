import type { Metadata } from 'next';
import { CatalogListingPage } from '../../components/catalog/catalog-listing-page';
import type { PageSearchParams } from '../../lib/catalog/query';
import { getPublicPageMetadata, isCatalogListingVariant } from '../../lib/seo';

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>;
}): Promise<Metadata> {
  return {
    ...getPublicPageMetadata(
      '/catalog',
      isCatalogListingVariant(await searchParams),
    ),
    title: 'Каталог электротехнического оборудования | SHOP-STDU',
    description:
      'Публичный каталог электротехнического оборудования: поиск по артикулам, брендам и опубликованным характеристикам.',
  };
}

export default async function CatalogPage({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>;
}) {
  return <CatalogListingPage searchParams={await searchParams} />;
}
