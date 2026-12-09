'use client';

import { useTranslations } from 'next-intl';
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

import { holderState, passesFilter, type RadarFilter, type RadarLead, radarTag } from '@/data/radar-view';
import { useChannelName } from '@/lib/source-display';

import { MOTION, motionAllowed, play, playEntrance } from './radar-motion';
import { useRadarArrivals } from './use-radar-arrivals';

export interface ArrivalScene {
  /** Holds the radar stage and the dock; the motion finds a lead's blip by `data-leads` and its card by `data-lead`. */
  scene: RefObject<HTMLElement | null>;
  /** A polite live region; it reads out each arrival and each claim. */
  live: RefObject<HTMLElement | null>;
  leads: readonly RadarLead[] | undefined;
  now: number;
  me: string | null;
  filter: RadarFilter;
}

const center = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });

/**
 * Plays each lead that just arrived: its blip catches and rings, the core turns a beat, a spark
 * flies to the dock and the card rises into the first slot. Leads that arrive together play one
 * after another. A lead outside the filter, a hidden tab or a wish for less motion skips the
 * motion, and the card and blip simply appear; the live region speaks either way. A lead the
 * member just claimed gives its blip a small bounce. Returns the ids whose card is still entering,
 * for the dock to leave alone.
 */
export function useArrivalChoreography({ scene, live, leads, now, me, filter }: ArrivalScene): RefObject<ReadonlySet<string>> {
  const t = useTranslations();
  const channelName = useChannelName();
  const arrivals = useRadarArrivals(leads, now);
  const entering = useRef<Set<string>>(new Set());
  const temps = useRef<Set<Element>>(new Set());
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const holders = useRef<Map<string, string> | null>(null);
  const latest = useRef({ filter, me, t, channelName });
  useLayoutEffect(() => {
    latest.current = { filter, me, t, channelName };
  });

  const later = (ms: number, run: () => void) => {
    const id = setTimeout(() => {
      timers.current.delete(id);
      run();
    }, ms);
    timers.current.add(id);
  };
  const temp = (el: Element, animation: Animation | null) => {
    temps.current.add(el);
    const drop = () => {
      el.remove();
      temps.current.delete(el);
    };
    if (animation) animation.onfinish = drop;
    else drop();
  };

  const key = arrivals.map((lead) => lead.id).join(' ');
  useLayoutEffect(() => {
    if (!arrivals.length) return;
    const { filter, t, channelName } = latest.current;
    const say = (lead: RadarLead) =>
      t('dashboard.radar.announce.arrived', {
        author: lead.item.author ?? t('common.anonymous'),
        channel: channelName(lead.item.channel),
        hot: radarTag(lead.score) === 'hot' ? 'yes' : 'no',
      });
    if (live.current) live.current.textContent = arrivals.map(say).join(' ');
    const root = scene.current;
    if (!root || !motionAllowed() || document.visibilityState === 'hidden') return;
    // Oldest first, so the newest lands last and stays on top of the dock.
    [...arrivals].reverse().forEach((lead, turn) => {
      if (!passesFilter(lead, filter)) return;
      const delay = turn * MOTION.stagger;
      const hot = radarTag(lead.score) === 'hot';
      const blip = root.querySelector<HTMLElement>(`.radar-blip[data-leads~=${JSON.stringify(lead.id)}]`);
      const card = root.querySelector<HTMLElement>(`[data-slot="radar-dock"] > [data-lead=${JSON.stringify(lead.id)}]`);
      if (blip) {
        play(blip, [{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1.6)', opacity: 1, offset: 0.55 }, { transform: 'scale(1)' }], {
          duration: MOTION.blip,
          delay,
          easing: MOTION.ease,
          fill: 'backwards',
        });
        for (const gap of [0, MOTION.pingGap]) {
          const ring = document.createElement('i');
          ring.className = 'radar-ping';
          if (hot) ring.dataset.hot = '';
          ring.style.setProperty('--x', blip.style.getPropertyValue('--x'));
          ring.style.setProperty('--y', blip.style.getPropertyValue('--y'));
          blip.before(ring);
          temp(ring, play(ring, [{ transform: 'scale(.6)', opacity: 0.9 }, { transform: 'scale(6)', opacity: 0 }], { duration: MOTION.ping, delay: delay + gap, easing: MOTION.ease, fill: 'both' }));
        }
        play(root.querySelector('.radar-core svg path:nth-of-type(2)'), [{ transform: 'rotate(0)' }, { transform: 'rotate(-38deg)', offset: 0.35 }, { transform: 'rotate(0)' }], {
          duration: MOTION.core,
          delay,
          easing: MOTION.ease,
        });
      }
      if (!card) return;
      const slot = card.getBoundingClientRect();
      const onScreen = slot.bottom > 0 && slot.top < window.innerHeight;
      let cardDelay = delay + MOTION.flightDelay + MOTION.flight * MOTION.landAt;
      if (blip && onScreen) {
        const from = center(blip.getBoundingClientRect());
        const to = { x: slot.left + 28, y: slot.top + 22 };
        const mid = { x: (from.x + to.x) / 2 - 40, y: Math.min(from.y, to.y) - 60 };
        const at = ({ x, y }: { x: number; y: number }, scale = 1) => `translate(${x}px,${y}px) scale(${scale})`;
        const spark = document.createElement('i');
        spark.className = 'radar-flyer';
        if (hot) spark.dataset.hot = '';
        document.body.append(spark);
        temp(
          spark,
          play(spark, [{ transform: at(from), opacity: 0 }, { transform: at(from), opacity: 1, offset: 0.12 }, { transform: at(mid), offset: 0.5 }, { transform: at(to, 0.5), opacity: 0.9 }], {
            duration: MOTION.flight,
            delay: delay + MOTION.flightDelay,
            easing: MOTION.flightEase,
            fill: 'both',
          }),
        );
      } else {
        // The dock is off screen: no spark to follow, the card just rises when the eye gets there.
        cardDelay = delay + MOTION.enterDelay;
      }
      entering.current.add(lead.id);
      playEntrance(card, cardDelay, hot);
      later(cardDelay + MOTION.ring, () => entering.current.delete(lead.id));
    });
    // Each arrival plays once; the next read's arrivals are a new key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A lead the member just claimed bounces once before it turns hollow, and the claim is spoken.
  useLayoutEffect(() => {
    if (!leads) return;
    const { me, t } = latest.current;
    const next = new Map(leads.map((lead) => [lead.id, holderState(lead, me)]));
    const prev = holders.current;
    holders.current = next;
    if (!prev) return;
    for (const lead of leads) {
      if (next.get(lead.id) !== 'mine' || prev.get(lead.id) !== 'open') continue;
      if (live.current) live.current.textContent = t('dashboard.radar.announce.claimed', { author: lead.item.author ?? t('common.anonymous') });
      const dot = scene.current?.querySelector(`.radar-blip[data-leads~=${JSON.stringify(lead.id)}] .dot`);
      play(dot, [{ transform: 'scale(1)' }, { transform: 'scale(1.35)', offset: 0.4 }, { transform: 'scale(1)' }], { duration: MOTION.claim, easing: MOTION.ease });
    }
  }, [leads, scene, live]);

  useEffect(() => {
    const pending = timers.current;
    const made = temps.current;
    return () => {
      for (const id of pending) clearTimeout(id);
      for (const el of made) el.remove();
      pending.clear();
      made.clear();
    };
  }, []);

  return entering;
}
