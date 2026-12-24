import type { ComponentProps } from 'react';
import { cn } from '@gomfeed/web-kit/cn';

// The app's button (apps/web/src/components/ui/button.tsx, default and outline variants) in the two
// sizes the site uses. A plain link: every page is a separate file, so nothing routes on the client.
const BASE =
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:focus-mark active:scale-[0.97] motion-reduce:active:scale-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
const VARIANTS = {
  default: 'bg-primary text-primary-foreground hover:bg-primary/80',
  outline: 'border-border bg-background hover:bg-muted hover:text-foreground',
} as const;
const SIZES = {
  default: 'h-9 gap-1.5 px-3 md:text-body max-md:h-10 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5',
  lg: 'h-10 gap-2.5 px-6 text-body has-data-[icon=inline-end]:pr-5 has-data-[icon=inline-start]:pl-5',
} as const;

/** A link that looks like the app's button; it stays a link for assistive technology. */
export function LinkButton({
  size = 'default',
  variant = 'default',
  className,
  ...props
}: ComponentProps<'a'> & { size?: keyof typeof SIZES; variant?: keyof typeof VARIANTS }) {
  return <a data-slot="button" data-size={size} className={cn(BASE, VARIANTS[variant], SIZES[size], className)} {...props} />;
}
