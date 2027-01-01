// Fixed server-rendered source. Do not interpolate a URL, a slug or any other
// request data here. This listener runs from the comparison document itself,
// before any of its links and independently of the React/Next chunks.
import { comparisonStorageKey, limit } from './comparison';

export const comparisonRemovalBootstrap = `(() => {
  const root = document.currentScript?.parentElement;
  if (!root || location.pathname !== '/catalog/compare') return;
  const installed = Symbol.for('stdu.catalog.comparison.native-removal.v1');
  if (root[installed]) return;
  root[installed] = true;
  root.addEventListener('click', (event) => {
    if (location.pathname !== '/catalog/compare' || event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
        event.metaKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[data-stdu-early-compare-remove]');
    if (!link || !root.contains(link) || link.target || link.hasAttribute('download')) return;
    const target = new URL(link.href);
    if (target.origin !== location.origin) return;
    const compare = target.pathname === '/catalog/compare';
    if (!compare && target.pathname !== '/catalog' &&
        !/^\\/catalog\\/category\\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target.pathname)) return;
    const items = compare ? target.searchParams.getAll('item') : [];
    if (items.length > ${limit} || new Set(items).size !== items.length ||
        items.some(s => s.length > 160 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s))) return;
    try { sessionStorage.setItem(${JSON.stringify(comparisonStorageKey)}, items.join(',')); } catch {}
  });
})();`;
