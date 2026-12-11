'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type RefObject, useEffect, useRef, useSyncExternalStore } from 'react';

import type { Channel } from '@gomfeed/contracts';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';
import { useReducedMotion } from '@gomfeed/web-kit/use-reduced-motion';

import { type DustSpeck, type Listening, nowFor, passesFilter, type RadarBlip, radarBlips, type RadarFilter, type RadarLead, type RadarSector, radarTag } from '@/data/radar-view';
import { formatRelative } from '@/lib/format';
import { useChannelName } from '@/lib/source-display';

import { listeningWord } from './listening-chip';
import { RadarBlips } from './radar-blips';
import { RadarFace } from './radar-face';
import { RadarTag } from './radar-tag';
import './radar.css';

/** One turn of the sweep. */
const REV_MS = 4200;
/** How fast a blip's afterglow fades behind the sweep, in degrees. */
const GLOW_DEG = 58;
/** The face is drawn for this width; its labels scale back to their own size at any other. */
const FACE_UNITS = 500;

function onVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

/** False while the tab is hidden. */
function usePageVisible(): boolean {
  return useSyncExternalStore(onVisibility, () => document.visibilityState !== 'hidden', () => true);
}

/**
 * Turns the sweep and lights each blip as it passes, written straight to the elements so React
 * does not render 60 times a second. The blips are read from a live collection, so a frame costs
 * no query. Stops, and puts every glow out, when `running` turns false; starts again where it stopped.
 */
function useSweep(scope: RefObject<HTMLDivElement | null>, sweep: RefObject<HTMLDivElement | null>, running: boolean) {
  const offset = useRef(0);
  useEffect(() => {
    const root = scope.current;
    const arm = sweep.current;
    if (!running || !root || !arm) return;
    const blips = root.getElementsByClassName('radar-blip') as HTMLCollectionOf<HTMLElement>;
    const start = performance.now();
    let frame = 0;
    const turn = (time: number) => {
      const deg = (offset.current + ((time - start) / REV_MS) * 360) % 360;
      arm.style.transform = `rotate(${deg}deg)`;
      for (const blip of blips) {
        const behind = (((deg - Number(blip.dataset.angle)) % 360) + 360) % 360;
        blip.style.setProperty('--g', Math.exp(-behind / GLOW_DEG).toFixed(3));
      }
      frame = requestAnimationFrame(turn);
    };
    frame = requestAnimationFrame(turn);
    return () => {
      cancelAnimationFrame(frame);
      offset.current = (offset.current + ((performance.now() - start) / REV_MS) * 360) % 360;
      for (const blip of blips) blip.style.removeProperty('--g');
    };
  }, [scope, sweep, running]);
}

/** Keeps the face's labels at their own size whatever the radar's width, through `--k`. */
function useLabelScale(scope: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const root = scope.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width;
      if (width) root.style.setProperty('--k', (FACE_UNITS / width).toFixed(3));
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [scope]);
}

export interface RadarStageProps {
  /** The day's leads, newest first; all are drawn, the ones that would overlap as one counted blip. */
  leads: readonly RadarLead[];
  sectors: readonly RadarSector[];
  filter: RadarFilter;
  now: number;
  me: string | null;
  listening: Listening;
  litId: string | null;
  onLight: (id: string | null) => void;
  onOpen: (id: string) => void;
  /** The lead list, where a counted blip leads. */
  leadsHref: (channel?: Channel) => string;
  /** Read posts, drawn as dust behind the blips. */
  dust?: readonly DustSpeck[];
  /** Where a member who may switch sources on goes from the quiet channels' label; without it the label is text. */
  quietHref?: string | null;
}

/** How far from the centre the quiet channels' label sits, in percent of the box: just outside the rim's ticks. */
const QUIET_LABEL_PERCENT = 51.5;

/** The channels nothing listens on, named once beside their slices at the end of the circle. */
function QuietLabel({ sectors, href }: { sectors: readonly RadarSector[]; href: string | null }) {
  const t = useTranslations('dashboard.radar.stage');
  const channelName = useChannelName();
  const quiet = sectors.filter((sector) => sector.quiet);
  if (!quiet.length || quiet.length === sectors.length) return null;
  const names = quiet.map((sector) => channelName(sector.channel));
  const rad = (((quiet[0]!.from + quiet.at(-1)!.to) / 2) * Math.PI) / 180;
  const x = 50 + QUIET_LABEL_PERCENT * Math.sin(rad);
  const style = { left: `${x}%`, top: `${50 - QUIET_LABEL_PERCENT * Math.cos(rad)}%` };
  const side = Math.abs(x - 50) < 6 ? 'top' : x < 50 ? 'left' : 'right';
  const text = quiet.length === 1 ? t('quietOne', { channel: names[0]! }) : t('quietMany', { count: quiet.length });
  const title = quiet.length === 1 ? undefined : names.join(', ');
  return href ? (
    <Link href={href} className="radar-quiet" data-side={side} style={style} title={title}>
      {text}
    </Link>
  ) : (
    <span className="radar-quiet" data-side={side} style={style} title={title}>
      {text}
    </span>
  );
}

/**
 * The radar: the face, the sweep, a blip per lead around the Gom Feed mark, and the lit lead's
 * card. The sweep turns only while the radar listens, the tab shows and motion is welcome; when it
 * does not listen the face fades and says why.
 */
export function RadarStage({ leads, sectors, filter, now, me, listening, litId, onLight, onOpen, leadsHref, dust, quietHref = null }: RadarStageProps) {
  const t = useTranslations();
  const format = useFormatter();
  const scope = useRef<HTMLDivElement>(null);
  const sweep = useRef<HTMLDivElement>(null);
  const visible = usePageVisible();
  const reduced = useReducedMotion();
  const running = listening.state === 'live' && visible && !reduced;
  useSweep(scope, sweep, running);
  useLabelScale(scope);

  const drawn = radarBlips(leads, sectors, now);
  const lit = litId ? (drawn.find((blip) => blip.leads.some((lead) => lead.id === litId)) ?? null) : null;
  const word = listeningWord(listening);
  const note =
    word !== 'live'
      ? t(`dashboard.radar.stage.${word}`)
      : !leads.length
        ? t('dashboard.radar.stage.empty')
        : !leads.some((lead) => passesFilter(lead, filter))
          ? t('dashboard.radar.stage.filteredEmpty')
          : null;

  return (
    <div
      ref={scope}
      role="group"
      aria-label={t('dashboard.radar.stage.label')}
      className="radar-scope"
      data-state={listening.state}
      data-sweep={running ? '' : undefined}
    >
      <RadarFace sectors={sectors} active={filter.channel} dust={dust} />
      <QuietLabel sectors={sectors} href={quietHref} />
      <div ref={sweep} className="radar-sweep" aria-hidden />
      <RadarBlips blips={drawn} filter={filter} now={now} me={me} litId={litId} onLight={onLight} onOpen={onOpen} leadsHref={leadsHref} />
      <BrandMark className="radar-core" />
      {note ? (
        <p role="status" className="radar-note">
          {note}
        </p>
      ) : null}
      {lit ? <RadarTip blip={lit} filter={filter} now={now} format={format} /> : null}
    </div>
  );
}

/**
 * The lit blip in a card beside it: who wrote and what, the tag, the channel and the age; for a
 * counted blip, how many leads it stands for under the filter, how many are hot, and where a click leads.
 */
function RadarTip({ blip, filter, now, format }: { blip: RadarBlip; filter: RadarFilter; now: number; format: ReturnType<typeof useFormatter> }) {
  const t = useTranslations();
  const channelName = useChannelName();
  const passing = blip.leads.filter((lead) => passesFilter(lead, filter));
  const leads = passing.length ? passing : blip.leads;
  const lead = leads[0]!;
  const { x, y } = blip;
  // On the right half the card opens to the left of the blip, so it stays over the face.
  const side = x > 62 ? { right: `${100 - x + 4}%` } : { left: `${x + 4}%` };
  const where = `${channelName(blip.channel)} · ${formatRelative(format, lead.detectedAt, nowFor(lead, now))}`;
  return (
    <div aria-hidden className="radar-tip" style={{ ...side, top: `${Math.max(0, y - 6)}%` }}>
      {leads.length > 1 ? (
        <>
          <b className="block font-semibold">{t('dashboard.radar.stage.group', { count: leads.length })}</b>
          <p>{t('dashboard.radar.stage.groupHint', { hot: leads.filter((l) => radarTag(l.score) === 'hot').length })}</p>
          <span className="text-muted-foreground mt-1.5 block text-xs">{where}</span>
        </>
      ) : (
        <>
          <b className="block font-semibold">{lead.item.author ?? t('common.anonymous')}</b>
          <p>{lead.item.text}</p>
          <div className="mt-1.5 flex items-center gap-2 text-xs">
            <RadarTag score={lead.score} />
            <span className="text-muted-foreground">{where}</span>
          </div>
        </>
      )}
    </div>
  );
}
