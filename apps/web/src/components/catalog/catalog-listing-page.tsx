import Link from 'next/link';
import { ActiveFilters } from './active-filters';
import { CatalogFilterPanel } from './catalog-filter-panel';
import { catalogTestSiteEnabled } from '../../lib/catalog/test-site-config';
import { notFound } from 'next/navigation';
import type { PageSearchParams } from '../../lib/catalog/query';
import {
  browseCategoryHref,
  categoryAncestorsFromSearchParams,
  firstValue,
  hrefWithQuery,
  productFiltersFromSearchParams,
  productQueryFromSearchParams,
} from '../../lib/catalog/query';
import {
  listPublicCategories,
  searchPublicProducts,
} from '../../lib/catalog/api';
import { getCategoryPathForRender } from '../../lib/catalog/render-queries';
import {
  CatalogBreadcrumbs,
  CatalogError,
  CatalogHero,
  CatalogResults,
  CategoryCollection,
  EmptyCatalog,
  ProductSearchForm,
} from './catalog-ui';
import { TechnicalFilterForm } from './technical-filter-form';
import styles from './catalog.module.css';

export async function CatalogListingPage({
  searchParams,
  categorySlug,
}: {
  searchParams: PageSearchParams;
  categorySlug?: string;
}) {
  const categoryPath = categorySlug
    ? await getCategoryPathForRender(
        categoryAncestorsFromSearchParams(searchParams),
        categorySlug,
      )
    : undefined;

  if (categoryPath && !categoryPath.ok && categoryPath.kind === 'not-found')
    notFound();

  if (categoryPath && !categoryPath.ok) {
    return (
      <>
        <CatalogHero
          eyebrow="ПУБЛИЧНЫЙ КАТАЛОГ"
          title="Категория временно недоступна"
          description="Не удалось проверить путь категории. Попробуйте открыть её позже."
        />
        <main id="main" className={styles.content}>
          <CatalogError kind="unavailable" />
        </main>
      </>
    );
  }

  const path = categoryPath?.ok ? categoryPath.path : [];
  const currentCategory = path.at(-1);
  const scopedCategorySlug =
    currentCategory?.slug ??
    (firstValue(searchParams, 'categorySlug') || undefined);
  const categoryCursor =
    firstValue(searchParams, 'categoryCursor') || undefined;
  const pathname = categorySlug
    ? `/catalog/category/${encodeURIComponent(categorySlug)}`
    : '/catalog';
  const query = productQueryFromSearchParams(searchParams, {
    ...(scopedCategorySlug ? { categorySlug: scopedCategorySlug } : {}),
  });

  const [categories, products] = await Promise.all([
    listPublicCategories({
      ...(currentCategory ? { parentSlug: currentCategory.slug } : {}),
      ...(categoryCursor ? { cursor: categoryCursor } : {}),
      pageSize: 24,
    }),
    searchPublicProducts(query),
  ]);

  const categoryNames = path.map(({ name }) => name);
  // Keep the lookup bounded while the public API has no brand directory.
  const cards = products.ok ? products.data.data : [];
  const needsBrands =
    products.ok &&
    (query.brandSlug ||
      (products.data.meta.total > cards.length &&
        (query.page !== 1 || query.pageSize !== 100)));
  const brandQuery = { ...query, page: 1, pageSize: 100 };
  delete brandQuery.brandSlug;
  const lookup = needsBrands ? await searchPublicProducts(brandQuery) : null;
  const suggestions = lookup?.ok ? lookup.data.data : [];
  const brandNames = new Map<string, string>();
  for (const { brand } of [...suggestions, ...cards]) {
    if (brand) brandNames.set(brand.slug, brand.name);
  }
  const brands = Array.from(brandNames, ([slug, name]) => ({ slug, name }));
  brands.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const partialBrands = lookup
    ? !lookup.ok || lookup.data.meta.total > suggestions.length
    : !products.ok || products.data.meta.total > cards.length;
  const filterValues = productFiltersFromSearchParams(searchParams);
  const activeCount =
    filterValues.length +
    Number(Boolean(query.brandSlug)) +
    Number(query.includeDescendants === false && !filterValues.length) +
    Number(Boolean(query.sort && query.sort !== 'name_asc')) +
    Number(Boolean(query.pageSize && query.pageSize !== 24));
  const resetHref = hrefWithQuery(
    pathname,
    searchParams,
    {},
    {
      omit: [
        'q',
        'brandSlug',
        'filter',
        'includeDescendants',
        'sort',
        'pageSize',
        'page',
        'categoryCursor',
      ],
    },
  );
  const filterCategory = query.categorySlug ?? currentCategory?.slug;
  const categoryLabel =
    categoryNames.join(' / ') || filterCategory || 'выбранной категории';

  return (
    <>
      <CatalogHero
        eyebrow={
          currentCategory ? 'КАТЕГОРИЯ ОБОРУДОВАНИЯ' : 'ПУБЛИЧНЫЙ КАТАЛОГ'
        }
        title={currentCategory?.name ?? 'Инженерное оборудование'}
        description={
          currentCategory
            ? `${catalogTestSiteEnabled() ? 'Демонстрационные позиции' : 'Опубликованные товары и дочерние разделы'}: ${currentCategory.name}.`
            : 'Электротехническое оборудование для комплектации проектов и инженерных решений.'
        }
        visual={!currentCategory}
      />
      {categoryNames.length ? (
        <CatalogBreadcrumbs
          items={[
            { label: 'Каталог', href: browseCategoryHref([], searchParams) },
            ...path.map((category, index) => ({
              label: category.name,
              href:
                index < path.length - 1
                  ? browseCategoryHref(
                      path.slice(0, index + 1).map(({ slug }) => slug),
                      searchParams,
                    )
                  : undefined,
            })),
          ]}
        />
      ) : null}
      <main id="main" className={styles.content}>
        {categories.ok ? (
          categories.data.data.length > 0 || categories.data.meta.nextCursor ? (
            <CategoryCollection
              categories={categories.data.data}
              path={path.map(({ slug }) => slug)}
              nextCursor={categories.data.meta.nextCursor}
              total={products.ok ? products.data.meta.total : undefined}
              searchParams={searchParams}
              heading={
                currentCategory
                  ? `Разделы: ${currentCategory.name}`
                  : 'Категории оборудования'
              }
            />
          ) : null
        ) : (
          <CatalogError
            kind={
              categories.kind === 'validation' ? 'validation' : 'unavailable'
            }
          />
        )}
        <div className={styles.browseBand} id="catalog-selection" tabIndex={-1}>
          <CatalogFilterPanel
            activeCount={activeCount}
            key={JSON.stringify([pathname, searchParams])}
          >
            <div className={styles.filterPanelHeading}>
              <p className={styles.eyebrow}>БЫСТРЫЙ ПОДБОР</p>
              <h2>Поиск и фильтры</h2>
            </div>
            <ProductSearchForm
              products={cards}
              action={pathname}
              searchParams={searchParams}
              query={query}
              brands={brands}
              partialBrands={partialBrands}
              categorySlug={scopedCategorySlug}
              pathLabel={categoryLabel}
              lockedToCategory={filterValues.length > 0}
            />
            <details
              className={styles.advancedFilters}
              id="catalog-technical-filters"
              open={filterValues.length > 0}
            >
              <summary>
                <span>Расширенные технические фильтры</span>
                <span className={styles.detailsToggle} aria-hidden="true" />
              </summary>
              <div className={styles.advancedFiltersContent}>
                {catalogTestSiteEnabled() ? (
                  <p className={styles.inlineNote}>
                    В тестовом каталоге доступны поиск и категории. Расширенные
                    технические фильтры для демонстрационных данных не включены.
                  </p>
                ) : filterCategory ? (
                  <TechnicalFilterForm
                    action={pathname}
                    categorySlug={filterCategory}
                    pathLabel={categoryLabel}
                    initialFilters={filterValues}
                    preservedQuery={new URLSearchParams(
                      Object.entries(searchParams).flatMap(([key, value]) =>
                        value === undefined
                          ? []
                          : (Array.isArray(value) ? value : [value]).map(
                              (item) => [key, item] as [string, string],
                            ),
                      ),
                    ).toString()}
                  />
                ) : (
                  <p className={styles.inlineNote}>
                    Откройте точную категорию, чтобы задать фильтр по
                    опубликованной характеристике. Справочник атрибутов появится
                    после подключения публичных фасетов.
                  </p>
                )}
              </div>
            </details>
            {activeCount || query.q ? (
              <Link className={styles.resetFilters} href={resetHref}>
                Сбросить параметры
              </Link>
            ) : null}
          </CatalogFilterPanel>
          <div>
            <ActiveFilters
              params={searchParams}
              pathname={pathname}
              brands={brands}
            />
            {products.ok ? (
              <CatalogResults
                resetHref={resetHref}
                products={products.data.data}
                meta={products.data.meta}
                pathname={pathname}
                searchParams={searchParams}
              />
            ) : (
              <CatalogError
                kind={
                  products.kind === 'not-found'
                    ? 'invalid-response'
                    : products.kind
                }
              />
            )}
          </div>
        </div>
        {!categories.ok && !products.ok ? (
          <EmptyCatalog title="Каталог временно недоступен">
            Обновите страницу немного позже.
          </EmptyCatalog>
        ) : null}
      </main>
    </>
  );
}
