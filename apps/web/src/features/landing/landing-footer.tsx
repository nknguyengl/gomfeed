import { useTranslations } from 'next-intl';

import { BrandMark } from '@gomfeed/web-kit/brand-mark';
import { LinkButton } from '@/components/app/link-button';
import { supportLinkProps } from '@/lib/support-link';

import { FooterPause } from './footer-pause';
import { FooterLines } from './footer-lines';
import { type LandingAccess, LICENSE_URL, SOURCE_URL, waysIn } from './landing-access';
import { ActionArrow } from './landing-icons';

/** The closing call to action and the site links: the sections, the ways in, the guides, the source code and its license. */
export function LandingFooter({ access, supportUrl }: { access: LandingAccess; supportUrl: string | null }) {
  const t = useTranslations('landing');
  const { main, other } = waysIn(access);
  const ways = other ? [main, other] : [main];
  const columns = [
    {
      title: t('footer.product'),
      links: [
        { href: '#san-pham', label: t('footer.leadList') },
        { href: '#tinh-nang', label: t('footer.features') },
      ],
    },
    {
      title: t('footer.how'),
      links: [
        { href: '#cach-lam', label: t('footer.threeSteps') },
        { href: '#loi-hua', label: t('footer.promise') },
      ],
    },
    {
      title: t('footer.account'),
      links: ways.map((w) => ({ href: w.href, label: t(`way.${w.key}`) })),
    },
    {
      title: t('footer.help'),
      links: [
        { href: '/docs', label: t('footer.guides') },
        { href: '#faq', label: t('footer.faq') },
        { href: '#loi-hua', label: t('footer.safety') },
        { href: SOURCE_URL, label: t('footer.source') },
      ],
    },
  ];
  return (
    <footer className="lp-footer lp-ground-inverse" id="contact" aria-labelledby="close-h">
      <FooterLines />
      <FooterPause pauseLabel={t('pause')} playLabel={t('play')} />
      <div className="lp-wrap">
        <div className="lp-footer__cta">
          <div>
            <h2 id="close-h">{t('footer.title')}</h2>
            <p>{t(`footer.text.${access}`)}</p>
          </div>
          <LinkButton size="lg" href={main.href}>
            {t(`way.${main.key}`)}
            <ActionArrow />
          </LinkButton>
        </div>
        <div className="lp-footer__links">
          <div className="lp-grid">
            <div className="lp-span-4 lp-stack">
              <a className="lp-logo" href="#top" aria-label={t('home')}>
                <BrandMark />
                Gom Feed
              </a>
              <p className="lp-footer__lede">{t('footer.lede')}</p>
            </div>
            {columns.map((c) => (
              <div key={c.title} className="lp-span-2 lp-footer__col">
                <h3>{c.title}</h3>
                <ul>
                  {c.links.map((l) => (
                    <li key={l.href + l.label}>
                      <a href={l.href}>{l.label}</a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="lp-footer__legal">
            <div>
              <span>{t('footer.copyright')}</span>
              <nav aria-label={t('footer.linksLabel')}>
                <a href={LICENSE_URL}>{t('footer.license')}</a>
                {supportUrl ? <a {...supportLinkProps(supportUrl)}>{t('footer.support')}</a> : null}
              </nav>
            </div>
            <span>{t('footer.trademark')}</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
