'use client';

import { useEffect, useState, type RefObject } from 'react';

/**
 * True while `ref` is off screen or the tab is hidden, so CSS animations inside it can stop where
 * they are. Starts false: until the observer answers, the element counts as seen.
 */
export function useOffscreen(ref: RefObject<Element | null>): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let visible = true;
    const update = () => setAway(!visible || document.hidden);
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = Boolean(entry?.isIntersecting);
        update();
      },
      { rootMargin: '6% 0%' },
    );
    observer.observe(el);
    document.addEventListener('visibilitychange', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, [ref]);
  return away;
}

/** The round button every moving part of the page carries to pause it and play it again. */
export function PauseButton({
  paused,
  onToggle,
  pauseLabel,
  playLabel,
}: {
  paused: boolean;
  onToggle: () => void;
  pauseLabel: string;
  playLabel: string;
}) {
  return (
    <button type="button" className="lp-pause" aria-label={paused ? playLabel : pauseLabel} onClick={onToggle}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {paused ? <path d="M5 3.5v9l7.5-4.5z" /> : <path d="M4.5 3h2.5v10H4.5zM9 3h2.5v10H9z" />}
      </svg>
    </button>
  );
}
