export const UNIQUE_VIOLATION = '23505';

/** SQLSTATE of a pg error, also when drizzle wrapped it (`cause` chain). */
export function sqlStateOf(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const code = (current as Error & { code?: unknown }).code;
    if (typeof code === 'string' && code.length === 5) return code;
    current = current.cause;
  }
  return undefined;
}
