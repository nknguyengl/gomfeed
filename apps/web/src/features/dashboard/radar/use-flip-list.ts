'use client';

import { type RefObject, useLayoutEffect, useRef } from 'react';

import { MOTION, play } from './radar-motion';

interface Slot {
  el: HTMLElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

function slots(list: HTMLElement): Map<string, Slot> {
  const out = new Map<string, Slot>();
  for (const el of list.querySelectorAll<HTMLElement>(':scope > [data-lead]')) {
    out.set(el.dataset.lead!, { el, x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
  }
  return out;
}

/**
 * Moves the dock's cards when its list changes: a card that stays slides from its old slot, one
 * that wraps to another row fades in at its new slot, one that leaves fades out where it was. A
 * card listed in `entering` is the arrival's to animate, so it is left alone. Positions come from
 * the layout, not the screen, so a scrolled dock or a running animation does not skew them.
 */
export function useFlipList(list: RefObject<HTMLElement | null>, ids: readonly string[], entering: RefObject<ReadonlySet<string>>) {
  const before = useRef<Map<string, Slot> | null>(null);
  const key = ids.join(' ');
  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const prev = before.current;
    const next = slots(root);
    before.current = next;
    if (!prev) return;
    for (const [id, was] of prev) {
      if (next.has(id)) continue;
      // The card is gone from the DOM; a copy fades out in its old slot.
      const ghost = was.el.cloneNode(true) as HTMLElement;
      ghost.setAttribute('aria-hidden', 'true');
      // Not a card any more: the next measure must not count it.
      ghost.removeAttribute('data-lead');
      ghost.inert = true;
      Object.assign(ghost.style, { position: 'absolute', left: `${was.x}px`, top: `${was.y}px`, width: `${was.w}px`, height: `${was.h}px`, margin: '0', pointerEvents: 'none' });
      root.append(ghost);
      const fade = play(ghost, [{ opacity: 1 }, { opacity: 0 }], { duration: MOTION.leave, easing: 'ease-in', fill: 'forwards' });
      if (fade) fade.onfinish = () => ghost.remove();
      else ghost.remove();
    }
    for (const [id, now] of next) {
      const was = prev.get(id);
      if (!was || entering.current.has(id)) continue;
      const dx = was.x - now.x;
      if (Math.abs(was.y - now.y) > 4) {
        play(now.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 280, delay: 120, easing: 'ease-out', fill: 'backwards' });
      } else if (dx) {
        play(now.el, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: MOTION.enter, easing: MOTION.ease });
      }
    }
  }, [list, key, entering]);
}
