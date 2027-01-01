import Image from 'next/image';
import type { ReactNode } from 'react';
import styles from './home-directions.module.css';

type Direction = {
  id: 'equipment' | 'panels' | 'engineering';
  href: string;
  index: string;
  label: string;
  title: string;
  description: string;
};

const directions = [
  {
    id: 'equipment',
    href: '/catalog',
    index: '01',
    label: 'Компоненты',
    title: 'Оборудование',
    description: 'Каталог с артикулами и техническими характеристиками.',
  },
  {
    id: 'panels',
    href: '/panels',
    index: '02',
    label: 'Сборка',
    title: 'Изготовление электрощитов',
    description: 'Типовые шкафы и сборка по вашему проекту.',
  },
  {
    id: 'engineering',
    href: '/engineering',
    index: '03',
    label: 'Автоматизация',
    title: 'Проектирование и\u00a0программирование',
    description: 'Схемы автоматизации, программы для ПЛК и пусконаладка.',
  },
] as const satisfies readonly Direction[];

function Arrow() {
  return (
    <svg aria-hidden="true" viewBox="0 0 28 20" fill="none">
      <path d="M1 10h24m-8-8 8 8-8 8" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}

// Registration marks on a study plate, not a wiring diagram or measured product data.
function PartsBackdrop() {
  return (
    <svg
      aria-hidden="true"
      className={styles.guides}
      viewBox="0 0 700 300"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      stroke="currentColor"
    >
      <g opacity=".55">
        <path d="M-30 246H725M-25 256H725M-15 266H725" />
        <path
          d="M75 340 333-40M265 340 523-40M490 340 748-40"
          strokeDasharray="3 7"
        />
        <ellipse
          cx="384"
          cy="179"
          rx="268"
          ry="93"
          transform="rotate(-10 384 179)"
        />
      </g>
      <path d="M47 135h14m-7-7v14m581 58h14m-7-7v14M86 236v20m-7-13h14" />
    </svg>
  );
}

function Plate({
  direction,
  children,
}: {
  direction: Direction;
  children: ReactNode;
}) {
  const { id, href, index, label, title, description } = direction;
  const titleId = `direction-${id}-title`;
  const descriptionId = `direction-${id}-description`;

  return (
    <a
      aria-describedby={descriptionId}
      aria-labelledby={titleId}
      className={`${styles.plate} ${styles[id]}`}
      href={href}
      id={id}
    >
      {children}
      <span className={styles.index} aria-hidden="true">
        <b>{index}</b>
        <i />
        {label}
      </span>
      <span className={styles.arrow} aria-hidden="true">
        <Arrow />
      </span>
      <div className={styles.caption}>
        <h3 id={titleId}>{title}</h3>
        <p id={descriptionId}>{description}</p>
      </div>
    </a>
  );
}

export function HomeDirections() {
  return (
    <section
      aria-labelledby="directions-title"
      className={styles.section}
      id="directions"
    >
      <div className={styles.inner}>
        <div className={styles.chapter}>
          <span>Основные направления</span>
          <span aria-hidden="true" className={styles.chapterRule} />
          <span aria-hidden="true">01 — 03</span>
        </div>
        <header className={styles.heading}>
          <h2 id="directions-title">
            Оборудование <span>и услуги</span>
          </h2>
          <p>
            Начните с того, что уже есть: артикула, схемы щита или задачи на
            автоматизацию.
          </p>
        </header>
        <div className={styles.spread}>
          <Plate direction={directions[0]}>
            <div className={styles.partsArt}>
              <PartsBackdrop />
              <div className={styles.partsImage}>
                <Image
                  alt=""
                  fill
                  sizes="(max-width: 748px) 71vw, (max-width: 1439px) 38vw, 524px"
                  src="/images/engineering/direction-equipment-concept.webp"
                />
              </div>
            </div>
          </Plate>
          <Plate direction={directions[1]}>
            <div className={styles.cabinetArt}>
              <Image
                alt=""
                fill
                sizes="(max-width: 748px) calc(100vw - 2rem), (max-width: 1439px) 46vw, 610px"
                src="/images/engineering/direction-panel-concept.webp"
              />
            </div>
          </Plate>
          <Plate direction={directions[2]}>
            <div className={styles.controlArt}>
              <Image
                alt=""
                fill
                sizes="(max-width: 624px) calc(100vw - 2rem), (max-width: 1439px) 50vw, 670px"
                src="/images/engineering/direction-engineering-concept.webp"
              />
            </div>
          </Plate>
        </div>
      </div>
    </section>
  );
}
