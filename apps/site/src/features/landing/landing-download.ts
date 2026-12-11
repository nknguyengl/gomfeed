import type { useTranslations } from 'next-intl';

import type { DownloadLabels } from '../download/download-button';

/** The main download button's words, from the landing catalog. */
export function downloadLabels(t: ReturnType<typeof useTranslations<'landing'>>): DownloadLabels {
  return { any: t('way.download'), mac: t('way.mac'), windows: t('way.windows') };
}
