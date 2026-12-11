import { useLocale, useTranslations } from 'next-intl';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { LinkButton } from '../../components/link-button';
import { docsHref, downloadHref, homeHref, sectionHref, SOURCE_URL } from '../../site-links';
import { LandingNavToggle } from './landing-nav-toggle';

export const NAV_SECTIONS = [
  { id: 'san-pham', key: 'product' },
  { id: 'cach-lam', key: 'how' },
  { id: 'tinh-nang', key: 'features' },
  { id: 'faq', key: 'faq' },
] as const;

/**
 * The bar fixed over the page: the mark, the four sections, the guides, the source code, and the
 * download. Off the front page (`onHome` false) the mark and the sections lead back to it.
 */
export function LandingNav({ onHome = true }: { onHome?: boolean }) {
  const t = useTranslations('landing');
  const locale = useLocale();
  const links = [
    ...NAV_SECTIONS.map((s) => ({ href: sectionHref(locale, s.id, onHome), label: t(`nav.${s.key}`) })),
    { href: docsHref(locale), label: t('nav.docs') },
    { href: SOURCE_URL, label: t('nav.source') },
  ];
  return (
    <header className="lp-nav">
      <div className="lp-wrap lp-nav__bar">
        <a className="lp-skip" href="#top">
          {t('skip')}
        </a>
        <a className="lp-logo" href={onHome ? '#top' : homeHref(locale)} aria-label={t('home')}>
          <BrandMark />
          Gom Feed
        </a>
        <nav className="lp-nav__links" aria-label={t('navLabel')}>
          {links.map((l) => (
            <a key={l.href} className="lp-nav__link" href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
        <div className="lp-nav__actions">
          <LinkButton href={downloadHref(locale)}>{t('way.download')}</LinkButton>
        </div>
        <LandingNavToggle label={t('menu')} navLabel={t('navLabel')} links={links} />
      </div>
    </header>
  );
}
