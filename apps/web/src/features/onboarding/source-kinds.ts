import type { Channel } from '@gomfeed/contracts';

/** A source as far as its kind goes: where it reads and how ("Threads · tìm kiếm"). */
export interface SourceKindOf {
  channel: Channel;
  action: string;
}

/** One kind of source and the sources of that kind, in the order they came. */
export interface SourceKind<T extends SourceKindOf> {
  key: string;
  first: T;
  members: T[];
}

/** The sources grouped by `channel|action`, in the order the list first names each kind. */
export function groupByKind<T extends SourceKindOf>(sources: readonly T[]): SourceKind<T>[] {
  const kinds = new Map<string, SourceKind<T>>();
  for (const source of sources) {
    const key = `${source.channel}|${source.action}`;
    const kind = kinds.get(key);
    if (kind) kind.members.push(source);
    else kinds.set(key, { key, first: source, members: [source] });
  }
  return [...kinds.values()];
}
