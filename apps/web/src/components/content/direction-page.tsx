import type { Metadata } from 'next';
import { PublicLayout } from '../layouts/page-layouts';
import { Breadcrumbs, Container } from '../ui/primitives';
import { getPublicSeoConfig, NO_INDEX_ROBOTS } from '../../lib/seo';
import { directionHref, type Direction } from './directions';
import styles from './direction-page.module.css';

type Kind = 'panels' | 'engineering';

export function directionMetadata(kind: Kind, direction: Direction): Metadata {
  const { origin } = getPublicSeoConfig();
  const pathname = directionHref(kind, direction.slug);
  return {
    title: `${direction.title} | SHOP-STDU`,
    description: direction.description,
    robots: NO_INDEX_ROBOTS,
    ...(origin
      ? { alternates: { canonical: new URL(pathname, origin).href } }
      : {}),
  };
}

export function DirectionPage({
  kind,
  direction,
  directions,
}: {
  kind: Kind;
  direction: Direction;
  directions: readonly Direction[];
}) {
  const panel = kind === 'panels';
  const sectionName = panel ? 'Электрощиты' : 'Инженерные услуги';
  return (
    <PublicLayout>
      <main id="main" tabIndex={-1} className={styles.page}>
        <section className={styles.hero} aria-labelledby="direction-title">
          <Container>
            <Breadcrumbs
              items={[
                { label: 'Главная', href: '/' },
                { label: sectionName, href: `/${kind}` },
                { label: direction.title },
              ]}
            />
            <div className={styles.heroContent}>
              <div>
                <p className={styles.kicker}>
                  {panel ? 'Направление проектирования шкафа' : sectionName}
                </p>
                <h1 id="direction-title">{direction.title}</h1>
                <p>{direction.description}</p>
              </div>
              <aside className={styles.summary}>
                <strong>
                  {panel ? 'Индивидуальная комплектация' : 'Объём работ по ТЗ'}
                </strong>
                <p>
                  {panel
                    ? 'Приведён ориентировочный состав. Модели, количество и технические параметры определяются проектом.'
                    : 'Содержание работ и передаваемые материалы согласуются с заказчиком.'}
                </p>
                <a href="#inputs">Подготовить исходные данные ↓</a>
                <a href="#project-request">К форме запроса ↓</a>
              </aside>
            </div>
          </Container>
        </section>
        <Container className={styles.content}>
          <div className={styles.columns}>
            <div className={styles.sections}>
              <section id="inputs" aria-labelledby="inputs-title">
                <h2 id="inputs-title">Исходные данные</h2>
                <ul>
                  {direction.inputs.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
              <section aria-labelledby="scope-title">
                <h2 id="scope-title">
                  {panel ? 'Ориентировочный состав шкафа' : 'Состав работ'}
                </h2>
                <dl className={styles.scope}>
                  {direction.items.map(([label, detail]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{detail}</dd>
                    </div>
                  ))}
                </dl>
                {panel && (
                  <p className={styles.note}>
                    Утверждённая спецификация с артикулами и количеством пока не
                    опубликована.
                  </p>
                )}
              </section>
              <section aria-labelledby="options-title">
                <h2 id="options-title">
                  {panel ? 'Возможные опции' : 'Варианты работ'}
                </h2>
                <ul>
                  {direction.options.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <p className={styles.note}>
                  Применимость и состав подтверждаются при инженерной
                  проработке.
                </p>
              </section>
              <section aria-labelledby="docs-title">
                <h2 id="docs-title">Документация</h2>
                <ul>
                  {direction.documents.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <p className={styles.note}>
                  Перечень для согласования. Готовые файлы для скачивания пока
                  не опубликованы.
                </p>
              </section>
            </div>
            <aside className={styles.sidebar}>
              <section
                id="project-request"
                className={styles.request}
                aria-labelledby="request-title"
              >
                <h2 id="request-title">Запрос по проекту</h2>
                <p>Подготовьте исходные данные для инженерной оценки.</p>
                <a
                  className={styles.primary}
                  href={`/request-quote?kind=${kind}`}
                >
                  Открыть форму запроса
                </a>
                <p className={styles.note}>
                  Онлайн-отправка пока не включена для публичного сайта.
                </p>
                <a className={styles.link} href="/catalog">
                  Каталог оборудования →
                </a>
              </section>
              <nav className={styles.related} aria-label="Другие направления">
                <h2>Другие направления</h2>
                {directions
                  .filter((item) => item.slug !== direction.slug)
                  .map((item) => (
                    <a key={item.slug} href={directionHref(kind, item.slug)}>
                      {item.title}
                    </a>
                  ))}
                <a href={`/${kind}`}>Все направления</a>
              </nav>
            </aside>
          </div>
        </Container>
      </main>
    </PublicLayout>
  );
}
