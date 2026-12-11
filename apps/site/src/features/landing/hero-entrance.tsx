'use client';

import { useEffect } from 'react';

const EASE = 'cubic-bezier(.22, 1, .36, 1)';

/** The entrance plays once per page load, even when React runs the effect twice in development. */
let started = false;

/**
 * The hero's entrance, once on load: the title rises line by line out of its word masks, then the
 * pill, the lead and each button fade up, while the picture settles from a slight scale. The
 * hero's inline script holds it (`data-enter="pending"`) only when motion is welcome and the
 * visitor is at the top; it lets go by itself after 2.5 s, so a late script never hides the page.
 */
export function HeroEntrance() {
  useEffect(() => {
    const hero = document.querySelector<HTMLElement>('.lp-hero[data-enter="pending"]');
    if (!hero || started) return;
    started = true;
    const anims: Animation[] = [];
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      anims.forEach((a) => a.cancel());
      hero.dataset.enter = 'done';
    };
    setTimeout(finish, 2400);
    // the fonts first, 250ms at most: a line set in the fallback face would break elsewhere
    void Promise.race([document.fonts?.ready, new Promise((r) => setTimeout(r, 250))]).then(() => {
      if (over || hero.dataset.enter !== 'pending') return;
      const words = [...hero.querySelectorAll<HTMLElement>('h1 .lp-word > span')];
      const lines: HTMLElement[][] = [];
      let top: number | null = null;
      for (const w of words) {
        const t = w.getBoundingClientRect().top;
        if (top === null || Math.abs(t - top) > 3) {
          lines.push([]);
          top = t;
        }
        lines[lines.length - 1]!.push(w);
      }
      const lineStep = Math.min(80, 240 / Math.max(1, lines.length - 1));
      lines.forEach((line, k) =>
        line.forEach((w) =>
          anims.push(
            w.animate([{ transform: 'translateY(calc(100% + .2em))' }, { transform: 'none' }], {
              duration: 700,
              delay: 80 + k * lineStep,
              easing: EASE,
              fill: 'both',
            }),
          ),
        ),
      );
      const after = 80 + (lines.length - 1) * lineStep + 220;
      const pill = hero.querySelector<HTMLElement>('.lp-hero__c > .lp-pill');
      const rest = [
        ...hero.querySelectorAll<HTMLElement>('.lp-hero__c > .lp-hero__lead, .lp-hero__c > .lp-btn-row > *'),
      ];
      const fadeUp = (el: HTMLElement, delay: number) => {
        const timing: KeyframeAnimationOptions = { duration: 520, delay, easing: EASE, fill: 'both' };
        anims.push(
          el.animate([{ opacity: 0 }, { opacity: 1 }], timing),
          el.animate([{ transform: 'translateY(0.75rem)' }, { transform: 'none' }], { ...timing, composite: 'add' }),
        );
      };
      if (pill) fadeUp(pill, 40);
      rest.forEach((el, k) => fadeUp(el, after + Math.min(k, 6) * 60));
      // the animations hold the words from here; the CSS hold ends and the picture starts settling
      hero.dataset.enter = 'entering';
      const settle = new Promise((r) => setTimeout(r, 1150));
      void Promise.all([...anims.map((a) => a.finished), settle]).then(finish, finish);
    });
  }, []);
  return null;
}

