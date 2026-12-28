import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { cache } from 'react';
import {
  CatalogBreadcrumbs,
  CatalogHero,
  CatalogError,
  ProductCollection,
  EmptyCatalog,
} from '../../../../components/catalog/catalog-ui';
import { searchPublicProducts } from '../../../../lib/catalog/api';
import { productLinkSuffix } from '../../../../lib/catalog/query';
import { NO_INDEX_ROBOTS } from '../../../../lib/seo';
import styles from '../../../../components/catalog/catalog.module.css';

type Props = { params: Promise<{ slug: string }> };
const preview = cache(async (slug: string) => {
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) notFound();
  return searchPublicProducts({
    brandSlug: slug,
    page: 1,
    pageSize: 24,
    sort: 'name_asc',
  });
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const result = await preview(slug);
  const name = result.ok
    ? result.data.data.find((p) => p.brand?.slug === slug)?.brand?.name
    : undefined;
  return {
    title: name
      ? `${name} — оборудование | STDU SHOP`
      : 'Бренд оборудования | STDU SHOP',
    robots: NO_INDEX_ROBOTS,
  };
}
export default async function BrandPage({ params }: Props) {
  const { slug } = await params;
  const result = await preview(slug);
  const cards = result.ok
    ? result.data.data.filter((p) => p.brand?.slug === slug)
    : [];
  const name = cards[0]?.brand?.name;
  const categories = Array.from(
    new Map(cards.map((p) => [p.category.slug, p.category.name])),
  );
  const href = '/catalog?' + new URLSearchParams({ brandSlug: slug });
  return (
    <>
      <CatalogHero
        eyebrow="БРЕНД ОБОРУДОВАНИЯ"
        title={name ?? 'Оборудование бренда'}
        description={
          name
            ? `Опубликованный ассортимент бренда ${name}. Характеристики и производитель указаны в карточках конкретных изделий.`
            : 'Сведения о бренде доступны при наличии опубликованных товаров.'
        }
      />
      <CatalogBreadcrumbs
        items={[
          { label: 'Каталог', href: '/catalog' },
          { label: name ?? 'Бренд' },
        ]}
      />
      <main id="main" className={styles.content} tabIndex={-1}>
        {!result.ok ? (
          <>
            <CatalogError
              kind={result.kind === 'validation' ? 'validation' : 'unavailable'}
            />
            <a className={styles.detailsLink} href={`/catalog/brand/${slug}`}>
              Повторить загрузку
            </a>
          </>
        ) : !cards.length ? (
          <EmptyCatalog
            title="Нет опубликованных товаров"
            href="/catalog"
            linkLabel="Вернуться в каталог"
          >
            Возможно, товары бренда ещё не опубликованы или сняты с публикации.
          </EmptyCatalog>
        ) : (
          <>
            <section
              className={styles.detailSection}
              aria-labelledby="brand-categories"
            >
              <div className={styles.sectionHeading}>
                <h2 id="brand-categories">Категории в подборке</h2>
              </div>
              <nav
                className={styles.brandCategories}
                aria-label="Категории бренда"
              >
                {categories.map(([category, name]) => (
                  <Link
                    key={category}
                    href={
                      `/catalog/category/${encodeURIComponent(category)}?` +
                      new URLSearchParams({ brandSlug: slug })
                    }
                  >
                    {name}
                  </Link>
                ))}
              </nav>
              {result.data.meta.total > cards.length && (
                <p className={styles.inlineNote}>
                  Категории показаны по первым {cards.length} позициям. Полный
                  ассортимент доступен в каталоге.
                </p>
              )}
            </section>
            <section
              className={styles.detailSection}
              aria-labelledby="brand-products"
            >
              <div className={styles.sectionHeading}>
                <h2 id="brand-products">Оборудование</h2>
                <span>Найдено: {result.data.meta.total}</span>
              </div>
              <ProductCollection
                products={cards.slice(0, 6)}
                view="grid"
                suffix={productLinkSuffix('/catalog', { brandSlug: slug })}
              />
              <Link className={styles.moreLink} href={href}>
                Весь ассортимент бренда →
              </Link>
            </section>
          </>
        )}
      </main>
    </>
  );
}
