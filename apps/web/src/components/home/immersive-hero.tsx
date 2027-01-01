import { CatalogSearch } from '../site/catalog-search';
import { CinematicMedia } from './cinematic-media';
import { HomeMotionToggle } from './home-motion-frame';
import styles from './immersive-hero.module.css';

const routes = [
  { index: '01', label: 'Каталог', href: '/catalog' },
  { index: '02', label: 'Электрощиты', href: '/panels' },
  { index: '03', label: 'Проектирование', href: '/engineering' },
] as const;

function RailDrawing() {
  return (
    <svg
      aria-hidden="true"
      className={styles.railDrawing}
      fill="none"
      preserveAspectRatio="xMinYMax slice"
      viewBox="0 0 760 490"
    >
      <g stroke="currentColor" strokeWidth="1">
        <path d="M-48 454 104 302h181l104-104h154L768-27M-42 462 110 310h181l104-104h154L774-19M-36 470 116 318h181l104-104h154L780-11M-30 478 122 326h181l104-104h154L786-3" />
        <path d="m-68 500 109-109h99l37-37h167l102-102h151L806 43M-59 509 50 400h99l37-37h167l102-102h151L815 52" />
        <path d="M-18 25h125l44 44h94M-25 34h125l44 44h65" />
      </g>
      <g fill="currentColor">
        <circle cx="245" cy="69" r="2" />
        <circle cx="209" cy="78" r="2" />
      </g>
    </svg>
  );
}

function PhotoSignal() {
  const trace = 'M6 80H42L70 108H208L246 70H338L374 34H444L474 64H510';
  const returnTrace = 'M6 260H82L106 236H256L294 198H410L444 232H510';

  return (
    <svg
      aria-hidden="true"
      className={styles.photoSignal}
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 516 300"
    >
      <g className={styles.staticTrace}>
        <path d={trace} pathLength="1" vectorEffect="non-scaling-stroke" />
        <path
          d={returnTrace}
          pathLength="1"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx="208" cy="108" r="3" />
        <circle cx="444" cy="232" r="3" />
      </g>
      <path
        className={styles.photoPulse}
        d={trace}
        pathLength="1"
        vectorEffect="non-scaling-stroke"
      />
      <path
        className={`${styles.photoPulse} ${styles.pulseReturn}`}
        d={returnTrace}
        pathLength="1"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Register() {
  return (
    <div aria-hidden="true" className={styles.register}>
      <span className={styles.folio}>Рис. 01</span>
      <i className={styles.ticks} />
      <i className={styles.corner} />
      <PhotoSignal />
      <svg
        aria-hidden="true"
        className={styles.leader}
        fill="none"
        viewBox="0 0 150 56"
      >
        <path d="M6 48h29L71 12h72" pathLength="1" />
        <circle cx="6" cy="48" r="4" />
        <circle cx="143" cy="12" r="2" />
      </svg>
    </div>
  );
}

export function ImmersiveHero() {
  return (
    <section
      aria-labelledby="hero-title"
      className={`${styles.hero} hero-section`}
    >
      <RailDrawing />
      <div className={styles.content}>
        <div className={`${styles.copy} hero-copy`}>
          <p className={styles.kicker}>
            <span aria-hidden="true" className={styles.lamellae} />
            Промышленная автоматизация
          </p>
          <h1 className={styles.title} id="hero-title">
            Оборудование <span>и электрощиты</span>
          </h1>
          <p className={styles.intro}>
            Найдите компонент по артикулу, выберите тип шкафа или посмотрите,
            как проектируют системы управления.
          </p>
        </div>
        <div className={`${styles.tools} hero-tools-area hero-tools`}>
          <CatalogSearch
            label="Поиск оборудования на главной"
            placeholder="Товар, бренд, артикул"
          />
          <nav aria-label="Быстрый переход" className={styles.routes}>
            {routes.map(({ index, label, href }) => (
              <a href={href} key={href}>
                <span aria-hidden="true" className={styles.routeIndex}>
                  {index}
                </span>
                {label}
              </a>
            ))}
          </nav>
          <p className={styles.notice} id="unavailable-actions">
            Загрузка спецификации и запрос КП пока недоступны.
          </p>
          <HomeMotionToggle />
        </div>
      </div>
      <figure className={`${styles.scene} hero-visual`}>
        <div className={styles.lens}>
          <CinematicMedia variant="hero" imageClassName={styles.photo} />
          <span aria-hidden="true" className={styles.atmosphere} />
        </div>
        <Register />
        <figcaption className={styles.caption}>
          <strong>Шкаф управления</strong>
        </figcaption>
      </figure>
    </section>
  );
}
