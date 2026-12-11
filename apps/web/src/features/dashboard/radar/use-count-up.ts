'use client';

import { useEffect, useRef, useState } from 'react';

import { useReducedMotion } from '@gomfeed/web-kit/use-reduced-motion';

import { MOTION } from './radar-motion';

/** `value`, counted up (or down) from the number shown before whenever it changes. */
export function useCountUp(value: number): number {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const last = useRef(value);
  useEffect(() => {
    const from = last.current;
    if (reduced || from === value) {
      last.current = value;
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = (time: number) => {
      const k = Math.min(1, (time - start) / MOTION.count);
      const n = Math.round(from + (value - from) * (1 - (1 - k) ** 3));
      last.current = n;
      setShown(n);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);
  return reduced ? value : shown;
}
