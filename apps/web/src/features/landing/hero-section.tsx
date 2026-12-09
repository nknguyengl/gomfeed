import { useTranslations } from 'next-intl';
import { Fragment } from 'react';

import { LinkButton } from '@/components/app/link-button';

import { HeroEntrance } from './hero-entrance';
import { HeroFlow } from './hero-flow';
import { type LandingAccess, waysIn } from './landing-access';
import { ActionArrow } from './landing-icons';
import { LoopHost } from './loop-host';

/**
 * Holds the hero before its first paint: run inline as the hero's first child, it marks the hero
 * pending unless motion is unwelcome, the screen is a phone's (where the page stands still and the
 * title must show at once) or the page opened below it, and lets go after 2.5 s.
 */
const HOLD_SCRIPT =
  "(function(){var h=document.currentScript&&document.currentScript.parentElement;if(!h||matchMedia('(prefers-reduced-motion: reduce)').matches||matchMedia('(max-width: 39.9375em)').matches||h.getBoundingClientRect().bottom<0)return;h.dataset.enter='pending';setTimeout(function(){if(h.dataset.enter==='pending')h.dataset.enter='done'},2500)})()";

/** The title set as masked words, so the entrance can raise it line by line. */
function MaskedWords({ text }: { text: string }) {
  const words = text.split(/\s+/).filter(Boolean);
  return words.map((word, i) => (
    <Fragment key={i}>
      <span className="lp-word" aria-hidden="true">
        <span>{word}</span>
      </span>
      {i < words.length - 1 ? ' ' : null}
    </Fragment>
  ));
}

export function HeroSection({ access }: { access: LandingAccess }) {
  const t = useTranslations('landing');
  const { main } = waysIn(access);
  const title = t('hero.title');
  return (
    // the hold script changes data-enter before React hydrates the hero
    <section className="lp-hero" data-enter aria-labelledby="hero-h" suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: HOLD_SCRIPT }} />
      <div className="lp-wrap">
        <div className="lp-hero__c">
          <a className="lp-pill" href="#cach-lam">
            <b>{t('hero.pillTag')}</b>
            <span className="lp-muted">{t('hero.pillText')}</span>
          </a>
          <h1 id="hero-h" aria-label={title}>
            <MaskedWords text={title} />
          </h1>
          <p className="lp-hero__lead">{t('hero.lead')}</p>
          <div className="lp-btn-row">
            <LinkButton size="lg" href={main.href}>
              {t(`way.${main.key}`)}
              <ActionArrow />
            </LinkButton>
            <a className="lp-text-action" href="#cach-lam">
              {t('hero.secondary')}
            </a>
          </div>
        </div>
        <LoopHost
          className="lp-hero__window"
          role="group"
          aria-label={t('hero.flowLabel')}
          pauseLabel={t('pause')}
          playLabel={t('play')}
        >
          <HeroFlow />
        </LoopHost>
      </div>
      <HeroEntrance />
    </section>
  );
}
