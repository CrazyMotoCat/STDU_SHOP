import type { Metadata } from 'next';
import DocumentWorkspace from './workspace';

export const metadata: Metadata = {
  title: 'Паспорта товаров | SHOP-STDU',
  robots: { index: false, follow: false },
};

export default function CatalogDocumentsPage() {
  return <DocumentWorkspace />;
}
