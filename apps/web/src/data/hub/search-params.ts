/** `?a=1&b=x` of a hub query object; undefined values are left out. Empty when nothing is set. */
export function queryString(query: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** One path segment of an id, so an id can never reach another route. */
export const seg = (id: string) => encodeURIComponent(id);
