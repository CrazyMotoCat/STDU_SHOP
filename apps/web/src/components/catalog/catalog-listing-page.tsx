import Link from 'next/link';
import { ActiveFilters } from './active-filters';
import { CatalogFilterPanel } from './catalog-filter-panel';
import { CatalogFacetForm } from './catalog-facet-form';
import { catalogTestSiteEnabled } from '../../lib/catalog/test-site-config';
import { notFound, redirect } from 'next/navigation';
import type { PageSearchParams } from '../../lib/catalog/query';
import {
  browseCategoryHref,
  categoryAncestorsFromSearchParams,
  categoryNavigationParams,
  firstValue,
  hrefWithQuery,
  listingQuery,
  productFiltersFromSearchParams,
  productQueryFromSearchParams,
} from '../../lib/catalog/query';
import {
  listPublicCategories,
  listPublicCatalogBrands,
  listPublicCategoryFilters,
  listSelectionAttributes,
  searchSelectionProducts,
  searchPublicProducts,
} from '../../lib/catalog/api';
import { getCategoryPathForRender } from '../../lib/catalog/render-queries';
import { carrySelectionFilters } from '../../lib/catalog/selection-filter-carry';
import { brandContextFromQuery } from '../../lib/catalog/directories';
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
  const navigationSearchParams = categoryNavigationParams(
    searchParams,
    categorySlug,
    path.map(({ slug }) => slug),
  );
  const scopedCategorySlug =
    currentCategory?.slug ??
    (firstValue(searchParams, 'categorySlug') || undefined);
  const categoryCursor =
    firstValue(searchParams, 'categoryCursor') || undefined;
  const pathname = categorySlug
    ? `/catalog/category/${encodeURIComponent(categorySlug)}`
    : '/catalog';
  const selectionAvailable = !catalogTestSiteEnabled();
  const carryMode = firstValue(searchParams, 'carryFilters');
  const source = path.at(-2)?.slug;
  if (
    selectionAvailable &&
    source &&
    categorySlug &&
    (carryMode === 'tree' || carryMode === 'exact')
  ) {
    const filters = productFiltersFromSearchParams(searchParams);
    const carried = await carrySelectionFilters(
      source,
      categorySlug,
      carryMode === 'tree',
      filters,
    );
    if (!carried) {
      return (
        <main id="main" className={styles.content}>
          <CatalogHero
            eyebrow="КАТЕГОРИЯ ОБОРУДОВАНИЯ"
            title={currentCategory?.name ?? 'Каталог'}
            description="Повторите переход, чтобы сохранить выбранные условия."
          />
          <CatalogError kind="unavailable" />
        </main>
      );
    }
    const params = listingQuery(navigationSearchParams);
    params.delete('filter');
    params.delete('includeDescendants');
    if (carried.length) params.set('includeDescendants', 'true');
    for (const filter of carried) params.append('filter', filter);
    if (filters.length !== carried.length) params.set('adjustedFilters', '1');
    redirect(params.size ? `${pathname}?${params}` : pathname);
  }
  const filtersAdjusted =
    selectionAvailable && firstValue(searchParams, 'adjustedFilters') === '1';
  const query = productQueryFromSearchParams(searchParams, {
    ...(scopedCategorySlug ? { categorySlug: scopedCategorySlug } : {}),
  });

  const brandContext = brandContextFromQuery(
    selectionAvailable ? { ...query, filter: undefined } : query,
  );
  const filterCategory = query.categorySlug ?? currentCategory?.slug;
  const [categories, selectedProducts, initialBrands, initialDefinitions] =
    await Promise.all([
      listPublicCategories({
        ...(currentCategory ? { parentSlug: currentCategory.slug } : {}),
        ...(categoryCursor ? { cursor: categoryCursor } : {}),
        pageSize: 24,
      }),
      selectionAvailable
        ? searchSelectionProducts(query)
        : searchPublicProducts(query),
      listPublicCatalogBrands(brandContext),
      filterCategory && selectionAvailable
        ? listSelectionAttributes(
            filterCategory,
            undefined,
            query.includeDescendants !== false,
          )
        : undefined,
    ]);

  // Older exact links can contain combinations supported only by 1.1.0.
  const legacyQuery =
    selectionAvailable &&
    !selectedProducts.ok &&
    selectedProducts.kind === 'validation' &&
    query.includeDescendants === false &&
    Boolean(query.filter?.length) &&
    filterCategory;
  const legacy = legacyQuery ? await searchPublicProducts(query) : undefined;
  const useLegacy = Boolean(legacy?.ok);
  const facetsEnabled = selectionAvailable && !useLegacy;
  const products = legacy?.ok ? legacy : selectedProducts;
  const [brandDirectory, filterDirectory] =
    useLegacy && filterCategory
      ? await Promise.all([
          listPublicCatalogBrands(brandContextFromQuery(query)),
          listPublicCategoryFilters(filterCategory),
        ])
      : [initialBrands, initialDefinitions];

  const categoryNames = path.map(({ name }) => name);
  // Brand choices come exclusively from the public directory, not a second
  // product-page scan. Keep the current selection even if it has no matches.
  const cards = products.ok ? products.data.data : [];
  const brands = brandDirectory.ok ? brandDirectory.data.data : [];
  const selectedBrand = cards.find(
    (card) => card.brand?.slug === query.brandSlug,
  )?.brand;
  const brandLabels =
    selectedBrand && !brands.some((entry) => entry.slug === selectedBrand.slug)
      ? [...brands, selectedBrand]
      : brands;
  const filterDefinitions = filterDirectory?.ok
    ? filterDirectory.data.data
    : [];
  const filterValues = productFiltersFromSearchParams(searchParams);
  const activeCount =
    filterValues.length +
    Number(Boolean(query.brandSlug)) +
    Number(query.includeDescendants === false && !filterValues.length) +
    Number(Boolean(query.sort && query.sort !== 'name_asc')) +
    Number(Boolean(query.pageSize && query.pageSize !== 24));
  const resetHref = hrefWithQuery(
    pathname,
    navigationSearchParams,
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
        'adjustedFilters',
      ],
    },
  );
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
              searchParams={navigationSearchParams}
              carryTechnicalFilters={facetsEnabled}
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
            facetMode={facetsEnabled}
            key={JSON.stringify([pathname, searchParams])}
          >
            <div className={styles.filterPanelHeading}>
              {!facetsEnabled && (
                <p className={styles.eyebrow}>БЫСТРЫЙ ПОДБОР</p>
              )}
              <h2>{facetsEnabled ? 'Фильтры' : 'Поиск и фильтры'}</h2>
            </div>
            {facetsEnabled ? (
              <CatalogFacetForm
                products={cards}
                action={pathname}
                searchParams={navigationSearchParams}
                query={query}
                brandDirectory={brandDirectory}
                brandContext={brandContext}
                selectedBrandName={selectedBrand?.name}
                categorySlug={scopedCategorySlug}
                filterDirectory={filterDirectory}
                resetHref={resetHref}
                activeCount={activeCount + Number(Boolean(query.q))}
                initialTotal={
                  products.ok ? products.data.meta.total : undefined
                }
              />
            ) : (
              <>
                <ProductSearchForm
                  products={cards}
                  action={pathname}
                  searchParams={navigationSearchParams}
                  query={query}
                  brandDirectory={brandDirectory}
                  brandContext={brandContext}
                  selectedBrandName={selectedBrand?.name}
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
                        В тестовом каталоге доступны поиск и категории.
                        Расширенные технические фильтры для демонстрационных
                        данных не включены.
                      </p>
                    ) : filterCategory && filterDirectory ? (
                      <TechnicalFilterForm
                        key={JSON.stringify([
                          filterCategory,
                          filterValues,
                          query.q,
                          query.brandSlug,
                          query.sort,
                          query.pageSize,
                          firstValue(searchParams, 'view'),
                        ])}
                        initialDirectory={filterDirectory}
                        action={pathname}
                        categorySlug={filterCategory}
                        pathLabel={categoryLabel}
                        initialFilters={filterValues}
                        preservedQuery={new URLSearchParams(
                          Object.entries(navigationSearchParams).flatMap(
                            ([key, value]) =>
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
                        опубликованной характеристике.
                      </p>
                    )}
                  </div>
                </details>
                {activeCount || query.q ? (
                  <Link className={styles.resetFilters} href={resetHref}>
                    Сбросить параметры
                  </Link>
                ) : null}
              </>
            )}
          </CatalogFilterPanel>
          <div>
            {filtersAdjusted && (
              <p className={styles.inlineNote} role="status">
                Условия, недоступные в этом подразделе, сняты.
              </p>
            )}
            <ActiveFilters
              params={navigationSearchParams}
              pathname={pathname}
              brands={brandLabels}
              definitions={filterDefinitions}
            />
            {products.ok ? (
              <CatalogResults
                resetHref={resetHref}
                products={products.data.data}
                meta={products.data.meta}
                pathname={pathname}
                searchParams={navigationSearchParams}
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
