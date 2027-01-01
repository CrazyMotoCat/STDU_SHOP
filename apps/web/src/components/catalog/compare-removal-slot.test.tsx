import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RemoveItem } from './compare-button';

it('reserves an inert pre-hydration slot and preserves exactly one no-script removal link', () => {
  const html = renderToStaticMarkup(
    <RemoveItem
      slug="model-a"
      items={['model-a', 'model-b']}
      suffix=""
      backHref="/catalog"
    />,
  );
  const fallback = html.match(/<noscript>(.*?)<\/noscript>/s)?.[1];
  expect(fallback).toMatch(
    /<a\b[^>]*href="\/catalog\/compare\?item=model-b"[^>]*>Убрать<\/a>/,
  );
  expect(html.match(/<a\b/g)).toHaveLength(1);
  const waiting = html.replace(/<noscript>.*?<\/noscript>/s, '');
  expect(waiting).toContain('aria-hidden="true"');
  expect(waiting).toContain('Убрать');
  expect(waiting).not.toMatch(/<(?:a|button)\b|\b(?:href|tabindex|role)=/i);
});
