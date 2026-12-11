'use client';

import { ChevronDownIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { ErrorDetails } from '@/lib/describe-error';
import { ISSUES_URL, supportLinkProps } from '@/lib/support-link';
import { useOptionalWorkspace } from '@/providers/workspace-provider';

import { CopyButton } from './copy-button';

const LINK_CLASS = 'text-link font-medium underline-offset-4 hover:underline';

/** The lines of the details on screen: the code, the status and the raw message, each labelled. */
function useDetailLines(): (details: ErrorDetails) => string[] {
  const t = useTranslations('errors.details');
  return useCallback(
    (details: ErrorDetails) => [
      ...(details.code ? [t('code', { code: details.code })] : []),
      ...(details.status ? [t('status', { status: details.status })] : []),
      ...(details.detail ? [t('detail', { detail: details.detail })] : []),
    ],
    [t],
  );
}

/**
 * The text "Copy details" puts on the clipboard for a report: the details, when the error showed
 * and on which page. The page is its path only: a query may hold a token (a reset link's).
 */
export function useErrorDetailsText(): (details: ErrorDetails, at: Date) => string {
  const t = useTranslations('errors.details');
  const lines = useDetailLines();
  return useCallback(
    (details: ErrorDetails, at: Date) => [...lines(details), t('time', { time: at.toISOString() }), t('page', { page: location.pathname })].join('\n'),
    [t, lines],
  );
}

/**
 * "Details" under an error's sentence: folded by default, it shows the code, the status and the
 * raw message, with "Copy details" for a report and where to send it: the hub's support link when
 * one is set, the project's issues otherwise.
 */
export function ErrorDetailsToggle({ details }: { details: ErrorDetails }) {
  const t = useTranslations('errors.details');
  const lines = useDetailLines()(details);
  const detailsText = useErrorDetailsText();
  const supportUrl = useOptionalWorkspace()?.supportUrl ?? null;
  // When the error showed, for the report; kept from the first render.
  const [at] = useState(() => new Date());
  if (lines.length === 0) return null;
  return (
    <Collapsible className="flex w-full flex-col items-start gap-2">
      <CollapsibleTrigger className="group/trigger focus-visible:focus-mark inline-flex items-center gap-1 rounded-sm text-xs font-medium underline-offset-4 outline-none hover:underline">
        {t('show')}
        <ChevronDownIcon aria-hidden className="size-3.5 transition-transform group-data-panel-open/trigger:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex w-full flex-col items-start gap-2">
        <ul className="text-foreground font-mono text-xs break-all">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="text-xs">
          {t.rich(supportUrl ? 'helpSupport' : 'helpIssues', {
            link: (chunks) => (
              <a {...supportLinkProps(supportUrl ?? ISSUES_URL)} className={LINK_CLASS}>
                {chunks}
              </a>
            ),
          })}
        </p>
        <CopyButton text={() => detailsText(details, at)} label={t('copy')} />
      </CollapsibleContent>
    </Collapsible>
  );
}
