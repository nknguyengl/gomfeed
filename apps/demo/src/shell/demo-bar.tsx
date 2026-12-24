'use client';

import { DownloadIcon } from 'lucide-react';

import { Badge } from '@/components/reui/badge';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { sitePath } from '../i18n';
import { useDemo } from './demo-context';

/**
 * Above every screen, drawers and dialogs included: what is on screen is sample data, and the way
 * to the real app. Its links leave the demo for the site, so they are plain links without its base path.
 */
export function DemoBar() {
  const { locale, text } = useDemo();
  const words = text.bar;
  return (
    <section aria-label={words.label} className="demo-bar bg-surface-raised flex h-(--demo-bar-h) shrink-0 items-center gap-3 border-b px-3 text-sm sm:px-4">
      <Badge variant="warning-light" size="lg">
        {words.badge}
      </Badge>
      <p className="text-muted-foreground min-w-0 flex-1 truncate max-md:sr-only">{words.text}</p>
      <a href={sitePath(locale, '/')} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'ms-auto max-sm:hidden')}>
        {words.home}
      </a>
      <a href={sitePath(locale, '/download/')} className={cn(buttonVariants({ size: 'sm' }), 'max-sm:ms-auto')}>
        <DownloadIcon data-icon="inline-start" aria-hidden />
        {words.download}
      </a>
    </section>
  );
}
