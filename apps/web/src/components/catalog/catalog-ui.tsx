import { catalogTestSiteEnabled } from '../../lib/catalog/test-site-config';
import demoData from '../../lib/catalog/iek-demo-data.json';
import { getDemoMedia } from '../../lib/catalog/demo-media';
import { DemoProductPhoto } from './demo-product-photo';
import Image from 'next/image';
import { editorialHeroSizes } from '../../lib/editorial-image-sizes';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { components } from '@stdu/catalog-client/schema';
import type {
  PublicAttribute,
  PublicCategory,
  PublicProduct,
  PublicProductCard,
} from '../../lib/catalog/api';
import { formatAttributeValue } from '../../lib/catalog/api';
import {
  browseCategoryHref,
  categoryHref,
  productLinkSuffix,
  hrefWithQuery,
  type PageSearchParams,
  type ProductSort,
} from '../../lib/catalog/query';
import styles from './catalog.module.css';
import { BrandSelector } from './brand-selector';
import type { ApiResult } from '../../lib/catalog/api';
import type {
  BrandContext,
  DirectoryPage,
  PublicBrand,
} from '../../lib/catalog/directories';
import { CatalogSearchField } from './catalog-search-field';
import { CopyPartNumber, ParameterTable } from './product-tools';
import { CompareButton, ComparisonSummary } from './compare-button';

export function CatalogHero({
  eyebrow,
  title,
  description,
  meta,
  visual = false,
  titleAs = 'h1',
}: {
  eyebrow: string;
  title: string;
  description: string;
  meta?: string;
  visual?: boolean;
  titleAs?: 'h1' | 'p';
}) {
  const Title = titleAs;
  return (
    <section className={styles.hero} aria-labelledby="catalog-title">
      <div className={styles.heroGrid}>
        <div>
          <p className={styles.eyebrow}>{eyebrow}</p>
          <Title className={styles.heroTitle} id="catalog-title">
            {title}
          </Title>
          <p className={styles.heroDescription}>{description}</p>
        </div>
        {visual ? (
          <div className={styles.heroVisual}>
            <Image
              alt="Пример промышленного шкафа управления — иллюстрация каталога"
              className={styles.heroImage}
              fill
              preload
              sizes={editorialHeroSizes.catalog}
              src="/images/engineering/cabinet-industrial.webp"
            />
            <div className={styles.heroVisualCaption}>
              <span>ИНЖЕНЕРНОЕ ОБОРУДОВАНИЕ</span>
            </div>
            {meta ? (
              <span className={styles.heroVisualMeta}>{meta}</span>
            ) : null}
          </div>
        ) : (
          <div className={styles.heroAside}>
            <span className={styles.heroAsideMark} aria-hidden="true">
              STDU / CAT
            </span>
            <p>Подбор оборудования по точной идентификации и параметрам.</p>
            {meta ? <span className={styles.heroMeta}>{meta}</span> : null}
          </div>
        )}
      </div>
    </section>
  );
}

export function CatalogBreadcrumbs({
  items,
}: {
  items: Array<{ label: string; href?: string }>;
}) {
  return (
    <nav className={styles.breadcrumbs} aria-label="Навигационная цепочка">
      <ol>
        <li>
          <Link href="/">Главная</Link>
        </li>
        {items.map((item, index) => (
          <li key={`${item.label}-${index}`}>
            <span aria-hidden="true">/</span>
            {item.href && index < items.length - 1 ? (
              <Link href={item.href}>{item.label}</Link>
            ) : (
              <span
                aria-current={index === items.length - 1 ? 'page' : undefined}
              >
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function CategoryCollection({
  categories,
  path,
  nextCursor,
  searchParams,
  total,
  heading = 'Категории оборудования',
  carryTechnicalFilters = false,
}: {
  categories: PublicCategory[];
  path: string[];
  nextCursor: string | null;
  searchParams: PageSearchParams;
  total?: number;
  heading?: string;
  carryTechnicalFilters?: boolean;
}) {
  return (
    <section
      className={styles.categorySection}
      aria-labelledby="category-heading"
    >
      <div className={styles.sectionHeading}>
        <div>
          <p className={styles.eyebrow}>НАВИГАЦИЯ ПО КАТАЛОГУ</p>
          <h2 id="category-heading">{heading}</h2>
        </div>
        <div className={styles.catalogShortcuts}>
          <a href="#catalog-selection">К подбору ↓</a>
          {total !== undefined && (
            <a href="#products-heading">К результатам ({total}) ↓</a>
          )}
        </div>
      </div>
      {!carryTechnicalFilters &&
        searchParams.filter &&
        categories.length > 0 && (
          <p className={styles.inlineNote}>
            При смене раздела технические фильтры сбросятся.
          </p>
        )}
      {categories.length ? (
        <ul className={styles.categoryGrid}>
          {categories.map((category, index) => (
            <li key={category.slug}>
              <Link
                className={styles.categoryCard}
                prefetch={
                  carryTechnicalFilters && searchParams.filter
                    ? false
                    : undefined
                }
                href={browseCategoryHref(
                  [...path, category.slug],
                  searchParams,
                  carryTechnicalFilters,
                )}
              >
                <span className={styles.categoryNumber}>
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span className={styles.categoryVisual} aria-hidden="true">
                  <svg fill="none" viewBox="0 0 72 48">
                    <path d="M4 24h18m28 0h18M22 12v24m28-24v24M22 12h28m-28 24h28" />
                    <rect height="16" rx="2" width="14" x="29" y="16" />
                    <circle cx="4" cy="24" r="2" />
                    <circle cx="68" cy="24" r="2" />
                    <path d="M36 20v8m-4-4h8" />
                  </svg>
                </span>
                <span className={styles.categoryName}>{category.name}</span>
                <span className={styles.categoryArrow} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.inlineNote}>
          В этой категории нет дочерних разделов.
        </p>
      )}
      {nextCursor ? (
        <Link
          className={styles.moreLink}
          href={hrefWithQuery(
            path.length ? categoryHref(path).split('?')[0]! : '/catalog',
            searchParams,
            { categoryCursor: nextCursor },
            { omit: ['categoryCursor'] },
          )}
        >
          Загрузить следующую страницу категорий{' '}
          <span aria-hidden="true">↓</span>
        </Link>
      ) : null}
    </section>
  );
}

export function ProductImage({
  label,
  state = 'unavailable',
  compact = false,
}: {
  label: string;
  state?: 'loading' | 'unavailable' | 'error';
  compact?: boolean;
}) {
  return (
    <div
      className={`${styles.productImage} ${compact ? styles.productImageCompact : ''}`}
      data-state={state}
      role="img"
      aria-label={
        state === 'loading'
          ? `Загрузка изображения: ${label}`
          : state === 'error'
            ? `Не удалось загрузить фото: ${label}`
            : `Изображение товара не предоставлено: ${label}`
      }
      aria-busy={state === 'loading'}
    >
      <span className={styles.productImageMark} aria-hidden="true">
        <svg aria-hidden="true" viewBox="0 0 64 64" fill="none">
          <path d="M13 14h12M13 14v12m38-12H39m12 0v12M13 50h12m-12 0V38m38 12H39m12 0V38" />
          <path d="M19 32h8l5-8 8 16 5-8h1" />
          <circle cx="19" cy="32" r="2" />
          <circle cx="45" cy="32" r="2" />
        </svg>
      </span>
      <span>
        {state === 'loading'
          ? 'Загрузка изображения'
          : state === 'error'
            ? 'Не удалось загрузить фото'
            : compact
              ? 'Фото нет'
              : 'Фотография пока недоступна'}
      </span>
    </div>
  );
}

function ProductMedia({
  product,
  compact = false,
  gallery = false,
}: {
  product: PublicProductCard;
  compact?: boolean;
  gallery?: boolean;
}) {
  const demo = getDemoMedia(product);
  const fallback = (
    <ProductImage
      state={demo?.images.length ? 'error' : 'unavailable'}
      compact={compact}
      label={product.displayName}
    />
  );
  return demo ? (
    <DemoProductPhoto
      key={product.slug}
      images={demo.images}
      compact={compact}
      gallery={gallery}
      fallback={fallback}
    />
  ) : (
    fallback
  );
}

type ListingItemProps = { product: PublicProductCard; suffix: string };
// Dense listing views can render up to 100 products. Their duplicate title/action
// links should not speculatively load server-rendered detail pages while browsing.
function ProductIdentity({ product, suffix }: ListingItemProps) {
  return (
    <div className={styles.productIdentity}>
      <div className={styles.productKicker}>
        <span>{product.brand?.name ?? 'Бренд не указан'}</span>
        <span>{product.category.name}</span>
      </div>
      <h3 className={styles.productName}>
        <Link
          prefetch={false}
          href={`/catalog/product/${encodeURIComponent(product.slug)}${suffix}`}
        >
          {product.displayName}
        </Link>
      </h3>
      {catalogTestSiteEnabled() && getDemoMedia(product)?.summary ? (
        <p className={styles.demoSummary}>{getDemoMedia(product)?.summary}</p>
      ) : null}
      <dl className={styles.identityList}>
        {product.manufacturerName ? (
          <div>
            <dt>Производитель</dt>
            <dd>{product.manufacturerName}</dd>
          </div>
        ) : null}
        {product.originalPartNumber ? (
          <div>
            <dt>Артикул</dt>
            <dd className={styles.productPartNumber}>
              <code className={styles.productCode}>
                {product.originalPartNumber}
              </code>
            </dd>
          </div>
        ) : null}
        {product.modification ? (
          <div>
            <dt>Модификация</dt>
            <dd>{product.modification}</dd>
          </div>
        ) : null}
      </dl>
      <CompareButton
        suffix={suffix}
        slug={product.slug}
        name={product.displayName}
      />
    </div>
  );
}

function PriceDisplay({ product }: { product: PublicProductCard }) {
  return (
    <p className={styles.priceDisplay}>
      <span>Стоимость</span>
      <strong>{product.priceDisplay.label}</strong>
    </p>
  );
}

function ProductTile({ product, suffix }: ListingItemProps) {
  return (
    <article className={styles.productTile}>
      <ProductMedia product={product} />
      <div className={styles.productTileBody}>
        <ProductIdentity product={product} suffix={suffix} />
        <div className={styles.productTileFooter}>
          <PriceDisplay product={product} />
          <Link
            className={styles.detailsLink}
            prefetch={false}
            href={`/catalog/product/${encodeURIComponent(product.slug)}${suffix}`}
          >
            Технические данные <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
    </article>
  );
}

function ProductListItem({ product, suffix }: ListingItemProps) {
  return (
    <article className={styles.productListItem}>
      <ProductMedia compact product={product} />
      <ProductIdentity product={product} suffix={suffix} />
      <PriceDisplay product={product} />
      <Link
        className={styles.detailsLink}
        prefetch={false}
        href={`/catalog/product/${encodeURIComponent(product.slug)}${suffix}`}
      >
        Открыть <span aria-hidden="true">→</span>
      </Link>
    </article>
  );
}

function ProductTable({
  products,
  suffix,
}: {
  products: PublicProductCard[];
  suffix: string;
}) {
  return (
    <div
      className={styles.tableScroll}
      tabIndex={0}
      aria-label="Таблица оборудования"
    >
      <table className={styles.productTable}>
        <caption className={styles.visuallyHidden}>
          Опубликованное оборудование и основные сведения
        </caption>
        <thead>
          <tr>
            <th scope="col">Оборудование</th>
            <th scope="col">Бренд / производитель</th>
            <th scope="col">Артикул / модификация</th>
            <th scope="col">Категория</th>
            <th scope="col">Цена</th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr key={product.slug}>
              <td>
                <Link
                  className={styles.tableProductLink}
                  prefetch={false}
                  href={`/catalog/product/${encodeURIComponent(product.slug)}${suffix}`}
                >
                  {product.displayName}
                </Link>
                <CompareButton
                  suffix={suffix}
                  slug={product.slug}
                  name={product.displayName}
                />
              </td>
              <td>
                <strong>{product.brand?.name ?? '—'}</strong>
                {product.manufacturerName ? (
                  <span className={styles.tableSecondary}>
                    {product.manufacturerName}
                  </span>
                ) : null}
              </td>
              <td>
                {product.originalPartNumber ?? '—'}
                {product.modification ? (
                  <span className={styles.tableSecondary}>
                    {product.modification}
                  </span>
                ) : null}
              </td>
              <td>{product.category.name}</td>
              <td className={styles.tablePrice}>
                {product.priceDisplay.label}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={styles.inlineNote}>
        Технические характеристики и единицы измерения доступны в карточке
        товара.
      </p>
    </div>
  );
}

export function ProductCollection({
  suffix = '',
  products,
  view,
}: {
  products: PublicProductCard[];
  suffix?: string;
  view: 'grid' | 'list' | 'table';
}) {
  if (view === 'table')
    return <ProductTable products={products} suffix={suffix} />;
  if (view === 'list')
    return (
      <div className={styles.productList}>
        {products.map((product) => (
          <ProductListItem
            key={product.slug}
            product={product}
            suffix={suffix}
          />
        ))}
      </div>
    );
  return (
    <div
      className={`${styles.productGrid} ${
        products.length === 1
          ? styles.productGridSingle
          : products.length === 2
            ? styles.productGridDouble
            : ''
      }`}
    >
      {products.map((product) => (
        <ProductTile key={product.slug} product={product} suffix={suffix} />
      ))}
    </div>
  );
}

export function ProductSearchForm({
  products,
  action,
  searchParams,
  query,
  brandDirectory,
  brandContext,
  selectedBrandName,
  categorySlug,
  pathLabel,
  lockedToCategory = false,
}: {
  products: PublicProductCard[];
  action: string;
  searchParams: PageSearchParams;
  query: {
    q?: string;
    brandSlug?: string;
    sort?: ProductSort;
    pageSize?: number;
    includeDescendants?: boolean;
  };
  brandDirectory: ApiResult<DirectoryPage<PublicBrand>>;
  brandContext: BrandContext;
  selectedBrandName?: string;
  categorySlug?: string;
  pathLabel?: string;
  lockedToCategory?: boolean;
}) {
  const replaced = [
    'q',
    'brandSlug',
    'sort',
    'page',
    'pageSize',
    'includeDescendants',
    'categoryCursor',
    'categorySlug',
  ];
  const hiddenParams = new URLSearchParams();
  const entries: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(searchParams)) {
    if (replaced.includes(key) || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value])
      entries.push([key, item]);
  }
  if (categorySlug) entries.push(['categorySlug', categorySlug]);
  for (const [key, value] of entries) hiddenParams.append(key, value);

  const sort = query.sort ?? 'name_asc';
  const includeDescendants = query.includeDescendants ?? true;
  const pageSize = query.pageSize ?? 24;
  const pageSizes = [...new Set([24, 48, 100, pageSize])].sort((a, b) => a - b);

  return (
    <form className={styles.searchForm} action={action} method="get">
      {[...hiddenParams.entries()].map(([key, value], index) => (
        <input key={`${key}-${index}`} type="hidden" name={key} value={value} />
      ))}
      <CatalogSearchField
        initial={query.q ?? ''}
        suffix={productLinkSuffix(action, searchParams)}
        products={products.map((product) => ({
          slug: product.slug,
          name: product.displayName,
          part: product.originalPartNumber ?? '',
          brand: product.brand?.name ?? '',
          modification: product.modification ?? '',
        }))}
      />
      <details
        className={styles.searchOptions}
        id="catalog-search-options"
        open={Boolean(query.brandSlug || categorySlug)}
      >
        <summary>
          <span>Настройки выдачи</span>
          <span className={styles.detailsToggle} aria-hidden="true" />
        </summary>
        <div className={styles.searchOptionsGrid}>
          <BrandSelector
            key={JSON.stringify([brandContext, query.brandSlug])}
            initial={brandDirectory}
            context={brandContext}
            selected={query.brandSlug ?? ''}
            selectedName={selectedBrandName}
          />
          {categorySlug ? (
            <label className={styles.field}>
              <span>Область категории</span>
              {lockedToCategory ? (
                <>
                  <input
                    type="hidden"
                    name="includeDescendants"
                    value="false"
                  />
                  <span className={styles.lockedScope}>
                    Только «{pathLabel ?? categorySlug}» — требуется для
                    технических фильтров
                  </span>
                </>
              ) : (
                <select
                  name="includeDescendants"
                  defaultValue={includeDescendants ? 'true' : 'false'}
                >
                  <option value="true">Категория и вложенные разделы</option>
                  <option value="false">Только эта категория</option>
                </select>
              )}
            </label>
          ) : null}
          <div className={styles.fieldRow}>
            <label className={styles.field}>
              <span>Сортировка</span>
              <select name="sort" defaultValue={sort}>
                <option value="name_asc">Название: А → Я</option>
                <option value="name_desc">Название: Я → А</option>
                <option value="brand_asc">Бренд: А → Я</option>
                <option value="part_number_asc">Артикул: А → Я</option>
              </select>
            </label>
            <label className={styles.field}>
              <span>На странице</span>
              <select name="pageSize" defaultValue={String(pageSize)}>
                {pageSizes.map((size) => (
                  <option value={size} key={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </details>
      <p className={styles.formNote}>
        Поиск — буквальное совпадение без исправления опечаток.
      </p>
    </form>
  );
}

export function TechnicalSummary({
  attributes,
  title = 'Технические характеристики',
}: {
  attributes: PublicAttribute[];
  title?: string;
}) {
  if (!attributes.length)
    return (
      <section className={styles.detailSection} aria-labelledby="spec-title">
        <h2 id="spec-title">{title}</h2>
        <p className={styles.inlineNote}>Характеристики не опубликованы.</p>
      </section>
    );

  return (
    <section className={styles.detailSection} aria-labelledby="spec-title">
      <div className={styles.sectionHeading}>
        <div>
          <h2 id="spec-title">{title}</h2>
        </div>
        <span className={styles.sectionIndex}>
          {String(attributes.length).padStart(2, '0')} / параметров
        </span>
      </div>
      <ParameterTable
        title={title}
        parameters={attributes.map((attribute) => ({
          attributeCode: attribute.attributeCode,
          label: attribute.label,
          value: formatAttributeValue(attribute),
          group:
            attribute.unitLabel?.trim() || attribute.unitCode?.trim()
              ? 'Величины с единицами измерения'
              : typeof attribute.value === 'boolean'
                ? 'Признаки'
                : 'Параметры без единиц измерения',
        }))}
      />
    </section>
  );
}

export function ProductRelations({
  product,
  suffix,
}: {
  product: PublicProduct;
  suffix: string;
}) {
  const accessories = product.relations.filter(
    ({ relationType }) => relationType === 'ACCESSORY',
  );
  const compatible = product.relations.filter(
    ({ relationType }) => relationType === 'COMPATIBLE_EQUIPMENT',
  );
  if (!accessories.length && !compatible.length)
    return (
      <p className={styles.inlineNote}>
        Аксессуары и совместимое оборудование пока не указаны.
      </p>
    );

  const groups = [
    { title: 'Аксессуары', items: accessories },
    { title: 'Совместимое оборудование', items: compatible },
  ];

  return (
    <div className={styles.relationGroups}>
      {groups.map((group) => (
        <section className={styles.detailSection} key={group.title}>
          <div className={styles.sectionHeading}>
            <div>
              <h2>{group.title}</h2>
            </div>
          </div>
          {group.items.length === 0 ? (
            <p className={styles.inlineNote}>Нет опубликованных связей.</p>
          ) : (
            <ul className={styles.relationList}>
              {group.items.map(({ target }) => (
                <li key={target.slug}>
                  <Link
                    href={`/catalog/product/${encodeURIComponent(target.slug)}${suffix}`}
                  >
                    <span>
                      {target.brand?.name?.trim() ||
                        target.manufacturerName?.trim() ||
                        'Бренд не указан'}
                    </span>
                    <strong>{target.displayName}</strong>
                    <small>
                      Артикул · {target.originalPartNumber || 'не указан'}
                    </small>
                    {target.modification?.trim() && (
                      <small>Модификация · {target.modification}</small>
                    )}
                    <span className={styles.priceDisplay}>
                      {target.priceDisplay.label}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

export function EmptyCatalog({
  title,
  children,
  href = '/catalog',
  linkLabel = 'Сбросить параметры',
}: {
  title: string;
  children: ReactNode;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <div className={styles.statePanel} role="status">
      <span className={styles.stateIndex} aria-hidden="true">
        00 / EMPTY
      </span>
      <h2>{title}</h2>
      <p>{children}</p>
      <Link className={styles.detailsLink} href={href}>
        {linkLabel} <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}

export function CatalogError({
  kind,
}: {
  kind: 'validation' | 'unavailable' | 'invalid-response';
}) {
  const message =
    kind === 'validation'
      ? 'Проверьте параметры поиска. Технические фильтры требуют точную категорию и режим без вложенных категорий.'
      : 'Каталог временно не отвечает. Обновите страницу немного позже.';
  return (
    <div className={styles.errorPanel} role="alert">
      <span className={styles.stateIndex} aria-hidden="true">
        API / READ
      </span>
      <h2>
        {kind === 'validation'
          ? 'Параметры не приняты'
          : 'Не удалось загрузить каталог'}
      </h2>
      <p>{message}</p>
    </div>
  );
}

export function ViewSwitcher({
  value,
  pathname,
  searchParams,
}: {
  value: 'grid' | 'list' | 'table';
  pathname: string;
  searchParams: PageSearchParams;
}) {
  const options = [
    { id: 'grid' as const, label: 'Плитка', symbol: '▦' },
    { id: 'list' as const, label: 'Список', symbol: '≡' },
    { id: 'table' as const, label: 'Таблица', symbol: '▤' },
  ];
  return (
    <nav className={styles.viewSwitcher} aria-label="Режим отображения товаров">
      {options.map((option) => (
        <Link
          aria-current={option.id === value ? 'page' : undefined}
          className={option.id === value ? styles.viewActive : styles.viewLink}
          href={hrefWithQuery(pathname, searchParams, { view: option.id })}
          key={option.id}
        >
          <span aria-hidden="true">{option.symbol}</span> {option.label}
        </Link>
      ))}
    </nav>
  );
}

export function ProductPagination({
  meta,
  pathname,
  searchParams,
}: {
  meta: components['schemas']['PublicPageMeta'];
  pathname: string;
  searchParams: PageSearchParams;
}) {
  const previous =
    meta.page > 1 && meta.totalPages > 0
      ? Math.min(meta.page - 1, meta.totalPages)
      : undefined;
  const next = meta.page < meta.totalPages ? meta.page + 1 : undefined;
  const stalePage = meta.totalPages > 0 && meta.page > meta.totalPages;
  return (
    <nav className={styles.pagination} aria-label="Страницы каталога">
      <span>
        {stalePage
          ? `Страница ${meta.page} недоступна`
          : `Страница ${meta.page} из ${Math.max(meta.totalPages, 1)}`}{' '}
        · {meta.total} товаров
      </span>
      <div>
        {previous ? (
          <Link
            href={hrefWithQuery(pathname, searchParams, {
              page: String(previous),
            })}
          >
            ← Назад
          </Link>
        ) : (
          <span aria-disabled="true">← Назад</span>
        )}
        {next ? (
          <Link
            href={hrefWithQuery(pathname, searchParams, { page: String(next) })}
          >
            Далее →
          </Link>
        ) : (
          <span aria-disabled="true">Далее →</span>
        )}
      </div>
    </nav>
  );
}

export function CatalogResults({
  resetHref,
  products,
  meta,
  pathname,
  searchParams,
}: {
  products: PublicProductCard[];
  meta: components['schemas']['PublicPageMeta'];
  resetHref: string;
  pathname: string;
  searchParams: PageSearchParams;
}) {
  const requestedView = firstView(searchParams.view);
  const suffix = productLinkSuffix(pathname, searchParams);
  // A concurrent publication change or an old URL may leave the requested
  // page empty while matching products still exist. Keep the query intact.
  const stalePage =
    products.length === 0 &&
    meta.total > 0 &&
    meta.totalPages > 0 &&
    meta.page > meta.totalPages;
  return (
    <section
      className={styles.resultsSection}
      aria-labelledby="products-heading"
    >
      <div className={styles.resultsHeader}>
        <div>
          <h2 id="products-heading" tabIndex={-1}>
            Оборудование
          </h2>
          <p className={styles.resultCount}>
            Найдено: {meta.total} · страница {meta.page}{' '}
            {stalePage ? 'недоступна' : `из ${Math.max(meta.totalPages, 1)}`}
          </p>
        </div>
        <ViewSwitcher
          value={requestedView}
          pathname={pathname}
          searchParams={searchParams}
        />
      </div>
      <ComparisonSummary suffix={suffix} />
      {products.length ? (
        <ProductCollection
          products={products}
          view={requestedView}
          suffix={suffix}
        />
      ) : stalePage ? (
        <EmptyCatalog
          title="Страница недоступна"
          href={
            hrefWithQuery(pathname, searchParams, {
              page: String(meta.totalPages),
            }) + '#products-heading'
          }
          linkLabel="Перейти на последнюю страницу"
        >
          Условиям подбора соответствуют товары, но запрошенная страница
          недоступна. Перейдите к доступным товарам; параметры подбора
          сохранятся.
        </EmptyCatalog>
      ) : (
        <EmptyCatalog
          title="Ничего не найдено"
          href={resetHref}
          linkLabel="Показать без фильтров"
        >
          {searchParams.q
            ? 'Проверьте артикул или попробуйте часть названия без числовых характеристик.'
            : 'Измените условия или сбросьте фильтры, чтобы увидеть опубликованные товары.'}
        </EmptyCatalog>
      )}
      {meta.totalPages > 1 ? (
        <ProductPagination
          meta={meta}
          pathname={pathname}
          searchParams={searchParams}
        />
      ) : null}
    </section>
  );
}

export function ProductDetailView({
  product,
  backHref,
  suffix = '',
  documentation,
}: {
  product: PublicProduct;
  backHref?: string;
  suffix?: string;
  documentation: ReactNode;
}) {
  const categoryLink = categoryHref([product.category.slug]);
  const brand = product.brand?.name.trim();
  const manufacturer = product.manufacturerName?.trim();
  const productHint = product.originalPartNumber
    ? `${product.originalPartNumber} — ${product.displayName}`
    : product.displayName;
  const quoteHref = `/request-quote?${new URLSearchParams({ kind: 'equipment', product: productHint.slice(0, 120) })}`;

  return (
    <>
      <CatalogBreadcrumbs
        items={[
          { label: 'Каталог', href: '/catalog' },
          {
            label: product.category.name,
            href: categoryLink,
          },
          { label: product.displayName },
        ]}
      />
      <main id="main" className={styles.content}>
        {backHref && (
          <Link className={styles.detailsLink} href={backHref}>
            ← К результатам поиска
          </Link>
        )}
        <div className={styles.productDetailHeader}>
          <section
            className={styles.detailIdentity}
            aria-label="Идентификация товара"
          >
            <h1 className={styles.productTitle}>{product.displayName}</h1>
            {brand && product.brand && (
              <p className={styles.productSubtitle}>
                Бренд ·{' '}
                <Link
                  className={styles.brandLink}
                  href={`/catalog/brand/${encodeURIComponent(product.brand.slug)}`}
                >
                  {brand}
                </Link>
              </p>
            )}
            <dl className={styles.productFacts}>
              <div>
                <dt>Артикул</dt>
                <dd>
                  {product.originalPartNumber ? (
                    <CopyPartNumber
                      key={product.slug}
                      number={product.originalPartNumber}
                    />
                  ) : (
                    'Не указан'
                  )}
                </dd>
              </div>
              <div>
                <dt>Модификация</dt>
                <dd>{product.modification?.trim() || 'Не указана'}</dd>
              </div>
              <div>
                <dt>Производитель</dt>
                <dd>{manufacturer || 'Не указан'}</dd>
              </div>
              <div>
                <dt>Категория</dt>
                <dd>
                  <Link href={categoryLink}>{product.category.name}</Link>
                </dd>
              </div>
            </dl>
            <CompareButton
              suffix={suffix}
              slug={product.slug}
              name={product.displayName}
            />
            <div className={styles.priceCallout}>
              <span>Стоимость</span>
              <strong>{product.priceDisplay.label}</strong>
              <Link className={styles.quoteLink} href={quoteHref}>
                Запросить коммерческое предложение
              </Link>
            </div>
          </section>
          <section
            className={styles.detailMedia}
            aria-label="Фотографии товара"
          >
            <ProductMedia gallery product={product} />
            {getDemoMedia(product) ? (
              <p className={styles.mediaNote}>
                Источник фото — владелец каталога.
              </p>
            ) : null}
          </section>
        </div>

        {product.summary ? (
          <section
            className={styles.descriptionBlock}
            aria-labelledby="summary-title"
          >
            <p className={styles.eyebrow}>КРАТКО</p>
            <h2 id="summary-title">Описание</h2>
            <p>{product.summary}</p>
          </section>
        ) : null}
        {product.description ? (
          <section
            className={styles.descriptionBlock}
            aria-labelledby="description-title"
          >
            <p className={styles.eyebrow}>
              {catalogTestSiteEnabled()
                ? 'ДАННЫЕ ДЕМОНСТРАЦИОННОЙ ПОЗИЦИИ'
                : 'ОПУБЛИКОВАННЫЕ ДАННЫЕ'}
            </p>
            <h2 id="description-title">Подробное описание</h2>
            <p>{product.description}</p>
          </section>
        ) : null}
        <TechnicalSummary key={product.slug} attributes={product.attributes} />
        <section
          className={styles.descriptionBlock}
          aria-labelledby="documents-title"
        >
          <h2 id="documents-title">Документация</h2>
          {documentation}
        </section>
        {catalogTestSiteEnabled() && getDemoMedia(product) ? (
          <details className={styles.descriptionBlock}>
            <summary>Источники характеристик и ограничения demo</summary>
            <p>
              Демонстрационные данные, не публикация товара в базе каталога.
              Цена и наличие не предоставлены.
            </p>
            <ul>
              {getDemoMedia(product)?.item.verifiedAttributes.map(
                (attribute) => (
                  <li key={attribute.code}>
                    {attribute.label} —{' '}
                    {attribute.evidenceTier === 'manufacturer'
                      ? 'производитель'
                      : attribute.evidenceTier === 'distributor_same_sku'
                        ? 'поставщик, точный артикул'
                        : 'не подтверждено'}
                    .{' '}
                    {attribute.sourceIds.map((id) => (
                      <a
                        key={id}
                        href={
                          demoData.sources[id as keyof typeof demoData.sources]
                            .url
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        Источник ↗{' '}
                      </a>
                    ))}
                  </li>
                ),
              )}
            </ul>
          </details>
        ) : null}
        <ProductRelations product={product} suffix={suffix} />
        <nav
          className={styles.bottomNavigation}
          aria-label="Навигация по каталогу"
        >
          <Link
            href={`/catalog/category/${encodeURIComponent(product.category.slug)}`}
          >
            ← К категории {product.category.name}
          </Link>
          <Link href="/catalog">Все оборудование →</Link>
        </nav>
      </main>
    </>
  );
}

function firstView(
  value: string | string[] | undefined,
): 'grid' | 'list' | 'table' {
  const view = Array.isArray(value) ? value[0] : value;
  return view === 'list' || view === 'table' ? view : 'grid';
}
