import { useTranslations } from 'next-intl';

import { BrandMark } from '@/components/app/brand-mark';
import { LinkButton } from '@/components/app/link-button';

import { type LandingAccess, SOURCE_URL, waysIn } from './landing-access';
import { LandingNavToggle } from './landing-nav-toggle';

export const NAV_SECTIONS = [
  { id: 'san-pham', key: 'product' },
  { id: 'cach-lam', key: 'how' },
  { id: 'tinh-nang', key: 'features' },
  { id: 'faq', key: 'faq' },
] as const;

/** The bar fixed over the page: the mark, the four sections, the guides, the source code, and the way in. */
export function LandingNav({ access }: { access: LandingAccess }) {
  const t = useTranslations('landing');
  const { main } = waysIn(access);
  const links = [
    ...NAV_SECTIONS.map((s) => ({ href: `#${s.id}`, label: t(`nav.${s.key}`) })),
    { href: '/docs', label: t('nav.docs') },
    { href: SOURCE_URL, label: t('nav.source') },
  ];
  return (
    <header className="lp-nav">
      <div className="lp-wrap lp-nav__bar">
        <a className="lp-skip" href="#top">
          {t('skip')}
        </a>
        <a className="lp-logo" href="#top" aria-label={t('home')}>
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
          <LinkButton href={main.href}>{t(`way.${main.key}`)}</LinkButton>
        </div>
        <LandingNavToggle label={t('menu')} navLabel={t('navLabel')} links={links} />
      </div>
    </header>
  );
}
