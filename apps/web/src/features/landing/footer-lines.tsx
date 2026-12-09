'use client';

import { useEffect, useRef, useState } from 'react';

import { FOOTER_LINES } from './landing-data';

interface Frame {
  w: number;
  h: number;
  /** where every line ends: the call to action's left edge, or its centre when it spans the row */
  x: number;
  y: number;
  /** the button spans the row: lines come in from both sides and end behind it */
  spans: boolean;
}

/** Before the page measures itself: a wide footer with the button at the right, half way down. */
const FALLBACK: Frame = { w: 1440, h: 600, x: 1180, y: 330, spans: false };

function path({ w, h, x, y, spans }: Frame, start: number, i: number) {
  if (!spans) {
    const y0 = start * h;
    return `M0 ${y0} C ${x * 0.45} ${y0}, ${x * 0.55} ${y}, ${x} ${y}`;
  }
  // a narrow footer: the lines stay in a band around the button instead of crossing the links below
  const y0 = y + (start - 0.5) * 1.6 * y;
  const x0 = i % 2 ? w : 0;
  const mid = (x0 + x) / 2;
  return `M${x0} ${y0} C ${mid} ${y0}, ${mid} ${y}, ${x} ${y}`;
}

/**
 * Lines run in from the left (from both sides on a narrow footer) and meet at the footer's call to action, a light travelling along
 * each into the button. The drawing is measured from the footer, so the lines find the button
 * at every width.
 */
export function FooterLines() {
  const svg = useRef<SVGSVGElement>(null);
  const [frame, setFrame] = useState<Frame>(FALLBACK);

  useEffect(() => {
    const footer = svg.current?.closest('footer');
    const cta = footer?.querySelector<HTMLElement>('.lp-footer__cta > a');
    if (!footer || !cta) return;
    const measure = () => {
      const f = footer.getBoundingClientRect();
      const c = cta.getBoundingClientRect();
      const spans = c.width > f.width / 2;
      const next = {
        w: Math.round(f.width),
        h: Math.round(f.height),
        x: Math.round((spans ? c.left + c.width / 2 : c.left) - f.left),
        y: Math.round(c.top + c.height / 2 - f.top),
        spans,
      };
      footer.style.setProperty('--lp-cta-x', `${next.x}px`);
      footer.style.setProperty('--lp-cta-y', `${next.y}px`);
      setFrame(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    observer.observe(cta);
    return () => observer.disconnect();
  }, []);

  return (
    <svg ref={svg} className="lp-footer__lines" viewBox={`0 0 ${frame.w} ${frame.h}`} preserveAspectRatio="none" aria-hidden="true">
      {FOOTER_LINES.map((l, i) => (
        <path key={`b${l.start}`} className="b" d={path(frame, l.start, i)} />
      ))}
      {FOOTER_LINES.map((l, i) => (
        <path
          key={`p${l.start}`}
          className="p"
          pathLength={100}
          d={path(frame, l.start, i)}
          style={{ animationDuration: `${l.duration}s`, animationDelay: `-${l.delay}s` }}
        />
      ))}
    </svg>
  );
}
