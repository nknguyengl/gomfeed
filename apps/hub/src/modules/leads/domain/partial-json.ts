/**
 * Reads the start of a JSON document that is still being written (a streamed model reply): the
 * string being written is closed where it stops, an unfinished key, number or literal is dropped,
 * and the open objects and arrays are closed. Undefined when nothing usable has been written yet.
 * Values already complete are exactly what `JSON.parse` of the whole document will give.
 */
export function parsePartialJson(text: string): unknown {
  const closers: string[] = [];
  /** Where the text may be cut, with the closers open there: before a comma, after an opening bracket. */
  const cuts: { at: number; closers: string }[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') {
      closers.push(c === '{' ? '}' : ']');
      cuts.push({ at: i + 1, closers: closers.toReversed().join('') });
    } else if (c === '}' || c === ']') closers.pop();
    else if (c === ',') cuts.push({ at: i, closers: closers.toReversed().join('') });
  }
  const tryParse = (candidate: string): { value: unknown } | null => {
    try {
      return { value: JSON.parse(candidate) };
    } catch {
      return null;
    }
  };
  const open = closers.toReversed().join('');
  if (closers.length === 0) return tryParse(text)?.value;
  if (inString) {
    // An escape cut in half (`\`, `\u00`) is dropped; then the string is closed where it stops.
    const head = text.replace(/\\(u[0-9a-fA-F]{0,3})?$/, '');
    const closed = tryParse(`${head}"${open}`);
    if (closed) return closed.value;
  } else {
    const whole = tryParse(text + open);
    if (whole) return whole.value;
  }
  // A key without its value, or a number or literal still being written: back to the last cut.
  for (let i = cuts.length - 1; i >= Math.max(0, cuts.length - 3); i--) {
    const cut = cuts[i]!;
    const parsed = tryParse(text.slice(0, cut.at) + cut.closers);
    if (parsed) return parsed.value;
  }
  return undefined;
}
