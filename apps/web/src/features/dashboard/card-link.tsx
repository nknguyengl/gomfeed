import { ArrowRightIcon } from 'lucide-react';

import { LinkButton } from '@/components/app/link-button';

/** The quiet "go to the screen" link in a card header. */
export function CardLink({ href, children }: { href: string; children: string }) {
  return (
    <LinkButton variant="ghost" href={href}>
      {children}
      <ArrowRightIcon data-icon="inline-end" aria-hidden />
    </LinkButton>
  );
}
