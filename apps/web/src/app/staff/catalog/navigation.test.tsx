import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CatalogNavigation from './navigation';
import {
  availableStaffSections,
  parseStaffNavigationSession,
} from '../sections';

const full = {
  permissions: ['catalog.references.read', 'catalog.products.read'],
  passwordChangeRequired: false,
};
describe('permission-scoped catalog navigation', () => {
  for (const current of ['products', 'imports', 'references'] as const) {
    it(
      'marks the active section and preserves the workspace link: ' + current,
      () => {
        const html = renderToStaticMarkup(
          <CatalogNavigation current={current} dirty={false} session={full} />,
        );
        expect(html).toContain('aria-label="Разделы каталога"');
        expect(html.match(/aria-current="page"/g)).toHaveLength(1);
        expect(html).toContain('href="/staff"');
        expect(html).not.toContain('href="/staff/catalog/' + current + '"');
      },
    );
  }
  it('does not expose links without a confirmed, usable session', () => {
    expect(
      renderToStaticMarkup(
        <CatalogNavigation current="products" dirty={false} session={null} />,
      ),
    ).toBe('');
    const limited = renderToStaticMarkup(
      <CatalogNavigation
        current="products"
        dirty={false}
        session={{
          permissions: ['catalog.products.read'],
          passwordChangeRequired: false,
        }}
      />,
    );
    expect(limited).not.toContain('/staff/catalog/references');
    expect(limited).toContain('/staff/catalog/imports');
    expect(
      availableStaffSections({ ...full, passwordChangeRequired: true }),
    ).toEqual([]);
    expect(
      parseStaffNavigationSession({ permissions: ['catalog.products.read'] }),
    ).toBeNull();
    expect(
      parseStaffNavigationSession({ ...full, permissions: [42] }),
    ).toBeNull();
  });
  it('requires both document permissions and accepts either inquiry read scope', () => {
    const ids = (permissions: string[]) =>
      availableStaffSections({
        permissions,
        passwordChangeRequired: false,
      }).map((s) => s.id);
    expect(ids(['catalog.products.documents.v2.read'])).not.toContain(
      'documents',
    );
    expect(
      ids(['catalog.products.read', 'catalog.products.documents.v2.read']),
    ).toContain('documents');
    expect(ids(['inquiries.read_assigned'])).toContain('inquiries');
    expect(ids(['inquiries.read_all'])).toContain('inquiries');
    expect(ids(['suppliers.offers.read'])).not.toContain('offers');
  });
});
