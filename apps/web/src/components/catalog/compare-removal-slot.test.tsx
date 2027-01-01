import { runInNewContext } from 'node:vm';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RemoveItem } from './compare-button';
import { comparisonRemovalBootstrap } from './comparison-removal-bootstrap';
import { comparisonStorageKey } from './comparison';

it('renders exactly one accessible native removal URL, not a React-only placeholder', () => {
  const render = (items: string[]) =>
    renderToStaticMarkup(
      <RemoveItem
        slug="model-a"
        items={items}
        suffix=""
        backHref="/catalog#products-heading"
      />,
    );
  const html = render(['model-a', 'model-b']);
  expect(html).toMatch(
    /<a\b[^>]*href="\/catalog\/compare\?item=model-b"[^>]*>Убрать<\/a>/,
  );
  expect(html.match(/<a\b/g)).toHaveLength(1);
  expect(html).toContain('data-stdu-early-compare-remove=""');
  expect(html).not.toMatch(/<noscript|aria-hidden|onclick=/i);
  expect(render(['model-a'])).toContain('href="/catalog#products-heading"');
});

function listener(
  href: string,
  attrs: { target?: string; download?: boolean } = {},
) {
  const location = new URL(
    'https://stdu.invalid/catalog/compare?item=model-a&item=model-b',
  );
  const link = {
    href: new URL(href, location).href,
    target: attrs.target ?? '',
    hasAttribute: () => Boolean(attrs.download),
  };
  class Element {
    closest(selector: string) {
      return selector === 'a[data-stdu-early-compare-remove]' ? link : null;
    }
  }
  const writes: string[][] = [];
  let attached = 0;
  let click: ((event: Record<string, unknown>) => void) | undefined;
  const root = {
    contains: (el: unknown) => el === link,
    addEventListener: (type: string, handler: typeof click) => {
      if (type === 'click') {
        click = handler;
        attached++;
      }
    },
  };
  for (let i = 0; i < 2; i++)
    runInNewContext(comparisonRemovalBootstrap, {
      URL,
      Element,
      location,
      document: { currentScript: { parentElement: root } },
      sessionStorage: {
        setItem: (k: string, v: string) => writes.push([k, v]),
      },
    });
  expect(attached).toBe(1);
  expect(writes).toEqual([]); // a shared URL, reload or Back alone never writes
  return {
    writes,
    fire: (overrides?: Record<string, unknown>) =>
      click!({ button: 0, target: new Element(), ...overrides }),
  };
}

it('commits only the explicit same-tab native action, before React', () => {
  const multi = listener(
    '/catalog/compare?from=listing&item=model-b&item=model-c',
  );
  multi.fire();
  expect(multi.writes).toEqual([[comparisonStorageKey, 'model-b,model-c']]);
  for (const path of [
    '/catalog',
    '/catalog/category/panels?q=x#products-heading',
  ]) {
    const one = listener(path);
    one.fire();
    expect(one.writes).toEqual([[comparisonStorageKey, '']]);
  }
});

it('does not mutate the source tab for other gestures, documents or malformed destinations', () => {
  const l = listener('/catalog/compare?item=model-b');
  for (const e of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { shiftKey: true },
    { button: 1 },
    { defaultPrevented: true },
    { target: null },
  ])
    l.fire(e);
  expect(l.writes).toEqual([]);
  for (const url of [
    'https://other.invalid/catalog',
    '/staff',
    '/catalog/compare?item=model-b&item=model-b',
    '/catalog/compare?item=%2F',
    '/catalog/compare?item=a&item=b&item=c&item=d&item=e',
  ]) {
    const invalid = listener(url);
    invalid.fire();
    expect(invalid.writes).toEqual([]);
  }
  for (const attrs of [{ target: '_blank' }, { download: true }]) {
    const altered = listener('/catalog', attrs);
    altered.fire();
    expect(altered.writes).toEqual([]);
  }
});
