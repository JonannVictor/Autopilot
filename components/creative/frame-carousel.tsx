'use client';

// Carousel of the screens of a story sequence creative: one large 9:16 frame
// at a time, in publish order, with arrows, dots, a counter and touch swipe.
// A single-frame creative never renders this (the panel shows the one image).

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState } from 'react';
import { STORY_SCREEN_ROLES } from '@/lib/content/story';

/** Index after moving `delta` frames, wrapping around both ends. */
export function frameIndexAt(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/** Swipe direction from the horizontal travel: -1 previous, 1 next, 0 none. */
export function swipeDirection(deltaX: number, threshold = 40): -1 | 0 | 1 {
  if (deltaX <= -threshold) return 1;
  if (deltaX >= threshold) return -1;
  return 0;
}

export type CarouselFrame = { imageUrl: string | null; previewUrl: string | null };

export function FrameCarousel({ frames, version }: { frames: CarouselFrame[]; version: number }) {
  const [index, setIndex] = useState(0);
  const touchX = useRef<number | null>(null);
  const count = frames.length;
  const current = Math.min(index, count - 1);
  const frame = frames[current];
  const role = STORY_SCREEN_ROLES[current];
  const move = (delta: number) => setIndex((value) => frameIndexAt(Math.min(value, count - 1), delta, count));

  return (
    <figure
      className="creative-carousel"
      aria-roledescription="carrossel"
      aria-label={`Telas do story, ${count} telas em ordem de publicação`}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') move(-1);
        if (event.key === 'ArrowRight') move(1);
      }}
      onTouchStart={(event) => {
        touchX.current = event.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(event) => {
        const start = touchX.current;
        touchX.current = null;
        const end = event.changedTouches[0]?.clientX;
        if (start === null || end === undefined) return;
        const direction = swipeDirection(end - start);
        if (direction !== 0) move(direction);
      }}
    >
      <div className="creative-carousel-stage">
        <a
          href={frame.imageUrl ?? frame.previewUrl ?? '#'}
          target="_blank"
          rel="noopener noreferrer"
          className="creative-image"
          title={`Abrir a tela ${current + 1} em tamanho real`}
        >
          {/* Signed URL of a private bucket: served as is (no image optimizer). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={current}
            src={frame.previewUrl ?? ''}
            alt={`Criativo v${version}, tela ${current + 1} de ${count}${role ? ` (${role})` : ''}`}
            loading="lazy"
            decoding="async"
            draggable={false}
          />
        </a>
        <button type="button" className="creative-carousel-arrow prev" onClick={() => move(-1)} aria-label="Tela anterior">
          <ChevronLeft size={18} aria-hidden />
        </button>
        <button type="button" className="creative-carousel-arrow next" onClick={() => move(1)} aria-label="Próxima tela">
          <ChevronRight size={18} aria-hidden />
        </button>
        <span className="creative-carousel-counter" aria-hidden>
          {current + 1}/{count}
        </span>
      </div>
      <figcaption className="creative-carousel-caption">
        <span aria-live="polite">
          Tela {current + 1}
          {role ? ` · ${role}` : ''}
        </span>
        <span className="creative-carousel-dots">
          {frames.map((_, dot) => (
            <button
              key={dot}
              type="button"
              className={`creative-carousel-dot${dot === current ? ' active' : ''}`}
              onClick={() => setIndex(dot)}
              aria-label={`Ir para a tela ${dot + 1}`}
              aria-current={dot === current || undefined}
            />
          ))}
        </span>
      </figcaption>
    </figure>
  );
}
