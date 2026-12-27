import type { Metadata } from 'next';
import Workspace from './workspace';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Редактор страниц | SHOP-STDU',
  robots: { index: false, follow: false },
};
export default function Page() {
  return <Workspace />;
}
