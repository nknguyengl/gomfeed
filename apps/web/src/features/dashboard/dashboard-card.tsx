import type { ReactNode } from 'react';

import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';

export interface DashboardCardProps {
  title: string;
  description: string;
  /** A link to the screen the card summarises, or a count. */
  action?: ReactNode;
  children: ReactNode;
}

/** One block of the dashboard: a titled card whose rows run edge to edge under the header. */
export function DashboardCard({ title, description, action, children }: DashboardCardProps) {
  return (
    <Card className="gap-0 pb-1">
      <CardHeader className="border-b">
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        <CardDescription className="text-xs">{description}</CardDescription>
        {action ? <CardAction>{action}</CardAction> : null}
      </CardHeader>
      {children}
    </Card>
  );
}

/** A card's rows, divided by a hairline. */
export function DashboardList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="divide-y">
      {children}
    </ul>
  );
}

/** What a card says when it has no rows. */
export function DashboardEmpty({ children }: { children: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
