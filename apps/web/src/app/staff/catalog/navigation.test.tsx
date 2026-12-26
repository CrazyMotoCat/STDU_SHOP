import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CatalogNav from './navigation';

describe('M2-ADMIN-01 unified catalog navigation', () => {
  const guard = () => undefined;

  it('renders all three section links with the active tab marked', () => {
    const html = renderToStaticMarkup(
      <CatalogNav active="products" guard={guard} />,
    );
    expect(html).toContain('/staff/catalog/references');
    expect(html).toContain('/staff/catalog/products');
    expect(html).toContain('/staff/catalog/imports');
    expect(html).toContain('Справочники');
    expect(html).toContain('Товары');
    expect(html).toContain('Импорт');
    expect(html).toContain('aria-current="page"');
  });

  it('marks exactly one section as active', () => {
    const html = renderToStaticMarkup(
      <CatalogNav active="imports" guard={guard} />,
    );
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it('renders a logout control that honors the busy state', () => {
    const html = renderToStaticMarkup(
      <CatalogNav
        active="references"
        onLogout={() => undefined}
        logoutDisabled
      />,
    );
    expect(html).toContain('Выйти');
    expect(html).toContain('disabled');
  });

  it('keeps section-specific links inside the shared navigation', () => {
    const html = renderToStaticMarkup(
      <CatalogNav active="products" guard={guard}>
        <a href="/catalog">Публичный каталог</a>
      </CatalogNav>,
    );
    expect(html).toContain('/catalog');
  });
});
