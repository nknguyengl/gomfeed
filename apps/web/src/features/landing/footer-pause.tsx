'use client';

import { useEffect, useRef, useState } from 'react';

import { useReducedMotion } from '@gomfeed/web-kit/use-reduced-motion';

import { PauseButton, useOffscreen } from './motion/motion-hold';

/**
 * The footer's lights run without end, so the footer carries its own pause button; they also stop
 * while the footer is off screen. Under reduced motion the lights are not drawn and the button hides.
 */
export function FooterPause({ pauseLabel, playLabel }: { pauseLabel: string; playLabel: string }) {
  const footer = useRef<HTMLElement | null>(null);
  const button = useRef<HTMLSpanElement>(null);
  const [paused, setPaused] = useState(false);
  // found before the observer below starts: effects run in the order they are declared
  useEffect(() => {
    footer.current = button.current?.closest('footer') ?? null;
  }, []);
  const reduced = useReducedMotion();
  const away = useOffscreen(footer);

  useEffect(() => {
    footer.current?.classList.toggle('lp-paused', paused || away);
  }, [paused, away]);

  return (
    <span ref={button} className="lp-footer__pause">
      {reduced ? null : (
        <PauseButton paused={paused} onToggle={() => setPaused((p) => !p)} pauseLabel={pauseLabel} playLabel={playLabel} />
      )}
    </span>
  );
}
