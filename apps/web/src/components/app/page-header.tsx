import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  /** A status beside the title, such as whether the screen is live. */
  badge?: ReactNode;
  /** The page's one primary action, at the end of the row. */
  action?: ReactNode;
}

/** A screen's title, its one-line purpose, and at most one primary action. */
export function PageHeader({ title, description, badge, action }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        {badge ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-h1 font-medium tracking-[-0.01em]">{title}</h1>
            {badge}
          </div>
        ) : (
          <h1 className="text-h1 font-medium tracking-[-0.01em]">{title}</h1>
        )}
        {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}
