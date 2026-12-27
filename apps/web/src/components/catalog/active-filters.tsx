import Link from 'next/link';
import { listingQuery, type PageSearchParams } from '../../lib/catalog/query';
import styles from './active-filters.module.css';
import type { FilterDefinition } from '../../lib/catalog/directories';

function describeFilter(raw: string, definitions: FilterDefinition[]) {
  const first = raw.indexOf(':');
  const next = raw.indexOf(':', first + 1);
  if (first < 1 || next < 0) return raw;
  const op = raw.slice(first + 1, next);
  const symbol = new Map([
    ['eq', '='],
    ['gte', '≥'],
    ['lte', '≤'],
    ['contains', 'содержит'],
  ]).get(op);
  if (!symbol) return raw;
  const code = raw.slice(0, first);
  const definition = definitions.find((item) => item.code === code);
  const value = raw.slice(next + 1);
  const display =
    definition?.valueType === 'BOOLEAN'
      ? value === 'true'
        ? 'Да'
        : value === 'false'
          ? 'Нет'
          : value
      : (definition?.enumOptions?.find((option) => option.code === value)
          ?.label ?? value);
  return [
    definition?.label ?? code,
    symbol,
    display,
    definition?.unitLabel ?? definition?.unitCode,
  ]
    .filter(Boolean)
    .join(' ');
}

export function ActiveFilters({
  pathname,
  params,
  brands,
  definitions,
}: {
  pathname: string;
  params: PageSearchParams;
  brands: Array<{ slug: string; name: string }>;
  definitions: FilterDefinition[];
}) {
  const query = listingQuery(params);
  const filters = query.getAll('filter');
  const chips: Array<{ label: string; href: string }> = [];
  function add(key: string, label: string, position?: number) {
    const next = new URLSearchParams(query);
    next.delete('page');
    next.delete('categoryCursor');
    next.delete(key);
    if (key === 'filter')
      filters.forEach((value, i) => {
        if (i !== position) next.append(key, value);
      });
    chips.push({
      label,
      href:
        pathname +
        (next.size ? '?' + next.toString() : '') +
        '#products-heading',
    });
  }
  const search = query.get('q');
  const brand = query.get('brandSlug');
  if (search) add('q', 'Поиск: ' + search);
  if (brand)
    add(
      'brandSlug',
      'Бренд: ' + (brands.find((entry) => entry.slug === brand)?.name ?? brand),
    );
  if (
    !filters.length &&
    query.get('includeDescendants') === 'false' &&
    (pathname !== '/catalog' || query.has('categorySlug'))
  )
    add('includeDescendants', 'Без подкатегорий');
  filters.forEach((value, index) =>
    add('filter', describeFilter(value, definitions), index),
  );
  if (!chips.length) return null;
  return (
    <nav className={styles.active} aria-label="Применённые фильтры">
      {chips.map(({ label, href }, i) => (
        <Link
          prefetch={false}
          key={i}
          href={href}
          aria-label={`Снять условие: ${label}`}
        >
          <span>{label}</span>
          <span aria-hidden="true">×</span>
        </Link>
      ))}
    </nav>
  );
}
