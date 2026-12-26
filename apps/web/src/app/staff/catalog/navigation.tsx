import Link from 'next/link';
import { type ReactNode } from 'react';
import styles from './navigation.module.css';

export type CatalogSection = 'references' | 'products' | 'imports';

const sections = [
  { id: 'references', href: '/staff/catalog/references', label: 'Справочники' },
  { id: 'products', href: '/staff/catalog/products', label: 'Товары' },
  { id: 'imports', href: '/staff/catalog/imports', label: 'Импорт' },
] as const;

type CatalogNavProps = {
  active: CatalogSection;
  guard?: (event: { preventDefault: () => void }) => void;
  onLogout?: () => void;
  logoutDisabled?: boolean;
  className?: string;
  children?: ReactNode;
};

export default function CatalogNav({
  active,
  guard,
  onLogout,
  logoutDisabled = false,
  className,
  children,
}: CatalogNavProps) {
  return (
    <nav
      aria-label="Разделы каталога"
      className={[styles.nav, className].filter(Boolean).join(' ')}
    >
      <ul className={styles.list}>
        {sections.map((item) => (
          <li key={item.id}>
            <Link
              href={item.href}
              onNavigate={guard}
              className={styles.tab}
              aria-current={active === item.id ? 'page' : undefined}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
      <div className={styles.side}>
        {children}
        {onLogout && (
          <button
            className={styles.secondary}
            disabled={logoutDisabled}
            type="button"
            onClick={onLogout}
          >
            Выйти
          </button>
        )}
      </div>
    </nav>
  );
}
