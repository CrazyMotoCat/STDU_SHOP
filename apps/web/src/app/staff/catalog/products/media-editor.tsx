'use client';

import { useEffect, useState } from 'react';
import { request, type MediaItem } from './api';
import styles from '../imports/workspace.module.css';
import layout from './products.module.css';

export default function ProductMediaEditor({
  path,
  disabled,
  onDirty,
  save,
}: {
  path: string;
  disabled: boolean;
  onDirty: (dirty: boolean) => void;
  save: (items: MediaItem[]) => void;
}) {
  const [original, setOriginal] = useState<MediaItem[] | null>(null);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void request<{ data: MediaItem[] }>(path, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setOriginal(data);
        setItems(data);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [path]);

  function hasChanges(next: MediaItem[]) {
    return next.some(
      (item, index) =>
        item.fileVersionId !== original?.[index]?.fileVersionId ||
        item.isPrimary !== original?.[index]?.isPrimary,
    );
  }

  function update(next: MediaItem[]) {
    setItems(next);
    onDirty(hasChanges(next));
  }

  function move(index: number, target: number) {
    const current = items[index];
    const adjacent = items[target];
    if (!current || !adjacent) return;
    const next = [...items];
    next[index] = { ...adjacent, sortOrder: current.sortOrder };
    next[target] = { ...current, sortOrder: adjacent.sortOrder };
    update(next);
  }

  return (
    <details className={layout.editor} open>
      <summary>Фото черновика</summary>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : !original ? (
        <p role="status">Загрузка списка фото…</p>
      ) : items.length === 0 ? (
        <p>К черновику ещё не привязаны фото.</p>
      ) : (
        <>
          <ol className={layout.mediaList}>
            {items.map((item, index) => (
              <li key={item.fileVersionId}>
                <strong>{item.altText}</strong>
                {item.caption && <p>{item.caption}</p>}
                <div className={layout.actions}>
                  <button
                    disabled={disabled || item.isPrimary}
                    type="button"
                    aria-label={
                      item.isPrimary
                        ? undefined
                        : `Выбрать обложкой фото ${index + 1}`
                    }
                    onClick={() =>
                      update(
                        items.map((photo) => ({
                          ...photo,
                          isPrimary: photo.fileVersionId === item.fileVersionId,
                        })),
                      )
                    }
                  >
                    {item.isPrimary ? 'Обложка' : 'Выбрать обложкой'}
                  </button>
                  <button
                    type="button"
                    disabled={disabled || index === 0}
                    aria-label={`Переместить фото ${index + 1} выше`}
                    onClick={() => move(index, index - 1)}
                  >
                    Выше
                  </button>
                  <button
                    type="button"
                    disabled={disabled || index === items.length - 1}
                    aria-label={`Переместить фото ${index + 1} ниже`}
                    onClick={() => move(index, index + 1)}
                  >
                    Ниже
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <button
            type="button"
            disabled={disabled || !hasChanges(items)}
            onClick={() => save(items)}
          >
            Сохранить фото в черновике
          </button>
        </>
      )}
    </details>
  );
}
