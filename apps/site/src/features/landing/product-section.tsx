import type { CSSProperties } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';
import { cn } from '@gomfeed/web-kit/cn';

import {
  DOCK_LEADS,
  NETWORK_NAMES,
  RADAR_DUST,
  RADAR_FEED,
  RADAR_LEADS,
  RADAR_RIM,
  RADAR_RINGS,
  RADAR_SECTORS,
  RADAR_SOURCES,
  RADAR_TILES,
  radarAngle,
  radarPoint,
  radarRadius,
  radarTag,
} from './landing-data';
import { NetworkLogo } from './landing-icons';
import { LoopHost } from './loop-host';

const leadOf = (key: string) => RADAR_LEADS.find((lead) => lead.key === key)!;
const at = ({ x, y }: { x: number; y: number }): CSSProperties => ({ left: `${x.toFixed(2)}%`, top: `${y.toFixed(2)}%` });

/** How well a lead fits, in a word, as the app's cards say it. */
function Tag({ score }: { score: number }) {
  const t = useTranslations('landing.product.tag');
  const tag = radarTag(score);
  return <span className={cn('ui-tag', `ui-tag--${tag}`)}>{t(tag)}</span>;
}

/** The radar's face: a slice per network, a ring per age, and a dot per lead of the day. */
function RadarFace() {
  const t = useTranslations('landing.product');
  // The face is drawn on a 500-unit box, like the app's.
  const c = 250;
  const rim = (RADAR_RIM / 50) * c;
  const spoke = (angle: number) => {
    const rad = (angle * Math.PI) / 180;
    const p = (r: number) => `${(c + r * Math.sin(rad)).toFixed(1)} ${(c - r * Math.cos(rad)).toFixed(1)}`;
    return `M${p(rim * 0.2)}L${p(rim)}`;
  };
  return (
    <div className="ui-radar__face">
      <svg className="ui-radar__svg" viewBox="0 0 500 500">
        <circle className="ui-radar__disc" cx={c} cy={c} r={rim} />
        {RADAR_RINGS.slice(0, -1).map((ring) => (
          <circle key={ring.key} className="ui-radar__ring" cx={c} cy={c} r={rim * radarRadius(ring.minutes)} />
        ))}
        <path className="ui-radar__spoke" d={RADAR_SECTORS.map((sector) => spoke(sector.from)).join('')} />
        <circle className="ui-radar__rim" cx={c} cy={c} r={rim} />
      </svg>
      <span className="ui-radar__sweep" />
      {RADAR_DUST.map((speck) => (
        <i key={speck.key} className="ui-radar__dust" style={at(speck)} />
      ))}
      {RADAR_RINGS.map((ring) => (
        <span key={ring.key} className={cn('ui-radar__age', `ui-radar__age--${ring.key}`)} style={at(radarPoint(0, ring.minutes))}>
          {t(`rings.${ring.key}`)}
        </span>
      ))}
      {RADAR_SECTORS.map((sector) => {
        const mid = ((sector.from + sector.to) / 2) * (Math.PI / 180);
        const r = RADAR_RIM + 6;
        return (
          <span key={sector.network} className="ui-radar__net" style={at({ x: 50 + r * Math.sin(mid), y: 50 - r * Math.cos(mid) })}>
            {NETWORK_NAMES[sector.network]}
          </span>
        );
      })}
      {RADAR_LEADS.map((lead, i) => {
        const angle = radarAngle(lead);
        return (
          <i
            key={lead.key}
            className={cn('ui-blip', radarTag(lead.score) === 'hot' && 'is-hot', lead.taken && 'is-taken')}
            style={{ ...at(radarPoint(angle, lead.age)), '--s': lead.score / 100, '--a': angle.toFixed(1) } as CSSProperties}
            data-arrive={i === 0 ? '' : undefined}
          />
        );
      })}
      <span className="ui-radar__core">
        <BrandMark />
      </span>
    </div>
  );
}

/** The newest leads as cards: where each was read, what it asks, and what to do with it. */
function Dock() {
  const t = useTranslations('landing.product');
  return (
    <div className="ui-dock">
      <div className="ui-dock__head">
        <b>{t('dock.title')}</b>
        <span>{t('dock.all')}</span>
      </div>
      <ul className="ui-dock__list">
        {DOCK_LEADS.map(({ key, phone, source }, i) => {
          const lead = leadOf(key);
          return (
            <li key={key} className="ui-dock__item" data-arrive-card={i === 0 ? '' : undefined}>
              <div className="ui-dock__clip">
                <div className={cn('ui-card', radarTag(lead.score) === 'hot' && 'is-hot')}>
                  <div className="ui-card__meta">
                    <NetworkLogo name={lead.network} />
                    <span>
                      {NETWORK_NAMES[lead.network]} · {t(`leads.${key}.age`)}
                    </span>
                    <Tag score={lead.score} />
                  </div>
                  <div className="ui-card__who">
                    <b>{lead.name}</b>
                    {i === 0 ? <span className="ui-card__new">{t('card.new')}</span> : null}
                  </div>
                  {source ? <span className="ui-card__src">{t(`leads.${key}.source`)}</span> : null}
                  <p className="ui-card__text">{t(`leads.${key}.text`)}</p>
                  {phone ? <span className="ui-card__phone">{t('card.phone')}</span> : null}
                  <div className="ui-card__acts">
                    <span className="ui-card__act">{t('card.reply')}</span>
                    <span className="ui-card__act ui-card__act--ghost">{t('card.claim')}</span>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What the radar just did, and the sources it listens to. */
function Live() {
  const t = useTranslations('landing.product');
  return (
    <div className="ui-live">
      <div className="ui-live__box">
        <div className="ui-live__head">
          <b>{t('feed.title')}</b>
          <span>{t('feed.listening')}</span>
        </div>
        <ul>
          {RADAR_FEED.map((event, i) => (
            <li key={i} className="ui-live__item" data-arrive-row={i === 0 ? '' : undefined}>
              {event.kind === 'lead' ? (
                <div className="ui-live__row">
                  <span className="ui-live__time">{event.time}</span>
                  <NetworkLogo name={leadOf(event.key).network} />
                  <span className="ui-live__text">
                    <b>{leadOf(event.key).name}</b>: {t(`leads.${event.key}.text`)}
                  </span>
                  <Tag score={leadOf(event.key).score} />
                </div>
              ) : (
                <div className="ui-live__row is-run">
                  <span className="ui-live__time">{event.time}</span>
                  <NetworkLogo name={event.network} />
                  <span className="ui-live__text">{t(`feed.runs.${event.key}`)}</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="ui-live__box">
        <div className="ui-live__head">
          <b>{t('sources.title')}</b>
        </div>
        <ul>
          {RADAR_SOURCES.map((source) => (
            <li key={source.key} className="ui-live__src">
              <NetworkLogo name={source.network} />
              <span className="ui-live__name">
                <b>{t(`sources.rows.${source.key}.name`)}</b>
                <span>{t(`sources.rows.${source.key}.meta`)}</span>
              </span>
              <em>{t(`sources.rows.${source.key}.leads`)}</em>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The app's overview as it opens: the day's number, the radar, and the leads just caught. */
function Overview() {
  const t = useTranslations('landing.product');
  const format = useFormatter();
  const hotOpen = RADAR_LEADS.filter((lead) => radarTag(lead.score) === 'hot' && !lead.taken).length;
  return (
    <div className="ui-ov" data-scene="radar" aria-hidden="true">
      <div className="ui-win__bar">
        <span className="ui-dots">
          <i />
          <i />
          <i />
        </span>
        <span className="ui-win__crumb">
          Gom Feed <i>/</i> <b>{t('crumb')}</b>
        </span>
        <span className="ui-spacer" />
        <span className="ui-ov__live">{t('listening')}</span>
      </div>
      <div className="ui-ov__body">
        <div className="ui-ov__sum">
          <b className="ui-ov__day" data-day>
            {RADAR_LEADS.length}
          </b>
          <span className="ui-ov__say">
            <strong>{t('day.unit')}</strong>
            <span>
              {t.rich('day.hot', {
                count: hotOpen,
                hot: (chunks) => <b>{chunks}</b>,
                n: (chunks) => <span data-hot>{chunks}</span>,
              })}
            </span>
          </span>
          <span className="ui-ov__tiles">
            {RADAR_TILES.map((tile) => (
              <span key={tile.key} className={cn('ui-ov__tile', `ui-ov__tile--${tile.key}`)}>
                <span>{t(`tiles.${tile.key}`)}</span>
                <b>{format.number(tile.value)}</b>
              </span>
            ))}
          </span>
        </div>
        <Dock />
        <div className="ui-radar">
          <RadarFace />
        </div>
        <Live />
      </div>
      <i className="ui-ov__spark" data-spark />
    </div>
  );
}

export function ProductSection() {
  const t = useTranslations('landing');
  return (
    <section className="lp-section" id="san-pham" aria-labelledby="san-pham-h">
      <div className="lp-wrap">
        <div className="lp-grid">
          <h2 className="lp-span-5" id="san-pham-h">
            {t('product.title')}
          </h2>
          <div className="lp-span-6 lp-start-7 lp-stack">
            <p className="lp-muted">{t('product.text')}</p>
            <a className="lp-link" href="#cach-lam">
              {t('product.link')}
            </a>
          </div>
        </div>
        <LoopHost
          className="lp-app ui lp-fill"
          role="group"
          aria-label={t('product.windowLabel')}
          pauseLabel={t('pause')}
          playLabel={t('play')}
        >
          <Overview />
        </LoopHost>
      </div>
    </section>
  );
}
