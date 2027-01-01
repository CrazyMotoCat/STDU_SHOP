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

export function CompareButton({
  slug,
  name,
  suffix,
}: {
  slug: string;
  name: string;
  suffix: string;
}) {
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
        <a className={styles.open} href={comparisonHref(items, suffix)}>
          К сравнению ({items.length})
        </a>
      )}
    </div>
  );
}

// A native anchor can navigate before React attaches its click handler. A
// JS-enabled visitor must not lose the tab's selection write in that gap.
const noHydrationEvents = () => () => {};
const hydratedSnapshot = () => true;
const serverSnapshot = () => false;

export function RemoveItem({
  slug,
  items,
  suffix,
  backHref,
}: {
  slug: string;
  items: string[];
  suffix: string;
  backHref: string;
}) {
  const ready = useSyncExternalStore(
    noHydrationEvents,
    hydratedSnapshot,
    serverSnapshot,
  );
  const rest = items.filter((s) => s !== slug);
  const href = rest.length ? comparisonHref(rest, suffix) : backHref;
  if (!ready) {
    // When scripting is disabled there is no tab-store writer to wait for:
    // keep the existing, fully functional URL-based removal.
    return (
      <>
        <span className={styles.removePending} aria-hidden="true">
          <span className={styles.remove}>Убрать</span>
        </span>
        <noscript>
          <a className={styles.remove} href={href}>
            Убрать
          </a>
        </noscript>
      </>
    );
  }
  return (
    <a
      className={styles.remove}
      href={href}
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

export function ComparisonSummary({ suffix }: { suffix: string }) {
  const snapshot = useSyncExternalStore(subscribe, read, () => '');
  const items = validItems(snapshot.split(','));
  if (!items.length) return null;
  return (
    <aside aria-label="Выбранное оборудование" className={styles.summary}>
      <span aria-live="polite">
        Выбрано {items.length} из {limit}
      </span>
      <a href={comparisonHref(items, suffix)}>Открыть сравнение</a>
      <button type="button" onClick={() => save([])}>
        Очистить список
      </button>
    </aside>
  );
}
