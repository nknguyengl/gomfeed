'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { LinkButton } from '@/components/app/link-button';
import { useWorkspace } from '@/providers/workspace-provider';

import { SetupShell } from './setup-shell';
import { type SetupView, stepIndexOf } from './setup-steps';

export interface OnboardingFrameProps {
  view: SetupView;
  heading: string;
  lead?: ReactNode;
  children: ReactNode;
}

/**
 * The setup frame of the wizard that creates its workspace when it saves: the name chosen so far in
 * the bar, and the way out the page gives (back to the list, or sign out). Nothing is created until
 * the save, so leaving keeps nothing.
 */
export function NewWorkspaceFrame({ view, heading, lead, children, name, exit }: OnboardingFrameProps & { name: string | null; exit: ReactNode }) {
  const t = useTranslations('onboarding.setup');
  return (
    <SetupShell title={name ? t('title', { name }) : t('newTitle')} step={stepIndexOf(view)} heading={heading} view={view} lead={lead} exit={exit}>
      {children}
    </SetupShell>
  );
}

/** The setup frame of a workspace's onboarding: its name in the bar, and "Later" back to its Overview, keeping nothing. */
export function OnboardingFrame({ view, heading, lead, children }: OnboardingFrameProps) {
  const t = useTranslations('onboarding.setup');
  const workspace = useWorkspace();
  return (
    <SetupShell
      title={t('title', { name: workspace.name })}
      step={stepIndexOf(view)}
      heading={heading}
      view={view}
      lead={lead}
      exit={
        <LinkButton href={`/w/${workspace.id}`} variant="ghost">
          {t('later')}
        </LinkButton>
      }
    >
      {children}
    </SetupShell>
  );
}
