'use client';

import type { Source } from '@gomfeed/contracts';
import { TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { LinkButton } from '@/components/app/link-button';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { failingSources } from '@/data/dashboard-view';
import { useErrorText } from '@/lib/error-text';

/** The error code most failing sources share, so one sentence can say why. */
function mainCode(sources: readonly Source[]): string | null {
  const counts = new Map<string, number>();
  for (const source of sources) {
    const code = source.lastRun?.errorCode;
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * Says above the numbers that sources are failing, and why most of them fail, so a seller sees it
 * before reading counts that look fine. The same count as the sidebar's; nothing when none fails.
 */
export function SourceHealthBanner({ ws, sources }: { ws: string; sources: readonly Source[] }) {
  const t = useTranslations('dashboard.sourceHealth');
  const errorText = useErrorText();
  const failing = failingSources(sources).sources;
  if (failing.length === 0) return null;
  return (
    <Alert variant="warning" aria-label={t('label')}>
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{t('title', { count: failing.length })}</AlertTitle>
      <AlertDescription>{t('reason', { reason: errorText(mainCode(failing)).text })}</AlertDescription>
      <AlertAction>
        <LinkButton variant="outline" href={`/w/${ws}/sources`}>
          {t('open')}
        </LinkButton>
      </AlertAction>
    </Alert>
  );
}
