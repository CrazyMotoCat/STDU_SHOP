import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CatalogNavigation from './navigation';

const sections = {
  references: 'Справочники',
  products: 'Товары',
  imports: 'Импорт',
} as const;

describe('M2-ADMIN-01 catalog navigation', () => {
  for (const current of ['products', 'imports', 'references'] as const) {
    it(`marks only ${current} and links to the other sections`, () => {
      const html = renderToStaticMarkup(
        <CatalogNavigation current={current} dirty={false} />,
      );
      expect(html).toContain('aria-label="Разделы каталога"');
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
      expect(html).toContain(`aria-current="page">${sections[current]}</span>`);
      for (const [id, label] of Object.entries(sections)) {
        const href = `href="/staff/catalog/${id}"`;
        if (id === current) expect(html).not.toContain(href);
        else expect(html).toContain(`${href}>${label}</a>`);
      }
    });
  }
});
