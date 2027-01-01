import type { Metadata } from 'next';
import StaffHome from './workspace';

export const metadata: Metadata = {
  title: 'Рабочее место сотрудника | SHOP-STDU',
  robots: { index: false, follow: false },
};
export default function Page() {
  return <StaffHome />;
}
