import { useLocale, useTranslations } from 'next-intl';
import { DESKTOP_OSES, DOWNLOAD_ASSETS, installCommand, latestAssetUrl } from '@gomfeed/web-kit/desktop-download';

import { LinkButton } from '../../components/link-button';
import { localePath, SITE_URL } from '../../site-config';
import { demoHref, RELEASES_URL, SOURCE_URL } from '../../site-links';
import { JsonLd, softwareApplication } from '../../structured-data';
import { ActionArrow } from '../landing/landing-icons';
import { LandingFooter } from '../landing/landing-footer';
import { LandingNav } from '../landing/landing-nav';
import { CopyCommand } from './copy-command';
import { OsCard } from './os-card';

import '../landing/landing.css';
import './download.css';

/** What a member's computer runs once the agent is installed; the address is an example to replace. */
export const SETUP_COMMAND = 'gomfeed setup --url https://gomfeed.example.com';

/**
 * The download page: the desktop app for each system, the agent's one-line install, and the way
 * to run Gomfeed on a server. The files come straight from the release host.
 */
export function DownloadPage() {
  const t = useTranslations('download');
  const locale = useLocale();
  const app = useTranslations('landing.meta');
  const demo = useTranslations('demo');
  const copy = { copyLabel: t('cli.copy'), copiedLabel: t('cli.copied') };
  return (
    <div className="landing">
      <JsonLd graph={[softwareApplication(locale, app('description'))]} />
      <LandingNav onHome={false} />
      <main id="top" tabIndex={-1} className="lp-dl">
        <section className="lp-dl-section" aria-labelledby="download-h">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <h1 id="download-h">{t('title')}</h1>
              <p className="lp-dl-lead lp-muted">{t('lead')}</p>
              <p className="lp-dl-demo">
                <span className="lp-muted">{demo('lead')}</span>
                <LinkButton variant="outline" href={demoHref(locale)}>
                  {demo('open')}
                </LinkButton>
              </p>
            </div>
            <h2 className="lp-dl-sr">{t('desktop')}</h2>
            <div className="lp-grid" data-stats-place="download">
              {DESKTOP_OSES.map((os) => (
                <OsCard key={os} os={os}>
                  <div className="lp-dl-card__head">
                    <h3 id={`dl-${os}`}>{t(`${os}.name`)}</h3>
                    <span className="lp-dl-card__match">{t('match')}</span>
                  </div>
                  <p>{t(`${os}.detail`)}</p>
                  <LinkButton size="lg" href={latestAssetUrl(os)}>
                    {t(`${os}.button`)}
                    <ActionArrow />
                  </LinkButton>
                  <span className="lp-dl-file">{DOWNLOAD_ASSETS[os]}</span>
                  {os === 'windows' ? <p className="lp-dl-note">{t('windows.smartScreen')}</p> : null}
                  <p className="lp-dl-links">
                    <a href={latestAssetUrl('checksums')}>
                      {t('checksums')} ({DOWNLOAD_ASSETS.checksums})
                    </a>
                    <a href={RELEASES_URL}>{t('notes')}</a>
                  </p>
                </OsCard>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-dl-section lp-ground-surface" aria-labelledby="cli-h">
          <div className="lp-wrap lp-grid lp-grid--top">
            <div className="lp-span-5 lp-stack">
              <h2 id="cli-h">{t('cli.title')}</h2>
              <p className="lp-muted">{t('cli.text')}</p>
              <a className="lp-link" href={localePath(locale, '/docs/computer-agent/')}>
                {t('cli.guide')}
              </a>
            </div>
            <div className="lp-span-6 lp-start-7 lp-dl-cmds">
              {DESKTOP_OSES.map((os) => (
                <CopyCommand key={os} label={t(`cli.${os}`)} command={installCommand(os, SITE_URL)} statsOs={os} {...copy} />
              ))}
              <CopyCommand label={t('cli.setup')} command={SETUP_COMMAND} {...copy} />
            </div>
          </div>
        </section>

        <section className="lp-dl-section" aria-labelledby="self-h">
          <div className="lp-wrap lp-grid lp-grid--top">
            <div className="lp-span-5 lp-stack">
              <h2 id="self-h">{t('selfHost.title')}</h2>
              <p className="lp-muted">{t('selfHost.text')}</p>
            </div>
            <div className="lp-span-6 lp-start-7 lp-dl-links lp-dl-links--stack">
              <a className="lp-link" href={localePath(locale, '/docs/self-host/quick-start/')}>
                {t('selfHost.compose')}
              </a>
              <a className="lp-link" href={SOURCE_URL}>
                {t('selfHost.repo')}
              </a>
            </div>
          </div>
        </section>
      </main>
      <LandingFooter onHome={false} path="/download/" />
    </div>
  );
}
