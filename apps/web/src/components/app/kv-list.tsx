import type { ReactNode } from 'react';

export interface KvEntry {
  key: string;
  label: string;
  value: ReactNode;
}

/** Label–value pairs in two columns; long Vietnamese labels widen the label column instead of wrapping. */
export function KvList({ entries }: { entries: readonly KvEntry[] }) {
  return (
    <dl className="grid grid-cols-[minmax(6.875rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
      {entries.map((entry) => (
        <div key={entry.key} className="contents">
          <dt className="text-muted-foreground">{entry.label}</dt>
          <dd className="min-w-0 break-words">{entry.value}</dd>
        </div>
      ))}
    </dl>
  );
}
