import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { cn } from '@gomfeed/web-kit/cn';

import { HUB_SPOKES, NETWORK_NAMES, STAT_PREV, STAT_VALUES } from './landing-data';
import { NetworkLogo, UiIcon } from './landing-icons';
import { LoopHost } from './loop-host';

/** Gom Feed in the middle, the four networks around it, a comet running in along each line. */
function NetworkHubDiagram({ label }: { label: string }) {
  const paths = HUB_SPOKES.map(({ x, y }) => {
    const c = (x + 50) / 2;
    return `M${x} ${y} C ${c} ${y}, ${c} 50, 50 50`;
  });
  return (
    <div className="lp-dg" role="img" aria-label={label}>
      <svg className="lp-dg__rings" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {[60, 110, 160, 210].map((r) => (
          <circle key={r} cx="200" cy="150" r={r} />
        ))}
      </svg>
      <svg className="lp-dg__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <g>
          {paths.map((d) => (
            <path key={d} className="lp-dg__line" d={d} />
          ))}
        </g>
        <g>
          {paths.map((d) => (
            <path key={d} className="lp-dg__comet" pathLength={100} d={d} />
          ))}
        </g>
      </svg>
      {HUB_SPOKES.map(({ network, x, y }) => (
        <span key={network} className="lp-dg__node" style={{ left: `${x}%`, top: `${y}%` }} aria-hidden="true">
          <NetworkLogo name={network} />
          {NETWORK_NAMES[network]}
        </span>
      ))}
      <span className="lp-dg__node lp-dg__core" style={{ left: '50%', top: '50%' }} aria-hidden="true">
        <UiIcon name="inbox" />
        Gom Feed
      </span>
    </div>
  );
}

const STAT_W = 400;
const STAT_H = 120;

/** The bars as the stat scene draws them at rest, so the chart reads the same before it runs. */
function statBars() {
  const n = STAT_VALUES.length;
  const max = Math.max(...STAT_VALUES, ...STAT_PREV) * 1.08;
  const gap = Math.max(4, Math.min(8, (STAT_W / n) * 0.28));
  const bw = (STAT_W - gap * (n - 1)) / n;
  return STAT_VALUES.map((v, i) => {
    const bh = Math.max(4, (v / max) * (STAT_H - 8));
    return { x: (i * (bw + gap)).toFixed(2), y: (STAT_H - bh).toFixed(2), w: bw.toFixed(2), h: bh.toFixed(2) };
  });
}

function MatchStat() {
  const t = useTranslations('landing.features.stat');
  const today = STAT_VALUES[STAT_VALUES.length - 1]!;
  const delta = today - STAT_VALUES[STAT_VALUES.length - 2]!;
  return (
    <div
      className="ui ui-panel ui-stat is-fill"
      data-scene="stat"
      data-values={STAT_VALUES.join(',')}
      data-prev={STAT_PREV.join(',')}
    >
      <div className="ui-stat__head">
        <div className="ui-stat__top">
          <span className="ui-stat__label">{t('label')}</span>
          <span className="ui-stat__range">
            {t('range')}
            <UiIcon name="chevron" />
          </span>
        </div>
        <div className="ui-stat__line">
          <span className="ui-stat__num">{today}</span>
          <span className="ui-chip ui-chip--plain ui-stat__delta">
            <svg viewBox="0 0 12 12">
              <path d="M6 9.5v-7M3 5.5l3-3 3 3" />
            </svg>
            {t('delta', { count: delta })}
          </span>
          <span className="ui-stat__sub">{t('sub')}</span>
        </div>
      </div>
      <div className="ui-stat__chart">
        <svg className="ui-stat__svg" viewBox={`0 0 ${STAT_W} ${STAT_H}`} preserveAspectRatio="none" data-stat-chart>
          <path className="ui-stat__grid" d="M0 30.5H400M0 60.5H400M0 90.5H400" data-stat-grid />
          <g className="ui-stat__bars">
            {statBars().map((b, i) => (
              <rect key={i} className="ui-stat__bar" rx="3" x={b.x} y={b.y} width={b.w} height={b.h} />
            ))}
          </g>
        </svg>
        <div className="ui-stat__axis">
          <span>{t('axisFirst')}</span>
          <span>{t('axisMid')}</span>
          <span>{t('axisToday')}</span>
        </div>
      </div>
    </div>
  );
}

const TOGGLES = [
  { key: 'daily', on: true },
  { key: 'hours', on: true },
  { key: 'rampUp', on: true },
  { key: 'auto', on: false },
] as const;

/** The posting pace settings; the switches are a picture of the app's, not controls. */
function PacingToggles() {
  const t = useTranslations('landing.features.toggles');
  return (
    <div className="ui ui-panel ui-toggles" data-scene="toggles">
      <div className="ui-head">
        <UiIcon name="shield" className="ui-icon ui-toggles__ico" />
        <div className="ui-title">{t('title')}</div>
        <span className="ui-spacer" />
        <div className="ui-meta" data-tg-count>
          {t('count', { on: TOGGLES.filter((g) => g.on).length, total: TOGGLES.length })}
        </div>
      </div>
      <ul className="ui-toggles__list">
        {TOGGLES.map(({ key, on }) => (
          <li key={key} className="ui-tg">
            <span className="ui-tg__text">
              <span className="ui-tg__label">{t(key)}</span>
              <span className="ui-tg__sub">{t(`${key}Sub`)}</span>
            </span>
            <span className={cn('ui-switch', on && 'is-on')} role="switch" aria-checked={on} aria-label={t(key)}>
              <i />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Matching posts arriving in Telegram and Discord, each with its approve button. */
function ChatAlerts() {
  const t = useTranslations('landing');
  const alerts = [
    { app: 'telegram' as const, score: 92, body: t('features.alerts.ha'), time: t('time.now') },
    { app: 'discord' as const, score: 88, body: t('features.alerts.khang'), time: t('time.minutes', { count: 6 }) },
  ];
  return (
    <div className="ui ui-notify" data-scene="notify">
      <ul className="ui-notify__list">
        {alerts.map((a) => (
          <li key={a.app} className="ui-note">
            <span className="ui-note__ico">
              <NetworkLogo name={a.app} />
            </span>
            <span className="ui-note__text">
              <span className="ui-note__title">
                {t('features.alerts.match', { score: a.score })}
                <time>{a.time}</time>
              </span>
              <span className="ui-note__body">{a.body}</span>
            </span>
            <span className="ui-btn ui-btn--sm ui-note__btn">{t('approve')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FeatureCard({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <article className="lp-card lp-span-6">
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </article>
  );
}

export function FeaturesSection() {
  const t = useTranslations('landing');
  const pause = { pauseLabel: t('pause'), playLabel: t('play') };
  return (
    <section className="lp-section lp-g2 lp-features" id="tinh-nang" aria-labelledby="tinh-nang-h">
      <div className="lp-wrap">
        <div className="lp-group">
          <div className="lp-section-head">
            <h2 id="tinh-nang-h">
              {t('features.title')} <span className="lp-muted">{t('features.titleMuted')}</span>
            </h2>
          </div>
          <div className="lp-grid">
            <FeatureCard title={t('features.read.title')} text={t('features.read.text')}>
              <LoopHost className="lp-panel" {...pause}>
                <NetworkHubDiagram label={t('features.read.alt')} />
              </LoopHost>
            </FeatureCard>
            <FeatureCard title={t('features.filter.title')} text={t('features.filter.text')}>
              <LoopHost className="lp-panel" {...pause}>
                <div className="lp-stage" aria-hidden="true">
                  <div className="lp-at-rise lp-fit lp-to-edge lp-place-stat">
                    <MatchStat />
                  </div>
                </div>
              </LoopHost>
            </FeatureCard>
          </div>
        </div>
        <div className="lp-grid">
          <FeatureCard title={t('features.pace.title')} text={t('features.pace.text')}>
            <LoopHost className="lp-panel" {...pause}>
              <div className="lp-stage" aria-hidden="true">
                <div className="lp-at-right lp-to-edge lp-place-toggles">
                  <PacingToggles />
                </div>
              </div>
            </LoopHost>
          </FeatureCard>
          <FeatureCard title={t('features.telegram.title')} text={t('features.telegram.text')}>
            <LoopHost className="lp-panel" {...pause}>
              <div className="lp-stage" aria-hidden="true">
                <div className="lp-at-rise lp-fit lp-place-alerts">
                  <ChatAlerts />
                </div>
              </div>
            </LoopHost>
          </FeatureCard>
        </div>
      </div>
    </section>
  );
}
