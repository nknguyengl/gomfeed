import { useTranslations } from 'next-intl';
import type { CSSProperties } from 'react';

import { supportLinkProps } from '@/lib/support-link';
import { cn } from '@/lib/utils';

import { CheckTick } from './landing-icons';
import { LoopHost } from './loop-host';

const CHECKS = ['read', 'approved', 'quota', 'hours'] as const;
const CHECKS_DONE = 3;
const QUESTIONS = ['what', 'operator', 'autoPost', 'start', 'safety', 'install', 'sources'] as const;

/** What has to hold before a reply goes out, ticked off one by one. */
function PostChecklist() {
  const t = useTranslations('landing.faq.panel');
  return (
    <div className="ui ui-panel ui-checks" data-scene="checklist">
      <div className="ui-checks__head">
        <div className="ui-title">{t('title')}</div>
        <span className="ui-spacer" />
        <div className="ui-meta" data-checks-count>
          {CHECKS_DONE} / {CHECKS.length}
        </div>
      </div>
      <div className="ui-checks__bar">
        <i data-checks-bar style={{ '--k': CHECKS_DONE / CHECKS.length } as CSSProperties} />
      </div>
      <ul className="ui-checks__list">
        {CHECKS.map((k, i) => (
          <li key={k} className={cn('ui-check', i < CHECKS_DONE && 'is-done')}>
            <span className="ui-check__box">
              <CheckTick />
            </span>
            <span className="ui-check__label">{t(k)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The common questions; the link to ask more shows only where this hub names a place for support. */
export function FaqSection({ supportUrl }: { supportUrl: string | null }) {
  const t = useTranslations('landing');
  return (
    <section className="lp-section lp-grow" id="faq" style={{ '--hm': 2 } as CSSProperties} aria-labelledby="faq-h">
      <div className="lp-wrap">
        <div className="lp-grid lp-grid--top">
          <div className="lp-span-5 lp-stack">
            <h2 id="faq-h">{t('faq.title')}</h2>
            <p className="lp-muted">{t('faq.text')}</p>
            {supportUrl ? (
              <a className="lp-link" {...supportLinkProps(supportUrl)}>
                {t('faq.link')}
              </a>
            ) : null}
            <LoopHost className="lp-panel lp-faq-panel" pauseLabel={t('pause')} playLabel={t('play')}>
              <div className="lp-stage" aria-hidden="true">
                <div className="lp-at-rise lp-fit lp-place-checks">
                  <PostChecklist />
                </div>
              </div>
            </LoopHost>
          </div>
          <div className="lp-span-6 lp-start-7">
            {QUESTIONS.map((k) => (
              <div key={k} className="lp-faq__item">
                <h3>{t(`faq.items.${k}.q`)}</h3>
                <p>{t(`faq.items.${k}.a`)}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
