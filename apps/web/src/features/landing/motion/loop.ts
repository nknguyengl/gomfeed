/**
 * The loop every animated panel of the landing page runs on. A scene plays one cycle at a time;
 * its waits only count while the panel is on screen, the tab is visible and the visitor has not
 * paused it, so a panel scrolled away or paused stops where it is and goes on from there. Under
 * reduced motion, and on a phone, the scene only shows its finished picture.
 */

export interface LoopApi {
  /** Waits this long, holding while the loop is stopped. Rejects once the loop is destroyed. */
  wait(ms: number): Promise<void>;
  /** Calls `draw` with 0..1 over this long, eased, holding while the loop is stopped. */
  tween(ms: number, draw: (k: number) => void, ease?: (t: number) => number): Promise<void>;
}

export interface Scene {
  /** One cycle; the loop calls it again as soon as it ends. */
  cycle(api: LoopApi): Promise<void>;
  /** Puts the panel back in its finished picture, as the markup has it. */
  still(): void;
  destroy?(): void;
}

export interface LoopControl {
  setPaused(paused: boolean): void;
  destroy(): void;
}

const STOP = Symbol('stop');

/** True when the page should only show finished pictures: reduced motion, or a phone screen. */
export function prefersStill(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return (
    window.matchMedia('(prefers-reduced-motion: reduce)').matches || window.matchMedia('(max-width: 39.9375em)').matches
  );
}

/** Runs `scene` while `root` is on screen. */
export function runLoop(root: Element, scene: Scene): LoopControl {
  if (prefersStill()) {
    scene.still();
    return { setPaused: () => undefined, destroy: () => scene.destroy?.() };
  }
  let visible = false;
  let paused = false;
  let stopped = false;
  const waiting = new Set<() => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const active = () => visible && !paused && !document.hidden && !stopped;
  const wake = () => {
    if (!active()) return;
    const all = [...waiting];
    waiting.clear();
    all.forEach((go) => go());
  };
  const gate = () =>
    new Promise<void>((resolve, reject) => {
      if (stopped) return reject(STOP);
      if (active()) return resolve();
      waiting.add(() => (stopped ? reject(STOP) : resolve()));
    });
  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (stopped) reject(STOP);
        else resolve();
      }, ms);
      timers.add(t);
    });
  const api: LoopApi = {
    async wait(ms) {
      await gate();
      await sleep(ms);
      await gate();
    },
    async tween(ms, draw, ease = (t) => 1 - Math.pow(1 - t, 3)) {
      await gate();
      let spent = 0;
      let last = performance.now();
      while (spent < ms) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const now = performance.now();
        if (active()) spent += now - last;
        last = now;
        if (stopped) throw STOP;
        if (!active()) {
          await gate();
          last = performance.now();
        }
        draw(ease(Math.min(1, spent / ms)));
      }
    },
  };
  const observer = new IntersectionObserver(
    ([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      wake();
    },
    { rootMargin: '6% 0%' },
  );
  observer.observe(root);
  document.addEventListener('visibilitychange', wake);
  void (async () => {
    try {
      await api.wait(600);
      for (;;) await scene.cycle(api);
    } catch (error) {
      if (error !== STOP) throw error;
    }
  })();
  return {
    setPaused(next) {
      paused = next;
      wake();
    },
    destroy() {
      stopped = true;
      observer.disconnect();
      document.removeEventListener('visibilitychange', wake);
      timers.forEach(clearTimeout);
      timers.clear();
      const all = [...waiting];
      waiting.clear();
      all.forEach((go) => go());
      scene.still();
      scene.destroy?.();
    },
  };
}
