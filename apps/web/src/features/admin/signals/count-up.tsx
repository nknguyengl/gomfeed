'use client';

import { useFormatter } from 'next-intl';
import { useEffect, useRef } from 'react';

import { formatCount } from '@/lib/format';

const COUNT_MS = 500;

/**
 * A count that runs up to its new value instead of jumping; with `still` (reduced motion) it
 * changes at once. The frames write the text directly, so counting never re-renders the room.
 */
export function CountUp({ value, still }: { value: number; still: boolean }) {
  const format = useFormatter();
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const write = (n: number) => {
      shown.current = n;
      el.textContent = formatCount(format, n);
    };
    const start = shown.current;
    if (still || start === value || typeof requestAnimationFrame !== 'function') {
      write(value);
      return;
    }
    const t0 = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - t0) / COUNT_MS);
      write(Math.round(start + (value - start) * t));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(frame);
      write(value);
    };
  }, [value, still, format]);

  return <span ref={ref} data-value={value} />;
}
