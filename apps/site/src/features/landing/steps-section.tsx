import { useTranslations } from 'next-intl';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@gomfeed/web-kit/cn';

import { CheckTick, UiIcon } from './landing-icons';
import { LoopHost } from './loop-host';

const bold = (chunks: ReactNode) => <b>{chunks}</b>;
const kbd = (chunks: ReactNode) => <kbd>{chunks}</kbd>;

/** The shop link typed in, and the industries Gom Feed suggests for it. */
function IndustrySearch() {
  const t = useTranslations('landing.steps.search');
  const rows = [
    { label: t.rich('home', { b: bold }), meta: t('best'), sel: true },
    { label: t('kitchen'), meta: t('near'), sel: false },
    { label: t('appliances'), meta: t('near'), sel: false },
  ];
  return (
    <div className="ui ui-panel ui-search" data-scene="search">
      <div className="ui-search__field">
        <UiIcon name="search" />
        <span className="ui-search__q">
          <span data-search-q>facebook.com/cuahang.cuaban</span>
          <i className="ui-search__caret" />
        </span>
      </div>
      <div className="ui-search__group">{t('group')}</div>
      <ul className="ui-search__list">
        {rows.map((r, i) => (
          <li key={i} className={cn('ui-search__row', r.sel && 'is-sel')}>
            <span className="ui-search__ico">
              <UiIcon name={r.sel ? 'tick' : 'circle'} />
            </span>
            <span className="ui-search__t">{r.label}</span>
            <span className="ui-search__m">{r.meta}</span>
          </li>
        ))}
      </ul>
      <div className="ui-search__foot">
        <span>{t.rich('foot', { kbd })}</span>
      </div>
    </div>
  );
}

const SOURCE_ITEMS = ['residents', 'reviews', 'forum', 'threads', 'youtube'] as const;
const SOURCES_DONE = 3;

/** The sources assigned for the industry, ticked off one by one. */
function SourceChecklist() {
  const t = useTranslations('landing.steps.checklist');
  return (
    <div className="ui ui-panel ui-checks" data-scene="checklist">
      <div className="ui-checks__head">
        <div className="ui-title">{t('title')}</div>
        <span className="ui-spacer" />
        <div className="ui-meta" data-checks-count>
          {SOURCES_DONE} / {SOURCE_ITEMS.length}
        </div>
      </div>
      <div className="ui-checks__bar">
        <i data-checks-bar style={{ '--k': SOURCES_DONE / SOURCE_ITEMS.length } as CSSProperties} />
      </div>
      <ul className="ui-checks__list">
        {SOURCE_ITEMS.map((k, i) => (
          <li key={k} className={cn('ui-check', i < SOURCES_DONE && 'is-done')}>
            <span className="ui-check__box">
              <CheckTick />
            </span>
            <span className="ui-check__label">{t(`items.${k}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What reaches the seller: a draft to approve, a reply, the replies posted today. */
function ReviewNotes() {
  const t = useTranslations('landing');
  return (
    <div className="ui ui-notify" data-scene="notify">
      <ul className="ui-notify__list">
        <li className="ui-note">
          <span className="ui-agent ui-note__av" />
          <span className="ui-note__text">
            <span className="ui-note__title">
              {t('steps.notify.draft')}
              <time>{t('time.now')}</time>
            </span>
            <span className="ui-note__body">{t('steps.notify.draftBody')}</span>
          </span>
          <span className="ui-btn ui-btn--sm ui-note__btn">{t('approve')}</span>
        </li>
        <li className="ui-note">
          <span className="ui-avatar ui-note__av" data-tone="3">
            MQ
          </span>
          <span className="ui-note__text">
            <span className="ui-note__title">
              {t('steps.notify.replied')}
              <time>{t('time.minutes', { count: 4 })}</time>
            </span>
            <span className="ui-note__body">{t('steps.notify.repliedBody')}</span>
          </span>
        </li>
        <li className="ui-note">
          <span className="ui-note__ico">
            <UiIcon name="tick" />
          </span>
          <span className="ui-note__text">
            <span className="ui-note__title">
              {t('steps.notify.posted')}
              <time>{t('time.hours', { count: 1 })}</time>
            </span>
            <span className="ui-note__body">{t('steps.notify.postedBody')}</span>
          </span>
        </li>
      </ul>
    </div>
  );
}

const STEPS = [
  { key: 'link', place: 'lp-place-search lp-to-edge', Panel: IndustrySearch },
  { key: 'sources', place: 'lp-place-checks', Panel: SourceChecklist },
  { key: 'review', place: 'lp-place-notify', Panel: ReviewNotes },
] as const;

export function StepsSection() {
  const t = useTranslations('landing');
  return (
    <section
      className="lp-section lp-ground-surface lp-steps"
      id="cach-lam"
      style={{ '--hm': 2 } as CSSProperties}
      aria-labelledby="cach-lam-h"
    >
      <div className="lp-wrap">
        <div className="lp-section-head">
          <h2 id="cach-lam-h">{t('steps.title')}</h2>
        </div>
        <div className="lp-grid">
          {STEPS.map(({ key, place, Panel }, i) => (
            <article key={key} className="lp-card lp-span-4">
              <div className="lp-card__head">
                <span className="lp-step">{i + 1}</span>
              </div>
              <h3>{t(`steps.${key}.title`)}</h3>
              <p>{t(`steps.${key}.text`)}</p>
              <LoopHost className="lp-panel" pauseLabel={t('pause')} playLabel={t('play')}>
                <div className="lp-stage" aria-hidden="true">
                  <div className={cn('lp-at-rise lp-fit', place)}>
                    <Panel />
                  </div>
                </div>
              </LoopHost>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
