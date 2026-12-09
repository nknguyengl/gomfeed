'use client';

import { useEffect, useRef } from 'react';

import { prefersStill } from './motion/loop';

/** Every letter scatters from its own fixed place: a small seeded generator, the same on every visit. */
function scatter(n: number) {
  let a = 0x9e3779b1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: n }, (_, i) => ({
    x: (rnd() * 2 - 1) * 1.5,
    y: (0.5 + rnd() * 1.3) * (rnd() < 0.55 ? 1 : -1),
    r: (rnd() * 2 - 1) * 46,
    at: (i / Math.max(1, n - 1)) * 0.5,
  }));
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 5);

/**
 * The promise, set very large: its letters fly into the line as it rises through the screen, the
 * first letters first, and come apart again on the way back up. Scrubbed to the scroll, whole
 * before it reaches the middle of the screen. On phones and under reduced motion it stands still.
 */
export function PromiseTitle({ id, text }: { id: string; text: string }) {
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const h2 = title.current;
    const section = h2?.closest('section');
    if (!h2 || !section || prefersStill()) return;
    const chars = [...h2.querySelectorAll<HTMLElement>('.lp-la-c')];
    const seeds = scatter(chars.length);
    section.classList.add('is-live');
    const draw = () => {
      const vh = window.innerHeight;
      const t = clamp((vh - h2.getBoundingClientRect().top) / Math.max(1, vh * 0.5));
      chars.forEach((c, i) => {
        const k = seeds[i]!;
        const e = easeOutQuint(clamp((t - k.at * 0.6) / 0.4));
        const u = 1 - e;
        const rest = u < 0.002;
        c.style.transform = rest
          ? ''
          : `translate(${(k.x * u).toFixed(3)}em, ${(k.y * u).toFixed(3)}em) rotate(${(k.r * u).toFixed(2)}deg)`;
        c.style.opacity = rest ? '' : (0.08 + 0.92 * e).toFixed(3);
      });
    };
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), draw()));
    };
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          window.addEventListener('scroll', onScroll, { passive: true });
          window.addEventListener('resize', onScroll);
          draw();
        } else {
          window.removeEventListener('scroll', onScroll);
          window.removeEventListener('resize', onScroll);
        }
      },
      { rootMargin: '30% 0%' },
    );
    watch.observe(h2);
    draw();
    return () => {
      watch.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
      chars.forEach((c) => {
        c.style.transform = '';
        c.style.opacity = '';
      });
      section.classList.remove('is-live');
    };
  }, []);

  const words = text.split(/\s+/).filter(Boolean);
  return (
    <h2 ref={title} className="lp-promise__type" id={id} aria-label={text}>
      {words.map((word, w) => (
        <span key={w}>
          <span className="lp-la-w" aria-hidden="true">
            {[...word].map((ch, i) => (
              <span key={i} className="lp-la-c">
                {ch}
              </span>
            ))}
          </span>
          {w < words.length - 1 ? ' ' : null}
        </span>
      ))}
    </h2>
  );
}
