'use client';

import { useRef, useState } from 'react';
import styles from './catalog.module.css';
import quick from './catalog-search-field.module.css';

type Suggestion = {
  slug: string;
  name: string;
  part: string;
  brand: string;
  modification: string;
};

function normalize(text: string) {
  return text.toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').trim();
}

function matchRank(product: Suggestion, term: string) {
  const part = normalize(product.part);
  if (part === term) return 0;
  if (part.startsWith(term)) return 1;
  const fields = [product.name, product.brand, product.modification].map(
    normalize,
  );
  if (fields.some((value) => value.startsWith(term))) return 2;
  if (part.includes(term) || fields.some((value) => value.includes(term)))
    return 3;
  return undefined;
}

function findMatches(products: Suggestion[], term: string) {
  if (term.length < 2) return [];
  return products
    .flatMap((product) => {
      const rank = matchRank(product, term);
      return rank === undefined ? [] : [{ product, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 4);
}

export function CatalogSearchField({
  initial,
  products,
  suffix,
}: {
  initial: string;
  products: Suggestion[];
  suffix: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const links = useRef<HTMLUListElement>(null);
  const [term, setTerm] = useState('');
  const matches = findMatches(products, term);
  function close() {
    setTerm('');
    input.current?.focus();
  }

  return (
    <div
      className={styles.searchPrimary}
      onKeyDown={(event) => {
        if (!matches.length || event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const anchors = Array.from(links.current?.querySelectorAll('a') ?? []);
        const index = anchors.findIndex((a) => a === event.target);
        if (index < 0 && event.target !== input.current) return;
        event.preventDefault();
        const next =
          event.key === 'ArrowDown'
            ? index + 1
            : index < 0
              ? anchors.length - 1
              : index - 1;
        (anchors[next] ?? input.current)?.focus();
      }}
    >
      <label className={styles.field}>
        <span>Поиск по каталогу</span>
        <input
          ref={input}
          aria-label="Поиск по каталогу"
          maxLength={128}
          name="q"
          placeholder="Название, артикул или бренд"
          type="search"
          defaultValue={initial}
          enterKeyHint="search"
          onChange={(event) => setTerm(normalize(event.currentTarget.value))}
        />
      </label>
      <button className={styles.applyButton} type="submit">
        Найти <span aria-hidden="true">→</span>
      </button>
      <span className={styles.visuallyHidden} role="status">
        {matches.length > 0 &&
          `Подсказок на этой странице — ${matches.length}. Для выбора используйте стрелки вверх и вниз.`}
      </span>
      {matches.length > 0 && (
        <div className={quick.results}>
          <div className={quick.header}>
            <span>На этой странице</span>
            <button type="button" onClick={close} aria-label="Скрыть подсказки">
              ×
            </button>
          </div>
          <ul ref={links} aria-label="Подсказки по товарам">
            {matches.map(({ product }) => (
              <li key={product.slug}>
                <a
                  href={`/catalog/product/${encodeURIComponent(product.slug)}${suffix}`}
                >
                  <strong>{product.name}</strong>
                  <span>
                    {[product.brand, product.part, product.modification]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
