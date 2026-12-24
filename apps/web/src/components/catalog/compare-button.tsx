'use client';
import { useSyncExternalStore } from 'react';
import { comparisonHref, limit, validItems } from './comparison';
import styles from './compare.module.css';

const storageKey = 'stdu.catalog.comparison.v1';
const change = 'stdu:comparison';
let fallback: string | undefined;
function read() {
  if (fallback !== undefined) return fallback;
  try {
    return sessionStorage.getItem(storageKey) ?? '';
  } catch {
    return '';
  }
}
function save(items: string[]) {
  const value = items.join(',');
  try {
    sessionStorage.setItem(storageKey, value);
    fallback = undefined;
  } catch {
    fallback = value;
  }
  window.dispatchEvent(new Event(change));
}
function subscribe(listener: () => void) {
  window.addEventListener(change, listener);
  window.addEventListener('pageshow', listener);
  return () => {
    window.removeEventListener(change, listener);
    window.removeEventListener('pageshow', listener);
  };
}

export function CompareButton({ slug, name }: { slug: string; name: string }) {
  const snapshot = useSyncExternalStore(subscribe, read, () => '');
  const items = validItems(snapshot.split(','));
  const selected = items.includes(slug);
  const full = !selected && items.length >= limit;
  function toggle() {
    const current = validItems(read().split(','));
    save(
      current.includes(slug)
        ? current.filter((s) => s !== slug)
        : validItems([...current, slug]),
    );
  }
  return (
    <div className={styles.actions}>
      <button
        type="button"
        className={styles.pick}
        aria-label={`Сравнить: ${name}`}
        aria-pressed={selected}
        disabled={full}
        onClick={toggle}
      >
        {selected ? '✓ В сравнении' : full ? 'Выбрано 4 из 4' : '+ Сравнить'}
      </button>
      {(selected || full) && (
        <a className={styles.open} href={comparisonHref(items)}>
          К сравнению ({items.length})
        </a>
      )}
    </div>
  );
}

export function RemoveItem({ slug, items }: { slug: string; items: string[] }) {
  const rest = items.filter((s) => s !== slug);
  return (
    <a
      className={styles.remove}
      href={rest.length ? comparisonHref(rest) : '/catalog'}
      onClick={(event) => {
        if (
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey
        )
          save(rest);
      }}
    >
      Убрать
    </a>
  );
}

export function ComparisonSummary() {
  const snapshot = useSyncExternalStore(subscribe, read, () => '');
  const items = validItems(snapshot.split(','));
  if (!items.length) return null;
  return (
    <aside aria-label="Выбранное оборудование" className={styles.summary}>
      <span aria-live="polite">
        Выбрано {items.length} из {limit}
      </span>
      <a href={comparisonHref(items)}>Открыть сравнение</a>
      <button type="button" onClick={() => save([])}>
        Очистить список
      </button>
    </aside>
  );
}
