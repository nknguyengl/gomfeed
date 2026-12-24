import { useLocale, useTranslations } from 'next-intl';
import { Fragment } from 'react';

import { LinkButton } from '../../components/link-button';
import { demoHref, downloadHref } from '../../site-links';
import { DownloadButton, OtherSystemsLink } from '../download/download-button';
import { HeroEntrance } from './hero-entrance';
import { HeroFlow } from './hero-flow';
import { downloadLabels } from './landing-download';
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

export function HeroSection() {
  const t = useTranslations('landing');
  const demo = useTranslations('demo');
  const locale = useLocale();
  const title = t('hero.title');
  const download = downloadHref(locale);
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
          <div className="lp-btn-row" data-stats-place="hero">
            <DownloadButton size="lg" labels={downloadLabels(t)} allHref={download} />
            <LinkButton variant="outline" size="lg" href={demoHref(locale)}>
              {demo('open')}
            </LinkButton>
            <a className="lp-text-action" href="#cach-lam">
              {t('hero.secondary')}
            </a>
            <OtherSystemsLink label={t('way.others')} allHref={download} />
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
