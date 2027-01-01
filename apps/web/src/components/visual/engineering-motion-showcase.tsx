'use client';

import Image from 'next/image';
import { useState } from 'react';
import { useHomeMotion } from '../home/home-motion-frame';
import styles from './engineering-motion-showcase.module.css';

const stages = [
  {
    id: 'equipment',
    index: '01',
    label: 'Оборудование',
    title: 'Компоненты и обозначения',
    description:
      'Подбор оборудования начинается с точных характеристик и документации на компоненты.',
    alt: 'Условная объёмная схема компонентов на DIN-рейке: защита, реле, питание и вводы-выводы',
    caption: 'Защита и коммутация',
  },
  {
    id: 'panel',
    index: '02',
    label: 'Электрощит',
    title: 'Компоновка шкафа',
    description:
      'Электрощит объединяет аппараты и электрические связи в одной инженерной компоновке.',
    alt: 'Условная объёмная схема шкафа с DIN-рейками, аппаратами и клеммами',
    caption: 'Модули и клеммы',
  },
  {
    id: 'engineering',
    index: '03',
    label: 'Инжиниринг',
    title: 'Структура системы управления',
    description:
      'Система управления связывает контроллер, оборудование и измерительные узлы в общую схему.',
    alt: 'Условная схема контроллера, модулей ввода-вывода, датчика и привода',
    caption: 'Контроллер и интерфейсы',
  },
] as const;
type StageId = (typeof stages)[number]['id'];

export function EngineeringMotionShowcase() {
  const [active, setActive] = useState<StageId>('equipment');
  const { paused } = useHomeMotion();
  const stage = stages.find((item) => item.id === active) ?? stages[0];
  const base = '/images/engineering/illustrations/' + stage.id;
  return (
    <div className="engineering-showcase">
      <div className="engineering-showcase__layout">
        <div className="engineering-showcase__copy">
          <h3 className="engineering-showcase__title">Выберите этап</h3>
          <div
            aria-label="Этапы инженерной схемы"
            className="engineering-showcase__choices"
            role="group"
          >
            {stages.map((item) => (
              <button
                key={item.id}
                type="button"
                className="engineering-showcase__choice"
                aria-pressed={active === item.id}
                onClick={() => setActive(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div
            aria-atomic="true"
            aria-live="polite"
            className="engineering-showcase__summary"
          >
            <div
              className="engineering-showcase__summary-content"
              key={stage.id}
            >
              <span className="engineering-showcase__sequence">
                ЭТАП {stage.index} ИЗ 03
              </span>
              <p className="engineering-showcase__summary-title">
                {stage.title}
              </p>
              <p>{stage.description}</p>
            </div>
          </div>
          <div className="engineering-reference engineering-reference--concept">
            <div className="engineering-reference__media">
              <Image
                alt=""
                width={1448}
                height={1086}
                sizes="(max-width: 760px) 140px, 220px"
                src={
                  '/images/engineering/direction-' + stage.id + '-concept.webp'
                }
              />
            </div>
            <div className="engineering-reference__copy">
              <span>ВИЗУАЛЬНЫЙ КОНЦЕПТ</span>
              <p>{stage.caption}</p>
            </div>
          </div>
          <p className="engineering-showcase__note">
            Условная иллюстрация: это не монтажная схема и не подключённая
            система.
          </p>
        </div>
        <figure className="engineering-showcase__figure">
          <picture className={styles.frame} key={stage.id}>
            <source
              media="(prefers-reduced-motion: reduce), (forced-colors: active), print"
              srcSet={base + '-still.svg'}
            />
            <Image
              alt={'Схема инженерного решения. ' + stage.alt}
              className={styles.art}
              height={440}
              width={760}
              loading="eager"
              unoptimized
              src={base + (paused ? '-still.svg' : '.svg')}
            />
          </picture>
        </figure>
      </div>
    </div>
  );
}
