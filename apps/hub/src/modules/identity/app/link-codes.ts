import { createHmac, hkdfSync, randomBytes } from 'node:crypto';

/** Characters of a link code: Crockford base32 (no I, L, O, U), 5 bits each. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 8 characters, 40 random bits. */
export const LINK_CODE_LENGTH = 8;

/** A code works for 10 minutes after it was issued. */
export const LINK_CODE_TTL_MS = 10 * 60_000;

/** A fresh link code from 5 random bytes. */
export function generateLinkCode(random: (size: number) => Buffer = randomBytes): string {
  const bytes = random(5);
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let code = '';
  for (let i = LINK_CODE_LENGTH - 1; i >= 0; i--) code += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  return code;
}

/**
 * The code as typed by a person, in canonical form: upper case, without spaces or dashes, with the
 * look-alikes Crockford folds (`O` → `0`, `I`/`L` → `1`). Null when it cannot be a code.
 */
export function normalizeLinkCode(input: string): string | null {
  const code = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (code.length !== LINK_CODE_LENGTH) return null;
  for (const char of code) if (!ALPHABET.includes(char)) return null;
  return code;
}

/** The HMAC key of link codes, derived from the KEK so a database dump alone cannot test codes. */
export function linkCodeKey(kek: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', kek, Buffer.alloc(0), 'member-link-code', 32));
}

/** What is stored for a code: bound to its workspace and channel, so it works nowhere else. */
export function hashLinkCode(key: Buffer, workspaceId: string, channel: string, code: string): string {
  return createHmac('sha256', key).update(`${workspaceId}:${channel}:${code}`).digest('base64url');
}
