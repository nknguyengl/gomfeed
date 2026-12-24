/**
 * An event with every address of `origin` cut down to its path. On a page whose address carries what
 * the visitor does there (a search, an open row), that part is not counted.
 */
export function withoutQuery<T extends { properties: Record<string, unknown> }>(event: T, origin: string): T {
  const cut = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    if (value !== origin && !value.startsWith(`${origin}/`)) return value;
    return value.replace(/[?#].*$/s, '');
  };
  return { ...event, properties: Object.fromEntries(Object.entries(event.properties).map(([key, value]) => [key, cut(value)])) };
}
