import { getPublicPassports } from '../../lib/catalog/public-documents';
import styles from './catalog.module.css';

export async function PublicPassportDocuments({
  slug,
  retryHref,
}: {
  slug: string;
  retryHref: string;
}) {
  const result = await getPublicPassports(slug);
  if (result.kind === 'available') {
    return (
      <ul className={styles.documentList} aria-label="Опубликованные паспорта">
        {result.passports.map((passport) => (
          <li key={passport.id}>
            {/* Plain attachment link: no Next prefetch, PDF embedding or
                anonymous bytes before the visitor explicitly requests them. */}
            <a
              href={passport.href}
              rel="noreferrer"
              referrerPolicy="no-referrer"
            >
              <span>{passport.displayName}</span>
              <span className={styles.documentAction}>Скачать PDF</span>
            </a>
          </li>
        ))}
      </ul>
    );
  }
  if (result.kind === 'empty')
    return <p>Паспорт изделия пока не опубликован.</p>;
  if (result.kind === 'demo')
    return <p>Публичная документация пока недоступна.</p>;
  if (result.kind === 'unconfigured')
    return (
      <>
        <p>Публичная документация пока недоступна.</p>
        <p>Сервис скачивания документов не настроен.</p>
      </>
    );
  return (
    <>
      <p>
        {result.kind === 'not-found'
          ? 'Документы не найдены: карточка могла измениться.'
          : 'Не удалось получить подтверждённую документацию.'}
      </p>
      <a className={styles.documentRetry} href={retryHref}>
        Обновить документацию
      </a>
    </>
  );
}
