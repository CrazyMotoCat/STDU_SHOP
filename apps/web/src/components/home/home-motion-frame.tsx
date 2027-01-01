'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import styles from './home-motion-frame.module.css';

const MotionContext = createContext({ paused: false, toggle: () => {} });

export function HomeMotionFrame({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  return (
    <MotionContext.Provider
      value={{ paused, toggle: () => setPaused((v) => !v) }}
    >
      <main
        className="home-page"
        data-motion={paused ? 'paused' : 'playing'}
        id="main"
        tabIndex={-1}
      >
        {children}
      </main>
    </MotionContext.Provider>
  );
}

export function useHomeMotion() {
  return useContext(MotionContext);
}

export function HomeMotionToggle() {
  const { paused, toggle } = useHomeMotion();
  return (
    <button
      aria-label="Пауза анимации"
      aria-pressed={paused}
      className={styles.toggle}
      onClick={toggle}
      type="button"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
        {paused ? (
          <path d="M5 3.5 12 8l-7 4.5Z" fill="currentColor" />
        ) : (
          <path d="M5.5 3.5v9m5-9v9" stroke="currentColor" strokeWidth="2" />
        )}
      </svg>
      {paused ? 'Анимация на паузе' : 'Пауза анимации'}
    </button>
  );
}
