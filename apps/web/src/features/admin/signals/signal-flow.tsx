'use client';

import { SIGNAL_HOT_SCORE, type SignalRecent } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

import { BrandLogo } from '@/components/app/brand-logo';

import { CountUp } from './count-up';
import type { SignalRoom } from './signal-state';
import { useSignalText } from './signal-text';
import type { SignalListener } from './use-signal-room';

/** Particles in flight at once; a burst of signals still counts at once, only fewer particles fly. */
export const MAX_PARTICLES = 12;
const FLIGHT_MS = 850;
const OUT_Y = [100 / 6, 50, 500 / 6] as const;
const LOG_LINES = 4;

type Tone = 'ok' | 'warn' | 'bad';

const inY = (index: number, count: number) => ((index + 0.5) / count) * 100;
const inPath = (y: number) => `M26 ${y} C36 ${y},34 50,42 50`;
const outPath = (y: number) => `M58 50 C66 50,64 ${y},74 ${y}`;

const toneOf = (severity: SignalRecent['severity']): Tone | undefined => (severity === 'info' ? undefined : severity);

interface FlowProps {
  room: SignalRoom;
  /** No particles, no counting, no beat: reduced motion asked for. */
  still: boolean;
  paused: boolean;
  subscribe: (listener: SignalListener) => () => void;
}

/**
 * The center of the room: the latest signal as a sentence, the stage where reads flow from their
 * channel into the hub and leads flow out, the four steps and the newest lines of the log.
 */
export function SignalFlow({ room, still, paused, subscribe }: FlowProps) {
  const t = useTranslations('admin.signals');
  const format = useFormatter();
  const { eventText, n } = useSignalText();
  const latest = room.recent[0];
  const summary = t('flow.summary', {
    channels: room.channels.length
      ? room.channels.map((c) => t('flow.channelSummary', { channel: c.channel, ok: n(c.reads - c.failed), total: n(c.reads) })).join(', ')
      : t('flow.noChannels'),
    leads: n(room.outs.leads),
    hotLeads: n(room.outs.hotLeads),
    notified: n(room.outs.notified),
  });

  return (
    <section className="sr-panel sr-core" aria-labelledby="sr-flow-title">
      <div className="sr-head">
        <h2 id="sr-flow-title">{t('flow.title')}</h2>
        <small>{t('window', { hours: room.windowHours })}</small>
      </div>
      <p className="sr-reading" aria-hidden>
        {latest ? eventText(latest) : t('flow.waiting')}
        <span className="sr-caret" />
      </p>
      <Stage room={room} still={still} paused={paused} subscribe={subscribe} />
      <p className="sr-only">{summary}</p>
      <div className="sr-steps">
        {(['reads', 'newPosts', 'classified', 'considered'] as const).map((key) => (
          <div key={key}>
            <b className="sr-num">
              <CountUp value={room.steps[key]} still={still} />
            </b>
            <span>{t(`flow.steps.${key}`)}</span>
          </div>
        ))}
      </div>
      <ul className="sr-log" role="log" aria-label={t('flow.recent')}>
        {room.recent.slice(0, LOG_LINES).map((event) => (
          <li key={event.id} data-tone={toneOf(event.severity)}>
            <time dateTime={event.at}>{format.dateTime(new Date(event.at), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })}</time>
            <span>{eventText(event)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stage({ room, still, paused, subscribe }: FlowProps) {
  const t = useTranslations('admin.signals');
  const { n } = useSignalText();
  const points = useRef<HTMLDivElement>(null);
  const orb = useRef<HTMLDivElement>(null);
  const paths = useRef(new Map<string, SVGPathElement>());
  const channels = room.channels;
  const moving = !still && !paused;
  const live = useRef(moving);
  useEffect(() => {
    live.current = moving;
  }, [moving]);

  useEffect(() => {
    const beat = () => {
      const el = orb.current;
      if (!el) return;
      el.removeAttribute('data-beat');
      void el.offsetWidth;
      el.setAttribute('data-beat', '');
    };
    /** Sends one particle along a path; `land` runs when it arrives. Skipped when it cannot fly. */
    const shoot = (key: string, tone: Tone | undefined, land?: () => void) => {
      const path = paths.current.get(key);
      const layer = points.current;
      if (!path || !layer || typeof path.getTotalLength !== 'function' || layer.childElementCount >= MAX_PARTICLES) return land?.();
      const length = path.getTotalLength();
      const dot = document.createElement('i');
      dot.className = 'sr-point';
      if (tone) dot.dataset.tone = tone;
      layer.appendChild(dot);
      const t0 = performance.now();
      requestAnimationFrame(function fly(now) {
        const t = Math.min(1, (now - t0) / FLIGHT_MS);
        const at = path.getPointAtLength(length * t * (2 - t));
        dot.style.left = `${at.x}%`;
        dot.style.top = `${at.y}%`;
        if (t < 1 && dot.isConnected) return void requestAnimationFrame(fly);
        dot.remove();
        land?.();
      });
    };
    return subscribe((event) => {
      if (!live.current || document.visibilityState === 'hidden') return;
      switch (event.kind) {
        case 'read':
          return shoot(`in:${event.channel}`, event.ok ? undefined : event.severity === 'bad' ? 'bad' : 'warn', beat);
        case 'lead':
          beat();
          shoot('out:0', 'ok');
          if (event.score >= SIGNAL_HOT_SCORE) shoot('out:1', 'ok');
          return;
        case 'notice':
          return shoot('out:2', 'ok');
        case 'classify':
        case 'detect':
          return beat();
        default:
          return;
      }
    });
  }, [subscribe]);

  const keep = (key: string) => (el: SVGPathElement | null) => {
    if (el) paths.current.set(key, el);
    else paths.current.delete(key);
  };
  const outs = [
    { key: 'leads', value: room.outs.leads },
    { key: 'hotLeads', value: room.outs.hotLeads },
    { key: 'notified', value: room.outs.notified },
  ] as const;

  return (
    <div className="sr-stage" aria-hidden>
      <svg className="sr-flow" viewBox="0 0 100 100" preserveAspectRatio="none">
        {channels.map((c, i) => (
          <path key={c.channel} ref={keep(`in:${c.channel}`)} d={inPath(inY(i, channels.length))} data-tone={c.state === 'ok' ? undefined : c.state} />
        ))}
        {OUT_Y.map((y, i) => (
          <path key={y} ref={keep(`out:${i}`)} d={outPath(y)} />
        ))}
      </svg>
      <div className="sr-side">
        {channels.map((c) => (
          <div key={c.channel} className="sr-chip">
            <b>
              <BrandLogo name={c.channel} />
              {c.channel}
            </b>
            <span>{t('flow.reads', { ok: n(c.reads - c.failed), total: n(c.reads) })}</span>
          </div>
        ))}
      </div>
      <div ref={points} className="sr-points" data-testid="signal-particles" />
      <div className="sr-orbwrap">
        <div ref={orb} className="sr-orb">
          <i className="sr-sheen" />
          <i className="sr-ripple" />
          <span>HUB</span>
        </div>
      </div>
      <div className="sr-side">
        {outs.map((o) => (
          <div key={o.key} className="sr-chip">
            <strong>
              <CountUp value={o.value} still={still} />
            </strong>
            <span>{t(`flow.outs.${o.key}`)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
