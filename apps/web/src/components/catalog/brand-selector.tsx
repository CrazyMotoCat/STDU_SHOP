'use client';

import { useState } from 'react';
import { loadMoreBrands } from '../../app/catalog/directory-actions';
import type { ApiResult } from '../../lib/catalog/api';
import type {
  BrandContext,
  DirectoryPage,
  PublicBrand,
} from '../../lib/catalog/directories';
import { useDirectoryPage } from './use-directory-page';
import styles from './catalog.module.css';

export function BrandSelector({
  initial,
  context,
  selected,
  selectedName,
}: {
  initial: ApiResult<DirectoryPage<PublicBrand>>;
  context: BrandContext;
  selected: string;
  selectedName?: string;
}) {
  const [value, setValue] = useState(selected);
  const page = useDirectoryPage(
    initial,
    (cursor) => loadMoreBrands(context, cursor),
    (entry) => entry.slug,
  );
  const selectedLabel =
    page.items.find((entry) => entry.slug === value)?.name ??
    (value === selected ? selectedName : undefined);
  const canLoad =
    !page.busy && !page.blocked && Boolean(page.nextCursor || page.failed);
  return (
    <div className={styles.directoryPicker}>
      <label className={styles.field}>
        <span>Бренд</span>
        <select
          aria-label="Бренд"
          name="brandSlug"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        >
          <option value="">Все бренды</option>
          {selected && !page.items.some((entry) => entry.slug === selected) && (
            <option value={selected}>
              {selectedName ?? `Текущий фильтр (${selected})`}
            </option>
          )}
          {page.items.map((entry) => (
            <option key={entry.slug} value={entry.slug}>
              {entry.name}
            </option>
          ))}
        </select>
        {selectedLabel && <small>{selectedLabel}</small>}
      </label>
      <div role="status" className={styles.directoryStatus}>
        {page.failed
          ? 'Не удалось загрузить список брендов. Выбранный фильтр сохранён.'
          : !page.items.length
            ? 'Нет брендов для текущих условий.'
            : page.busy
              ? 'Загрузка брендов…'
              : page.attempted && !page.nextCursor
                ? 'Список брендов загружен.'
                : null}
      </div>
      {(page.nextCursor || page.failed || page.attempted) && (
        <button
          type="button"
          className={styles.secondaryButton}
          aria-disabled={!canLoad}
          onClick={() => {
            if (canLoad) void page.load();
          }}
        >
          {page.blocked
            ? 'Продолжение списка недоступно'
            : page.failed
              ? 'Повторить загрузку брендов'
              : page.nextCursor
                ? 'Загрузить ещё бренды'
                : 'Все бренды загружены'}
        </button>
      )}
    </div>
  );
}
