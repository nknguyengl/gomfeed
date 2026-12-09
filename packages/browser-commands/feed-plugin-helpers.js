// Small helpers shared by the Gomfeed browser commands. Registers no command itself.
import { ArgumentError } from './errors.js';

/** page.evaluate may wrap its result as { data }. */
export const unwrap = (v) => (v && typeof v === 'object' && 'data' in v ? v.data : v);

export function requireLimit(value, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new ArgumentError(`--limit must be an integer between 1 and ${max}`);
  return n;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
