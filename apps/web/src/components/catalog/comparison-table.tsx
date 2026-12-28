'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import styles from './compare.module.css';

export function ComparisonTable({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  const region = useRef<HTMLDivElement>(null);
  const [canGoBack, setBack] = useState(false);
  const [canGoForward, setForward] = useState(false);

  useEffect(() => {
    const area = region.current;
    if (!area) return;
    const update = () => {
      setBack(area.scrollLeft > 1);
      setForward(area.scrollLeft + area.clientWidth < area.scrollWidth - 1);
    };
    const observer = new ResizeObserver(update);
    observer.observe(area);
    if (area.firstElementChild) observer.observe(area.firstElementChild);
    area.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      area.removeEventListener('scroll', update);
    };
  }, []);

  function move(direction: -1 | 1) {
    const area = region.current;
    const headers = area?.querySelectorAll('thead th');
    if (!area || !headers?.[0]) return;
    // Keep focus on the stepper at the edge; aria-disabled does not block events.
    // Read the live geometry rather than relying on an asynchronous scroll update.
    if (
      direction < 0
        ? area.scrollLeft <= 1
        : area.scrollLeft + area.clientWidth >= area.scrollWidth - 1
    )
      return;
    const edge = headers[0].getBoundingClientRect().right;
    const offsets = Array.from(headers)
      .slice(1)
      .map((cell) => cell.getBoundingClientRect().left - edge);
    const step =
      direction > 0
        ? offsets.find((offset) => offset > 1)
        : offsets.reverse().find((offset) => offset < -1);
    area.scrollLeft += step ?? direction * area.clientWidth;
  }

  return (
    <>
      {(canGoBack || canGoForward) && (
        <div
          className={styles.stepper}
          role="group"
          aria-label={`Столбцы · ${title}`}
        >
          <button
            type="button"
            aria-controls={id}
            aria-disabled={!canGoBack}
            onClick={() => move(-1)}
          >
            ← Назад
          </button>
          <button
            type="button"
            aria-controls={id}
            aria-disabled={!canGoForward}
            onClick={() => move(1)}
          >
            Далее →
          </button>
        </div>
      )}
      <div
        id={id}
        ref={region}
        className={styles.scroll}
        role="region"
        aria-label={title}
        tabIndex={0}
      >
        {children}
      </div>
    </>
  );
}
