/** Characters of a reply's text its hash covers: whether "See more" was opened then hardly matters. */
export const HASHED_TEXT_CHARS = 500;

/** NFC, whitespace runs folded to one space, trimmed. */
function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/**
 * The text a reply without a platform id is known by: its author (lower case) and the start of
 * its text, both normalized, so the same reply read again (by any agent version) gets the same key.
 */
export function replyHashSource(author: string, text: string): string {
  return `${normalize(author).toLowerCase()}\n${Array.from(normalize(text)).slice(0, HASHED_TEXT_CHARS).join('')}`;
}

/**
 * The key that keeps one row per reply: `n:` and the platform's id of the reply when the page
 * showed one, else `h:` and `hash` of `replyHashSource`.
 */
export function replyDedupeKey(reply: { nativeId: string | null; author: string; text: string }, hash: (source: string) => string): string {
  const nativeId = reply.nativeId?.trim() ?? '';
  return nativeId !== '' ? `n:${nativeId}` : `h:${hash(replyHashSource(reply.author, reply.text))}`;
}
