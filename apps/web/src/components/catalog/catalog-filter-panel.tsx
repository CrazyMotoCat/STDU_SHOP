'use client';

import { createContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import styles from './catalog.module.css';

export const CloseCatalogFilterPanel = createContext<() => void>(() => {});

export function focusCatalogResults() {
  const heading = document.getElementById('products-heading');
  heading?.scrollIntoView({ block: 'start' });
  heading?.focus({ preventScroll: true });
}

export function CatalogFilterPanel({
  activeCount,
  children,
  facetMode = false,
}: {
  activeCount: number;
  children: ReactNode;
  facetMode?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (
      facetMode &&
      window.location.hash === '#products-heading' &&
      window.matchMedia('(max-width: 760px)').matches
    ) {
      const frame = requestAnimationFrame(focusCatalogResults);
      return () => cancelAnimationFrame(frame);
    }
  }, [facetMode]);

  return (
    <aside
      aria-label="Параметры каталога"
      className={styles.filterPanel}
      data-filters-expanded={expanded}
    >
      <button
        aria-controls={
          facetMode
            ? 'catalog-facets'
            : 'catalog-search-options catalog-technical-filters'
        }
        aria-expanded={expanded}
        className={styles.mobileFiltersButton}
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        Фильтры{activeCount ? ` (${activeCount})` : ''}
      </button>
      <CloseCatalogFilterPanel.Provider value={() => setExpanded(false)}>
        {children}
      </CloseCatalogFilterPanel.Provider>
    </aside>
  );
}
