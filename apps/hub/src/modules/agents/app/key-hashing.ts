import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { AgentId, DeviceSecret } from '@gomfeed/contracts';

/**
 * Enrollment tokens and device secrets: 32 random bytes each, stored only as scrypt hashes.
 * Device secrets get a random salt per hash. Enrollment tokens are looked up by their hash, so
 * they use one fixed salt; that is safe because the token itself carries 256 bits of entropy.
 */

const SCRYPT = { N: 16_384, r: 8, p: 1 } as const;
const KEY_LENGTH = 32;
const ENROLLMENT_SALT = Buffer.from('social-collector/enrollment-token/v1');
/** Bounds for hashes read back from the database, so a corrupt row cannot ask for huge work. */
const MAX_N = 1 << 17;

function scryptAsync(value: string, salt: Buffer, cost: { N: number; r: number; p: number }): Promise<Buffer> {
  const options: ScryptOptions = { ...cost, maxmem: 256 * cost.N * cost.r };
  return new Promise((resolve, reject) => {
    scrypt(value, salt, KEY_LENGTH, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export const newEnrollmentToken = (): string => `enr_${randomBytes(32).toString('base64url')}`;
export const newDeviceSecret = (): string => `dev_${randomBytes(32).toString('base64url')}`;
/** A browser-login code: 256 bits, five minutes, one attempt, so a plain SHA-256 is enough to find it by. */
export const newCliLoginCode = (): string => randomBytes(32).toString('base64url');
export const hashCliLoginCode = (code: string): string => createHash('sha256').update(code).digest('base64url');

/** PKCE S256: the challenge the CLI sent is base64url(sha256(verifier)); compared in constant time. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  const actual = createHash('sha256').update(verifier).digest();
  const expected = Buffer.from(challenge, 'base64url');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

/** Deterministic, so `redeem_enrollment` can find the token by its hash. */
export async function hashEnrollmentToken(token: string): Promise<string> {
  const key = await scryptAsync(token, ENROLLMENT_SALT, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$fixed$${key.toString('base64url')}`;
}

/** `scrypt$N$r$p$salt$hash`, base64url salt and hash. */
export async function hashDeviceSecret(value: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(value, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Constant-time check of a device secret against a stored hash; false for any malformed hash. */
export async function verifyDeviceSecret(value: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (!Number.isInteger(N) || N < 2 || N > MAX_N || (N & (N - 1)) !== 0) return false;
  if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 4) return false;
  const salt = Buffer.from(parts[4] ?? '', 'base64url');
  const expected = Buffer.from(parts[5] ?? '', 'base64url');
  if (salt.length < 16 || expected.length !== KEY_LENGTH) return false;
  const actual = await scryptAsync(value, salt, { N, r, p });
  return timingSafeEqual(actual, expected);
}

export interface BearerCredential {
  agentId: string;
  secret: string;
}

const BEARER = /^Bearer ([^\s:]+):(\S+)$/;

/** `Authorization: Bearer <agentId>:<deviceSecret>`; null for anything else. */
export function parseAgentBearer(header: string | string[] | undefined): BearerCredential | null {
  if (typeof header !== 'string') return null;
  const match = BEARER.exec(header);
  if (!match) return null;
  const agentId = AgentId.safeParse(match[1]);
  const secret = DeviceSecret.safeParse(match[2]);
  return agentId.success && secret.success ? { agentId: agentId.data, secret: secret.data } : null;
}
