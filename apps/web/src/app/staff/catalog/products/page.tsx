import type { Metadata } from 'next';
import CatalogProductsWorkspace from './workspace';

export const metadata: Metadata = {
  title: 'Товары | Рабочее место каталога | SHOP-STDU',
  robots: { index: false, follow: false },
};

export default function CatalogProductsPage() {
  return <CatalogProductsWorkspace />;
}
