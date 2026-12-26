'use client';

import Image from 'next/image';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './catalog.module.css';

type Photo = {
  src: string;
  alt: string;
  width: number;
  height: number;
  role: string;
};
function PhotoViewer({ photo }: { photo: Photo }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const area = viewport.current;
    if (zoom && area) {
      area.scrollLeft = (area.scrollWidth - area.clientWidth) / 2;
      area.scrollTop = (area.scrollHeight - area.clientHeight) / 2;
    }
  }, [zoom]);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setFailed(false);
          setZoom(false);
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Увеличить фото
      </button>
      <dialog
        ref={dialog}
        className={styles.photoDialog}
        aria-label="Просмотр фотографии"
        onClose={(event) => {
          if (!event.currentTarget.open) setOpen(false);
        }}
      >
        <div className={styles.photoToolbar}>
          <button
            type="button"
            disabled={failed}
            aria-pressed={zoom}
            onClick={() => setZoom(!zoom)}
          >
            Масштаб 200%
          </button>
          <button type="button" onClick={() => dialog.current?.close()}>
            Закрыть
          </button>
        </div>
        {open &&
          (failed ? (
            <p role="status">Не удалось загрузить фото</p>
          ) : (
            <div
              ref={viewport}
              className={styles.photoViewport}
              tabIndex={0}
              role="region"
              aria-label="Фотография товара"
              data-zoom={zoom}
            >
              <Image
                src={photo.src}
                alt={photo.alt}
                width={photo.width}
                height={photo.height}
                unoptimized
                onError={() => setFailed(true)}
              />
            </div>
          ))}
      </dialog>
    </>
  );
}

export function DemoProductPhoto({
  images,
  gallery = false,
  compact = false,
  fallback,
}: {
  images: Photo[];
  gallery?: boolean;
  compact?: boolean;
  fallback: ReactNode;
}) {
  const [selected, setSelected] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const visible = images.filter((image) => !failed.includes(image.src));
  const image = visible[selected] ?? visible[0];
  if (!image) return fallback;
  return (
    <div className={styles.demoPhotoGroup}>
      <div
        className={`${styles.demoPhoto} ${compact ? styles.demoPhotoCompact : ''}`}
      >
        <Image
          src={image.src}
          alt={image.alt}
          width={image.width}
          height={image.height}
          unoptimized
          sizes={compact ? '85px' : '(max-width: 760px) 100vw, 40vw'}
          onError={() => {
            setFailed((old) => [...old, image.src]);
            setSelected(0);
          }}
        />
      </div>
      {gallery ? (
        <div
          className={styles.demoPhotoSwitch}
          role="group"
          aria-label="Изображения товара"
        >
          {visible.length > 1 &&
            visible.map((photo, index) => (
              <button
                key={photo.src}
                type="button"
                aria-pressed={image.src === photo.src}
                onClick={() => setSelected(index)}
              >
                {photo.role === 'primary'
                  ? 'Основной вид'
                  : 'Несколько ракурсов'}
              </button>
            ))}
          <PhotoViewer key={image.src} photo={image} />
        </div>
      ) : null}
    </div>
  );
}
