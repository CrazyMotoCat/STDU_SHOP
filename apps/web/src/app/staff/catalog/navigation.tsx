import Link from 'next/link';
import styles from './navigation.module.css';

const sections = {
  references: 'Справочники',
  products: 'Товары',
  imports: 'Импорт',
};

export default function CatalogNavigation({
  current,
  canLeave,
}: {
  current: keyof typeof sections;
  canLeave: () => boolean;
}) {
  return (
    <nav aria-label="Разделы каталога" className={styles.nav}>
      {Object.entries(sections).map(([id, label]) =>
        id === current ? (
          <span key={id} aria-current="page">
            {label}
          </span>
        ) : (
          <Link
            key={id}
            href={'/staff/catalog/' + id}
            onNavigate={(event) => {
              if (!canLeave()) event.preventDefault();
            }}
          >
            {label}
          </Link>
        ),
      )}
    </nav>
  );
}
