'use client';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { cn } from '@/lib/utils';
import { CheckIcon, ChevronLeftIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { SETUP_STEPS } from './setup-steps';

type RailState = 'done' | 'active' | 'waiting';

interface SetupShellProps {
  /** The bar's title: the frame's purpose, and the workspace once there is one. */
  title: string;
  /** The 0-based index in `SETUP_STEPS` of the step on screen. */
  step: number;
  heading: string;
  /**
   * The screen within the step, such as `research`. Focus moves to the heading when it changes, not
   * when only the heading's text does, so a live count in the heading does not keep taking focus.
   */
  view?: string;
  lead?: ReactNode;
  /** The bar's end, such as the link that leaves setup for later. */
  exit?: ReactNode;
  children: ReactNode;
}

/**
 * Setup mode: a slim bar, the five steps in a rail at the side, and the step's own heading and
 * content beside them, with no app sidebar. Below `lg` the rail folds into the "Step N/5" line
 * above the heading. A new step or view moves focus to the heading, so a screen reader hears where it went.
 */
export function SetupShell({ title, step, heading, view, lead, exit, children }: SetupShellProps) {
  const t = useTranslations('onboarding.setup');
  const tc = useTranslations('common');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step, view]);
  const current = SETUP_STEPS[step] ?? SETUP_STEPS[0];

  return (
    <div className="flex min-h-svh flex-col">
      <header className="bg-card border-border flex h-15 flex-none items-center justify-between gap-4 border-b px-4 sm:px-8">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="flex flex-none items-center gap-2 text-sm font-semibold">
            <BrandMark className="size-6" />
            {tc('appName')}
          </span>
          <span aria-hidden className="bg-border h-5 w-px flex-none" />
          <span className="text-muted-foreground truncate text-sm">{title}</span>
        </div>
        {exit ? <div className="flex flex-none items-center">{exit}</div> : null}
      </header>
      <div className="mx-auto flex w-full max-w-310 flex-1 flex-col gap-8 px-4 pt-8 pb-12 sm:px-8 sm:pt-10 lg:flex-row lg:items-start lg:gap-12">
        <aside className="hidden w-60 flex-none flex-col gap-7 lg:flex">
          <ol aria-label={t('rail')} className="flex flex-col">
            {SETUP_STEPS.map((key, index) => {
              const state: RailState = index < step ? 'done' : index === step ? 'active' : 'waiting';
              return (
                <li key={key} className="flex gap-3" data-state={state} aria-current={state === 'active' ? 'step' : undefined}>
                  <div className="flex flex-none flex-col items-center">
                    <span
                      className={cn(
                        'inline-flex size-7 items-center justify-center rounded-full text-xs font-semibold ring-2 ring-inset',
                        state === 'done' && 'bg-primary text-primary-foreground ring-primary',
                        state === 'active' && 'bg-primary/10 text-link ring-primary',
                        state === 'waiting' && 'bg-card text-muted-foreground ring-border',
                      )}
                    >
                      {state === 'done' ? <CheckIcon aria-hidden className="size-4" /> : index + 1}
                    </span>
                    {index < SETUP_STEPS.length - 1 ? (
                      <span aria-hidden className={cn('my-1 min-h-5 w-px flex-1', state === 'done' ? 'bg-primary' : 'bg-border')} />
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-0.5 pt-1 pb-4.5">
                    <span className={cn('text-body', state === 'active' ? 'font-semibold' : 'font-medium', state === 'waiting' && 'text-muted-foreground')}>
                      {t(`steps.${key}.title`)}
                    </span>
                    <span className="text-muted-foreground text-sm">{t(`steps.${key}.description`)}</span>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="text-muted-foreground border-border border-t pt-4 text-sm">{t('foot')}</p>
        </aside>
        <main id="main-content" className="flex min-w-0 flex-1 flex-col gap-7">
          <div className="flex flex-col gap-2.5">
            <span className="text-link text-sm font-medium">
              {t('counter', { n: step + 1, total: SETUP_STEPS.length })}
              <span className="lg:hidden"> · {t(`steps.${current}.title`)}</span>
            </span>
            <h1 ref={headingRef} tabIndex={-1} className="text-display font-medium tracking-[-0.01em] outline-none">
              {heading}
            </h1>
            {lead ? <p className="text-muted-foreground max-w-155 text-body">{lead}</p> : null}
          </div>
          {children}
        </main>
      </div>
    </div>
  );
}

interface SetupActionsProps {
  /** Goes one step back; no button without it. */
  onBack?: () => void;
  backDisabled?: boolean;
  /** A line beside the back button, such as what happens after leaving. */
  hint?: ReactNode;
  /** The step's primary action, at the end of the bar. */
  children?: ReactNode;
}

/** The bar under a step's content: back and a hint at the start, the primary action at the end. */
export function SetupActions({ onBack, backDisabled, hint, children }: SetupActionsProps) {
  const t = useTranslations('onboarding.setup');
  return (
    <div className="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-6">
      <div className="flex flex-wrap items-center gap-3">
        {onBack ? (
          <Button type="button" variant="outline" disabled={backDisabled} onClick={onBack}>
            <ChevronLeftIcon data-icon="inline-start" aria-hidden />
            {t('back')}
          </Button>
        ) : null}
        {hint ? <span className="text-muted-foreground text-sm">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}
