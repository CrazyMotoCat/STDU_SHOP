import type { Metadata } from 'next';
import CatalogImportsWorkspace from './workspace';

export const metadata: Metadata = {
  title: 'Импорт | Рабочее место каталога | SHOP-STDU',
  robots: { index: false, follow: false },
};

export default function CatalogImportsPage() {
  return <CatalogImportsWorkspace />;
}
