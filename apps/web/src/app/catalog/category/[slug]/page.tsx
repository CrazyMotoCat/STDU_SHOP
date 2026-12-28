import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CatalogListingPage } from '../../../../components/catalog/catalog-listing-page';
import { getCategoryPathForRender } from '../../../../lib/catalog/render-queries';
import { categoryAncestorsFromSearchParams } from '../../../../lib/catalog/query';
import type { PageSearchParams } from '../../../../lib/catalog/query';

import {
  getPublicPageMetadata,
  isCatalogListingVariant,
  NO_INDEX_ROBOTS,
} from '../../../../lib/seo';

type RouteProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<PageSearchParams>;
};

export async function generateMetadata({
  params,
  searchParams,
}: RouteProps): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const result = await getCategoryPathForRender(
    categoryAncestorsFromSearchParams(query),
    slug,
  );
  if (!result.ok && result.kind === 'not-found') notFound();
  const category = result.ok ? result.path.at(-1) : undefined;
  return {
    ...(category
      ? getPublicPageMetadata(
          '/catalog/category/' + encodeURIComponent(category.slug),
          isCatalogListingVariant(query),
        )
      : { robots: NO_INDEX_ROBOTS }),
    title: category
      ? `${category.name} — каталог оборудования | STDU SHOP`
      : 'Категория оборудования | STDU SHOP',
    description: category
      ? `Опубликованное электротехническое оборудование категории «${category.name}».`
      : 'Каталог опубликованного электротехнического оборудования.',
  };
}

export default async function CategoryPage({
  params,
  searchParams,
}: RouteProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  return <CatalogListingPage searchParams={query} categorySlug={slug} />;
}
