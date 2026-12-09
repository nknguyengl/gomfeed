import type { ReactNode } from 'react';

import { Card, CardContent, CardDescription, CardFooter, CardHeader } from '@/components/ui/card';

/** The card every sign-in, sign-up, workspace and invitation page is set in. */
export function AuthCard({
  title,
  description,
  footer,
  children,
}: {
  title: string;
  description?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-h2 leading-snug font-semibold tracking-tight">{title}</h1>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-6">{children}</CardContent>
      {footer ? <CardFooter className="text-muted-foreground justify-center text-sm">{footer}</CardFooter> : null}
    </Card>
  );
}
