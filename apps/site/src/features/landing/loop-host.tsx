'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { cn } from '@gomfeed/web-kit/cn';
import { useReducedMotion } from '@gomfeed/web-kit/use-reduced-motion';

import { prefersStill, runLoop, type LoopControl } from './motion/loop';
import { PauseButton, useOffscreen } from './motion/motion-hold';
import { SCENES, type SceneName } from './motion/scenes';

const STILL_QUERIES = ['(prefers-reduced-motion: reduce)', '(max-width: 39.9375em)'];
function onStillChange(notify: () => void) {
  const lists = STILL_QUERIES.map((q) => window.matchMedia(q));
  lists.forEach((l) => l.addEventListener('change', notify));
  return () => lists.forEach((l) => l.removeEventListener('change', notify));
}

type LoopHostProps = ComponentProps<'div'> & { pauseLabel: string; playLabel: string };

/**
 * A panel that moves: it plays every scene marked `data-scene` inside it while it is on screen,
 * and carries the button that pauses them along with its CSS animations. Its CSS animations also
 * stop while it is off screen. On a phone the scenes stand still, so the button shows there only
 * when CSS animations still run. The scenes work on the markup the server rendered, so the panel
 * reads the same before this script arrives.
 */
export function LoopHost({ pauseLabel, playLabel, children, className, ...props }: LoopHostProps) {
  const root = useRef<HTMLDivElement>(null);
  const loops = useRef<LoopControl[]>([]);
  const [paused, setPaused] = useState(false);
  const pausedNow = useRef(false);
  const still = useSyncExternalStore(onStillChange, prefersStill, () => true);
  const reduced = useReducedMotion();
  const away = useOffscreen(root);
  const [cssMotion, setCssMotion] = useState(false);

  useEffect(() => {
    const host = root.current;
    setCssMotion(Boolean(host && typeof host.getAnimations === 'function' && host.getAnimations({ subtree: true }).length));
  }, [still, reduced]);

  useEffect(() => {
    const host = root.current;
    if (!host || still) return;
    loops.current = [...host.querySelectorAll<HTMLElement>('[data-scene]')].flatMap((el) => {
      const scene = SCENES[el.dataset.scene as SceneName]?.(el);
      return scene ? [runLoop(el, scene)] : [];
    });
    loops.current.forEach((l) => l.setPaused(pausedNow.current));
    return () => {
      loops.current.forEach((l) => l.destroy());
      loops.current = [];
    };
  }, [still]);

  useEffect(() => {
    pausedNow.current = paused;
    loops.current.forEach((l) => l.setPaused(paused));
  }, [paused]);

  return (
    <div ref={root} className={cn(className, (paused || away) && 'lp-paused')} {...props}>
      {children}
      {reduced || (still && !cssMotion) ? null : (
        <PauseButton
          paused={paused}
          onToggle={() => setPaused((p) => !p)}
          pauseLabel={pauseLabel}
          playLabel={playLabel}
        />
      )}
    </div>
  );
}
