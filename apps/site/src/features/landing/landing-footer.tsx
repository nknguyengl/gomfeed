import { useLocale, useTranslations } from 'next-intl';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { localePath, otherLocale, type SiteLocale } from '../../site-config';
import { docsHref, downloadHref, homeHref, ISSUES_URL, LICENSE_URL, privacyHref, sectionHref, SOURCE_URL } from '../../site-links';
import { DownloadButton, OtherSystemsLink } from '../download/download-button';
import { FooterLines } from './footer-lines';
import { FooterPause } from './footer-pause';
import { downloadLabels } from './landing-download';

/** The other language's name, in that language, as its link says it. */
const LANGUAGE_NAMES: Record<SiteLocale, string> = { vi: 'Tiếng Việt', en: 'English' };

/**
 * The closing call to action and the site links: the sections, the download, the guides, what the
 * site counts about its visitors, the source code, its license and its issue tracker, and this page (`path`) in the other language.
 * Off the front page (`onHome` false) the section links lead back to it.
 */
export function LandingFooter({ onHome = true, path = '/' }: { onHome?: boolean; path?: string }) {
  const t = useTranslations('landing');
  const locale = useLocale();
  const other = otherLocale(locale);
  const download = downloadHref(locale);
  const section = (id: string) => sectionHref(locale, id, onHome);
  const columns = [
    {
      title: t('footer.product'),
      links: [
        { href: section('san-pham'), label: t('footer.leadList') },
        { href: section('tinh-nang'), label: t('footer.features') },
      ],
    },
    {
      title: t('footer.how'),
      links: [
        { href: section('cach-lam'), label: t('footer.threeSteps') },
        { href: section('loi-hua'), label: t('footer.promise') },
      ],
    },
    {
      title: t('footer.download'),
      links: [{ href: download, label: t('way.download') }],
    },
    {
      title: t('footer.help'),
      links: [
        { href: docsHref(locale), label: t('footer.guides') },
        { href: section('faq'), label: t('footer.faq') },
        { href: section('loi-hua'), label: t('footer.safety') },
        { href: privacyHref(locale), label: t('footer.privacy') },
        { href: SOURCE_URL, label: t('footer.source') },
        { href: ISSUES_URL, label: t('footer.issues') },
      ],
    },
  ];
  return (
    <footer className="lp-footer lp-ground-inverse" id="contact" aria-labelledby="close-h">
      <FooterLines />
      <FooterPause pauseLabel={t('pause')} playLabel={t('play')} />
      <div className="lp-wrap">
        <div className="lp-footer__cta" data-stats-place="footer">
          <div>
            <h2 id="close-h">{t('footer.title')}</h2>
            <p>{t('footer.text')}</p>
            <OtherSystemsLink label={t('way.others')} allHref={download} />
          </div>
          <DownloadButton size="lg" labels={downloadLabels(t)} allHref={download} />
        </div>
        <div className="lp-footer__links">
          <div className="lp-grid">
            <div className="lp-span-4 lp-stack">
              <a className="lp-logo" href={onHome ? '#top' : homeHref(locale)} aria-label={t('home')}>
                <BrandMark />
                Gomfeed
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
              </nav>
              <nav aria-label={t('footer.languageLabel')}>
                <a href={localePath(other, path)} hrefLang={other} lang={other}>
                  {LANGUAGE_NAMES[other]}
                </a>
              </nav>
            </div>
            <span>{t('footer.trademark')}</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
