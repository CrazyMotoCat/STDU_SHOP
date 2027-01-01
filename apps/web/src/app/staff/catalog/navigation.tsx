import { useEffect } from 'react';
import {
  availableStaffSections,
  type StaffNavigationSession,
} from '../sections';
import styles from './navigation.module.css';

const sections = {
  references: 'Справочники',
  products: 'Товары',
  imports: 'Импорт',
};

export default function CatalogNavigation({
  current,
  dirty,
  session,
}: {
  current: keyof typeof sections;
  dirty: boolean;
  session: StaffNavigationSession | null;
}) {
  // Document navigation also protects Back, Forward and refresh.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  if (!session) return null;
  const allowed = new Set(availableStaffSections(session).map((s) => s.id));
  return (
    <nav aria-label="Разделы каталога" className={styles.nav}>
      <a href="/staff">Рабочее место</a>
      {Object.entries(sections)
        .filter(([id]) => allowed.has(id))
        .map(([id, label]) =>
          id === current ? (
            <span key={id} aria-current="page">
              {label}
            </span>
          ) : (
            <a key={id} href={'/staff/catalog/' + id}>
              {label}
            </a>
          ),
        )}
    </nav>
  );
}

export function SessionHelp({ message }: { message: string }) {
  if (!message.startsWith('HTTP 401.')) return null;
  return (
    <>
      {' '}
      Ввод остался в этой вкладке.{' '}
      <a href="/staff" target="_blank" rel="noopener noreferrer">
        Войдите повторно в новой вкладке
      </a>{' '}
      и повторите действие здесь.
    </>
  );
}
