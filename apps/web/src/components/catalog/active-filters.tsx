import Link from 'next/link';
import { listingQuery, type PageSearchParams } from '../../lib/catalog/query';
import styles from './active-filters.module.css';

function describeFilter(raw: string) {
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
  return symbol
    ? [raw.slice(0, first), symbol, raw.slice(next + 1)].join(' ')
    : raw;
}

export function ActiveFilters({
  pathname,
  params,
  brands,
}: {
  pathname: string;
  params: PageSearchParams;
  brands: Array<{ slug: string; name: string }>;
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
    add('filter', describeFilter(value), index),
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
