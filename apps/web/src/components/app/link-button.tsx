import type { VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import Link from 'next/link';
import type { ComponentProps } from 'react';

import { buttonVariants } from '@/components/ui/button';

export type LinkButtonProps = ComponentProps<typeof Link> & VariantProps<typeof buttonVariants>;

/**
 * A link that looks like a button. It stays a link for assistive technology: the Button
 * primitive rendered as an anchor would announce itself as a button.
 */
export function LinkButton({ variant, size, className, ...props }: LinkButtonProps) {
  return <Link data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
