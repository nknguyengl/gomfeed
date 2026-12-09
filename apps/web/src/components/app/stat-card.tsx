import type { LucideIcon } from 'lucide-react';

import { Card, CardContent } from '@/components/ui/card';

export interface StatCardProps {
  label: string;
  value: string;
  /** What the value is out of, shown after it in a lighter weight: the 14 of "11 / 14". */
  total?: string;
  sub?: string;
  icon?: LucideIcon;
}

/** One headline number on the dashboard: what it counts, the number, and a line of context. */
export function StatCard({ label, value, total, sub, icon: Icon }: StatCardProps) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-2.5">
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          {Icon ? <Icon aria-hidden className="size-3.5" /> : null}
          {label}
        </span>
        <span className="text-display font-medium tracking-[-0.01em] tabular-nums">
          {value}
          {total ? <span className="text-muted-foreground text-body font-medium"> / {total}</span> : null}
        </span>
        {sub ? <span className="text-muted-foreground text-xs">{sub}</span> : null}
      </CardContent>
    </Card>
  );
}
