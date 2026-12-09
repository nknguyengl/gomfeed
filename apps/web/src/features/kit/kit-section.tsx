import type { ReactNode } from 'react';

interface KitSectionProps {
  /** The anchor the page's table of contents links to. */
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}

/** One block of the kit page: a heading, what it shows, and the samples, ruled off from the block above. */
export function KitSection({ id, title, description, children }: KitSectionProps) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-8 flex-col gap-4 border-t pt-8 first-of-type:border-t-0 first-of-type:pt-0"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={`${id}-title`} className="text-h2 font-semibold tracking-tight">
          {title}
        </h2>
        {description ? <p className="text-muted-foreground max-w-prose text-sm">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
