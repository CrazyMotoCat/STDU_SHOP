'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  loadSelectionFacetCounts,
  loadSelectionAttributes,
} from '../../app/catalog/directory-actions';
import type {
  ApiResult,
  SelectionCounts,
  PublicProductCard,
  PublicProductQuery,
} from '../../lib/catalog/api';
import type {
  BrandContext,
  DirectoryPage,
  FilterDefinition,
  PublicBrand,
} from '../../lib/catalog/directories';
import {
  listingQuery,
  productQueryFromSearchParams,
  productLinkSuffix,
  type PageSearchParams,
} from '../../lib/catalog/query';
import { brandContextFromQuery } from '../../lib/catalog/directories';
import {
  CloseCatalogFilterPanel,
  focusCatalogResults,
} from './catalog-filter-panel';
import { BrandSelector } from './brand-selector';
import { CatalogSearchField } from './catalog-search-field';
import { FacetOptionList } from './facet-option-list';
import {
  buildFilters,
  numericDefinition,
  readFilters,
  type FilterRow,
} from './technical-filters';
import { useDirectoryPage } from './use-directory-page';
import styles from './catalog-facet-form.module.css';
import catalog from './catalog.module.css';

const priority = [
  'rated_current',
  'pole_count',
  'trip_curve',
  'breaking_capacity_en60898_400v',
  'coil_length',
  'outdoor',
  'shielded',
  'conductor_configuration',
  'halogen_free',
  'low_smoke',
];

function Facet({
  title,
  unit,
  expanded,
  selection,
  children,
}: {
  title: string;
  unit?: string | null;
  expanded?: boolean;
  selection?: string;
  children: ReactNode;
}) {
  return (
    <details className={styles.facet} open={expanded || undefined}>
      <summary>
        <span>
          {title}
          {unit ? <small>{unit}</small> : null}
          {selection && <span className={styles.selection}>{selection}</span>}
        </span>
      </summary>
      <div className={styles.options}>{children}</div>
    </details>
  );
}

function ParameterFacet({
  definition,
  current,
  expanded,
  counts,
  observed,
  onEdit,
}: {
  definition: FilterDefinition;
  current: FilterRow[];
  expanded?: boolean;
  counts?: SelectionCounts['facets'][string];
  observed?: SelectionCounts['facets'][string];
  onEdit: () => void;
}) {
  const { code, label, valueType } = definition;
  const numeric = numericDefinition(definition);
  const range = current.find(({ operator }) => operator === 'range');
  const [values, setValues] = useState(() =>
    current
      .filter(({ operator }) => operator === 'eq')
      .map(({ value }) => value),
  );
  const [value, setValue] = useState(
    numeric ? (range?.value ?? '') : (current[0]?.value ?? ''),
  );
  const [upper, setUpper] = useState(range?.upper ?? '');
  const unit = definition.unitLabel;
  const byValue =
    counts && new Map(counts.map(({ value, count }) => [value, count]));
  const options = numeric
    ? [...new Set([...(observed ?? []).map(({ value }) => value), ...values])]
        .sort((a, b) => Number(a) - Number(b))
        .map((code) => ({ code, label: code.replace('.', ',') }))
    : valueType === 'BOOLEAN'
      ? [
          { code: 'true', label: 'Да' },
          { code: 'false', label: 'Нет' },
        ]
      : [...(definition.enumOptions ?? [])];
  for (const code of values) {
    if (!options.some((option) => option.code === code))
      options.push({ code, label: code });
  }

  const from = value.trim();
  const to = upper.trim();
  const rangeLabel =
    from && to
      ? from === to
        ? from
        : `${from} – ${to}`
      : from
        ? `от ${from}`
        : to
          ? `до ${to}`
          : '';
  const choices = values
    .map((value) => options.find(({ code }) => code === value)?.label ?? value)
    .join(', ');
  const selection = numeric
    ? choices || rangeLabel
    : valueType === 'TEXT'
      ? from
      : choices;

  return (
    <Facet
      title={label}
      unit={unit}
      expanded={expanded}
      selection={selection && unit ? `${selection} ${unit}` : selection}
    >
      {options.length > 0 && valueType !== 'TEXT' && (
        <FacetOptionList
          name={`filter-${code}`}
          label={label}
          options={options.map((option) => ({
            ...option,
            count: byValue ? (byValue.get(option.code) ?? 0) : undefined,
          }))}
          values={values}
          multiple
          onChange={(next) => {
            setValues(next);
            if (numeric && next.length) {
              setValue('');
              setUpper('');
            }
            onEdit();
          }}
        />
      )}
      {numeric && (
        <div className={styles.range}>
          <label>
            <span>От</span>
            <input
              aria-label={`${label}: от`}
              inputMode={valueType === 'INTEGER' ? 'numeric' : 'decimal'}
              name={`from-${code}`}
              maxLength={64}
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setValues([]);
              }}
            />
          </label>
          <label>
            <span>До</span>
            <input
              aria-label={`${label}: до`}
              inputMode={valueType === 'INTEGER' ? 'numeric' : 'decimal'}
              name={`to-${code}`}
              maxLength={64}
              value={upper}
              onChange={(event) => {
                setUpper(event.target.value);
                setValues([]);
              }}
            />
          </label>
        </div>
      )}
      {valueType === 'TEXT' && current[0]?.operator === 'eq' && (
        <input type="hidden" name={`operator-${code}`} value="eq" />
      )}
      {valueType === 'TEXT' && (
        <input
          aria-label={label}
          name={`filter-${code}`}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          maxLength={240}
        />
      )}
      {(numeric || valueType === 'TEXT') && (value || upper) && (
        <div className={styles.optionActions}>
          <button
            type="button"
            aria-label={`Очистить: ${label}`}
            onClick={() => {
              setValue('');
              setUpper('');
              onEdit();
            }}
          >
            Очистить
          </button>
        </div>
      )}
    </Facet>
  );
}

function readDraft(
  form: FormData,
  definitions: FilterDefinition[],
  searchParams: PageSearchParams,
  categorySlug: string | undefined,
  query: PublicProductQuery,
) {
  const field = (name: string) => String(form.get(name) ?? '').trim();
  const rows = definitions.flatMap((definition): FilterRow[] => {
    const { code } = definition;
    if (numericDefinition(definition)) {
      const from = field(`from-${code}`);
      const to = field(`to-${code}`);
      if (from || to)
        return [
          {
            code,
            operator: from === to ? 'eq' : 'range',
            value: from,
            upper: to,
          },
        ];
    }
    return form
      .getAll(`filter-${code}`)
      .map(String)
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => ({
        code,
        operator:
          definition.operators.includes('contains') &&
          field(`operator-${code}`) !== 'eq'
            ? 'contains'
            : 'eq',
        value,
        upper: '',
      }));
  });
  const result = buildFilters(rows, definitions, true);
  if ('error' in result) {
    const label = definitions.find(
      ({ code }) => code === rows[result.error.index]?.code,
    )?.label;
    return { error: [label, result.error.message].filter(Boolean).join(' · ') };
  }
  const params = listingQuery(searchParams);
  const available = new Set(definitions.map(({ code }) => code));
  const remaining = params
    .getAll('filter')
    .filter((filter) => !available.has(filter.split(':', 1)[0]!));
  for (const key of [
    'page',
    'categoryCursor',
    'filter',
    'q',
    'brandSlug',
    'sort',
    'pageSize',
    'includeDescendants',
  ]) {
    params.delete(key);
  }
  for (const key of ['q', 'brandSlug', 'sort', 'pageSize']) {
    const value = field(key);
    if (value) params.set(key, value);
  }
  if (categorySlug) params.set('categorySlug', categorySlug);
  const filters = [...result.filters, ...remaining];
  if (filters.length > 40)
    return { error: 'Допустимо до 40 технических условий.' };
  const includeDescendants = field('includeDescendants') !== 'false';
  if (
    filters.length &&
    includeDescendants !== (query.includeDescendants !== false)
  ) {
    return {
      error: 'Очистите технические условия перед изменением области поиска.',
    };
  }
  if (categorySlug && (filters.length || !includeDescendants))
    params.set('includeDescendants', String(includeDescendants));
  for (const filter of filters) params.append('filter', filter);
  return { params };
}

function productCountLabel(count: number) {
  const last = count % 10;
  const lastTwo = count % 100;
  const noun =
    lastTwo >= 11 && lastTwo <= 14
      ? 'товаров'
      : last === 1
        ? 'товар'
        : last >= 2 && last <= 4
          ? 'товара'
          : 'товаров';
  return `Показать ${count} ${noun}`;
}

export function CatalogFacetForm({
  products,
  action,
  searchParams,
  query,
  brandDirectory,
  brandContext,
  selectedBrandName,
  categorySlug,
  filterDirectory,
  resetHref,
  activeCount,
  initialTotal,
}: {
  products: PublicProductCard[];
  action: string;
  searchParams: PageSearchParams;
  query: PublicProductQuery;
  brandDirectory: ApiResult<DirectoryPage<PublicBrand>>;
  brandContext: BrandContext;
  selectedBrandName?: string;
  categorySlug?: string;
  filterDirectory?: ApiResult<DirectoryPage<FilterDefinition>>;
  resetHref: string;
  activeCount: number;
  initialTotal?: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState('');
  const closePanel = useContext(CloseCatalogFilterPanel);
  const formRef = useRef<HTMLFormElement>(null);
  const [revision, setRevision] = useState(0);
  const [measurement, setMeasurement] = useState<{
    key: string;
    data: SelectionCounts | null;
  }>();
  const [observed, setObserved] = useState<SelectionCounts['facets']>({});

  function updateDraft() {
    setError('');
    setRevision((value) => value + 1);
  }
  const [brandLabel, setBrandLabel] = useState(() => {
    if (!query.brandSlug) return '';
    return (
      selectedBrandName ??
      (brandDirectory.ok
        ? brandDirectory.data.data.find(({ slug }) => slug === query.brandSlug)
            ?.name
        : undefined) ??
      query.brandSlug
    );
  });
  const directory = useDirectoryPage(
    filterDirectory ?? {
      ok: true,
      data: {
        data: [],
        meta: { pageSize: 10, nextCursor: null, requestId: '' },
      },
    },
    (cursor) =>
      loadSelectionAttributes(
        categorySlug ?? '',
        cursor,
        query.includeDescendants !== false,
      ),
    (entry) => entry.code,
  );
  const definitions = useMemo(() => {
    const rank = (code: string) => {
      const index = priority.indexOf(code);
      return index === -1 ? priority.length : index;
    };
    return directory.items.toSorted((a, b) => rank(a.code) - rank(b.code));
  }, [directory.items]);
  const previous = readFilters(query.filter ?? []);
  const measurementKey = JSON.stringify([
    revision,
    definitions.map(({ code }) => code),
  ]);
  const counts =
    measurement?.key === measurementKey ? measurement.data : undefined;
  const total = counts?.total ?? (revision === 0 ? initialTotal : undefined);
  const brandCounts =
    counts &&
    new Map(
      [
        ...counts.brands.values,
        ...(counts.brands.selected ? [counts.brands.selected] : []),
      ].map(({ slug, count }) => [slug, count]),
    );

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (!formRef.current) return;
      const draft = readDraft(
        new FormData(formRef.current),
        definitions,
        searchParams,
        categorySlug,
        query,
      );
      if (!draft.params) {
        setMeasurement({ key: measurementKey, data: null });
        return;
      }
      const next = productQueryFromSearchParams(
        Object.fromEntries(draft.params),
      );
      next.filter = draft.params.getAll('filter');
      const sameScope =
        (next.includeDescendants !== false) ===
        (query.includeDescendants !== false);
      const data = await loadSelectionFacetCounts(
        brandContextFromQuery(next),
        next.brandSlug,
        sameScope
          ? definitions
              .filter((definition) => definition.valueType !== 'TEXT')
              .slice(0, 24)
              .map(({ code }) => code)
          : [],
      ).catch(() => null);
      if (cancelled) return;
      setMeasurement({ key: measurementKey, data });
      if (data) setObserved((previous) => ({ ...previous, ...data.facets }));
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [categorySlug, definitions, measurementKey, query, searchParams]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = readDraft(
      new FormData(event.currentTarget),
      definitions,
      searchParams,
      categorySlug,
      query,
    );
    if (!draft.params) {
      setError(draft.error ?? '');
      return;
    }
    setError('');
    const mobile = window.matchMedia('(max-width: 760px)').matches;
    if (mobile) closePanel();
    const href = `${action}?${draft.params}`;
    if (mobile && href === window.location.pathname + window.location.search) {
      focusCatalogResults();
      return;
    }
    startTransition(() =>
      router.push(href + (mobile ? '#products-heading' : ''), {
        scroll: mobile,
      }),
    );
  }

  return (
    <form
      className={styles.form}
      ref={formRef}
      onSubmit={apply}
      aria-busy={pending}
      onChange={(event) => {
        const target: EventTarget = event.target;
        if (
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLInputElement &&
            target.name &&
            target.type !== 'radio' &&
            target.type !== 'checkbox')
        )
          updateDraft();
      }}
    >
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
      <div id="catalog-facets" data-catalog-facets className={styles.facets}>
        <Facet
          title="Бренд"
          expanded={Boolean(query.brandSlug)}
          selection={brandLabel}
        >
          <BrandSelector
            initial={brandDirectory}
            context={brandContext}
            selected={query.brandSlug ?? ''}
            selectedName={selectedBrandName}
            presentation="list"
            counts={brandCounts ?? undefined}
            countsComplete={counts?.brands.status === 'complete'}
            onSelectionChange={(label) => {
              setBrandLabel(label);
              updateDraft();
            }}
          />
        </Facet>
        {definitions.map((definition, index) => {
          const current = previous.filter(
            ({ code }) => code === definition.code,
          );
          return (
            <ParameterFacet
              key={definition.code}
              definition={definition}
              current={current}
              counts={
                counts && Object.hasOwn(counts.facets, definition.code)
                  ? counts.facets[definition.code]
                  : undefined
              }
              observed={
                Object.hasOwn(observed, definition.code)
                  ? observed[definition.code]
                  : undefined
              }
              onEdit={updateDraft}
              expanded={current.length > 0 || (!previous.length && index === 0)}
            />
          );
        })}
        {(directory.nextCursor || directory.failed) && (
          <button
            type="button"
            className={catalog.secondaryButton}
            disabled={directory.busy || directory.blocked}
            onClick={() => void directory.load()}
          >
            {directory.failed
              ? 'Повторить загрузку характеристик'
              : 'Ещё характеристики'}
          </button>
        )}
        <Facet title="Настройки выдачи">
          <label>
            <span>Сортировка</span>
            <select name="sort" defaultValue={query.sort ?? 'name_asc'}>
              <option value="name_asc">Название: А → Я</option>
              <option value="name_desc">Название: Я → А</option>
              <option value="brand_asc">Бренд: А → Я</option>
              <option value="part_number_asc">Артикул: А → Я</option>
            </select>
          </label>
          <label>
            <span>На странице</span>
            <select name="pageSize" defaultValue={query.pageSize ?? 24}>
              {[...new Set([24, 48, 100, query.pageSize ?? 24])]
                .sort((a, b) => a - b)
                .map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
            </select>
          </label>
          {categorySlug && (
            <label>
              <span>Область поиска</span>
              <select
                name="includeDescendants"
                defaultValue={
                  query.includeDescendants === false ? 'false' : 'true'
                }
              >
                <option value="true">Категория и подразделы</option>
                <option value="false">Только эта категория</option>
              </select>
            </label>
          )}
        </Facet>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button
            type="submit"
            className={catalog.applyButton}
            disabled={pending}
          >
            <span className={styles.desktopApply}>
              {pending ? 'Загрузка…' : 'Применить фильтры'}
            </span>
            <span className={styles.mobileApply} aria-live="polite">
              {pending
                ? 'Загрузка…'
                : total !== undefined
                  ? productCountLabel(total)
                  : 'Показать товары'}
            </span>
          </button>
          {activeCount > 0 && (
            <Link className={catalog.resetFilters} href={resetHref}>
              Сбросить фильтры
            </Link>
          )}
        </div>
      </div>
    </form>
  );
}
