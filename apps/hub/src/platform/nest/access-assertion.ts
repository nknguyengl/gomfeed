import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { AccessConfig } from '../config.ts';

/** The header Cloudflare Access adds to every request it let through, signed by the team's keys. */
export const ACCESS_ASSERTION_HEADER = 'cf-access-jwt-assertion';

/** Longest Cloudflare Access assertion accepted; real ones are about 1 KB. */
const ASSERTION_MAX_LENGTH = 8192;

/** True when `assertion` is a valid, unexpired Access token of this team and application. */
export type AccessVerifier = (assertion: string | undefined) => Promise<boolean>;

/**
 * Checks the Cloudflare Access assertion: signature by one of the team's public keys (fetched from
 * `https://<team>/cdn-cgi/access/certs` and kept by jose between calls), issuer the team, audience
 * the application, not expired. Any failure, a failed key download included, is a refusal.
 * `keys` is a test seam standing in for the team's key set.
 */
export function createAccessVerifier(access: AccessConfig, keys?: JWTVerifyGetKey): AccessVerifier {
  const issuer = `https://${access.teamDomain}`;
  const getKey = keys ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return async (assertion) => {
    if (!assertion || assertion.length > ASSERTION_MAX_LENGTH) return false;
    try {
      await jwtVerify(assertion, getKey, { issuer, audience: access.aud, algorithms: ['RS256'] });
      return true;
    } catch {
      return false;
    }
  };
}
