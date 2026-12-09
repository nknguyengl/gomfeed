/** The arrival motion's timings, in ms, and curves; tuned in the radar prototype. */
export const MOTION = {
  ease: 'cubic-bezier(.16,1,.3,1)',
  flightEase: 'cubic-bezier(.55,0,.25,1)',
  blip: 620,
  ping: 1100,
  pingGap: 180,
  core: 640,
  flightDelay: 120,
  flight: 560,
  /** The card starts rising once the spark is this far along its path. */
  landAt: 0.7,
  enter: 420,
  enterDelay: 150,
  ring: 2200,
  leave: 140,
  feedRow: 320,
  feedTint: 1800,
  count: 380,
  claim: 300,
  /** Between two leads that arrive in one read. */
  stagger: 1300,
} as const;

const REDUCED = '(prefers-reduced-motion: reduce)';

/** False when the browser cannot animate or the visitor asked for less motion. */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return false;
  return typeof window.matchMedia !== 'function' || !window.matchMedia(REDUCED).matches;
}

/** `el.animate` that does nothing (and returns null) when motion is not allowed. */
export function play(el: Element | null | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  if (!el || !motionAllowed()) return null;
  return el.animate(keyframes, options);
}

/** The card's tone ring: kept while the eye lands on it, then settled into the card's own shadow. */
export function playEntrance(el: HTMLElement, delay: number, hot: boolean) {
  play(el, [{ opacity: 0, transform: 'translateY(0.625rem)' }, { opacity: 1, transform: 'none' }], {
    duration: MOTION.enter,
    delay,
    easing: MOTION.ease,
    fill: 'backwards',
  });
  const ring = `0 0 0 0.125rem var(${hot ? '--hot' : '--primary'})`;
  play(el, [{ boxShadow: ring }, { boxShadow: ring, offset: 0.7 }, { boxShadow: 'var(--shadow-card)' }], {
    duration: MOTION.ring,
    delay,
    easing: 'ease-out',
    fill: 'backwards',
  });
}
