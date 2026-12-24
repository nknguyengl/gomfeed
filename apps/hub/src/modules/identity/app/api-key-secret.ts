import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** `gfk_<key id without dashes>_<256 random bits>`, both in hex. Logs mask anything after `gfk_`. */
const API_KEY = /^gfk_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})_([0-9a-f]{64})$/;

const compactId = (keyId: string): string => keyId.replaceAll('-', '');

/** What tells a key apart in a list: its first characters, all of them from the id. */
export const apiKeyHint = (keyId: string): string => `gfk_${compactId(keyId).slice(0, 8)}`;

/** The secret is random and long, so a fast hash keeps it: there is nothing to guess. */
export const hashApiKeySecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');

/** A new secret for `keyId`: the whole key, shown once, and the hash to store. */
export function issueApiKey(keyId: string): { key: string; secretHash: string } {
  const secret = randomBytes(32).toString('hex');
  return { key: `gfk_${compactId(keyId)}_${secret}`, secretHash: hashApiKeySecret(secret) };
}

/** The key in `Authorization: Bearer gfk_…`; null for anything else. */
export function parseApiKeyBearer(authorization: string | undefined): { keyId: string; secret: string } | null {
  const [scheme, value, ...rest] = (authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || value === undefined || rest.length > 0) return null;
  const match = API_KEY.exec(value);
  return match ? { keyId: match.slice(1, 6).join('-'), secret: match[6]! } : null;
}

export function apiKeySecretMatches(secret: string, storedHash: string): boolean {
  const given = Buffer.from(hashApiKeySecret(secret), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}
