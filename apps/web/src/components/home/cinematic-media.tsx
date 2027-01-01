'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { useHomeMotion } from './home-motion-frame';
import styles from './cinematic-media.module.css';

export function CinematicMedia({
  imageClassName = '',
}: {
  variant: 'hero';
  imageClassName?: string;
}) {
  const { paused } = useHomeMotion();
  const container = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(true);
  const [frame, setFrame] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const forced = window.matchMedia('(forced-colors: active)');
    const connection = (
      navigator as Navigator & {
        connection?: EventTarget & { saveData?: boolean };
      }
    ).connection;
    const update = () =>
      setEnabled(!reduced.matches && !forced.matches && !connection?.saveData);
    const visibility = () => setVisible(document.visibilityState === 'visible');
    update();
    visibility();
    reduced.addEventListener('change', update);
    forced.addEventListener('change', update);
    connection?.addEventListener('change', update);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      reduced.removeEventListener('change', update);
      forced.removeEventListener('change', update);
      connection?.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    if (!('IntersectionObserver' in window)) {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[0]?.isIntersecting ?? false),
      { rootMargin: '150px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!enabled || !near) setFrame(false);
  }, [enabled, near]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (paused || !visible) element.pause();
    else void element.play().catch(() => {});
  }, [enabled, near, paused, visible, failed]);

  return (
    <div className={styles.media} ref={container}>
      <Image
        alt="Шкаф управления: модули автоматики, релейный ряд и клеммы"
        className={imageClassName}
        fill
        preload
        // The mobile lens extends 32% left; desktop cover needs at least
        // 911px for the 512px minimum hero height at the poster's 16:9 ratio.
        // calc/max keep Next from filtering out the intermediate image widths.
        sizes="(max-width: 760px) calc(132vw + 0px), max(100vw, 911px)"
        src="/images/engineering/hero-control-cinematic.webp"
      />
      {enabled && near && !failed && (!paused || frame) && (
        <video
          aria-hidden="true"
          className={`${styles.video} ${imageClassName} ${frame ? styles.ready : ''}`}
          loop
          muted
          playsInline
          preload="auto"
          ref={video}
          tabIndex={-1}
          onPlaying={() => setFrame(true)}
          onError={() => {
            setFailed(true);
            setFrame(false);
          }}
        >
          <source
            src="/images/engineering/hero-control-film.webm"
            type="video/webm"
          />
          <source
            src="/images/engineering/hero-control-film.mp4"
            type="video/mp4"
          />
        </video>
      )}
    </div>
  );
}
