import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAccessVerifier, type AccessVerifier } from '../../src/platform/nest/access-assertion.ts';

const access = { teamDomain: 'team.cloudflareaccess.com', aud: 'back-office-aud' };
const issuer = `https://${access.teamDomain}`;

let verify: AccessVerifier;
let sign: (claims: { aud?: string; iss?: string; exp?: string | number }, key?: CryptoKey) => Promise<string>;
let strangerKey: CryptoKey;

beforeAll(async () => {
  const team = await generateKeyPair('RS256');
  const stranger = await generateKeyPair('RS256');
  strangerKey = stranger.privateKey;
  const jwk: JWK = { ...(await exportJWK(team.publicKey)), kid: 'team-key', alg: 'RS256' };
  verify = createAccessVerifier(access, createLocalJWKSet({ keys: [jwk] }));
  sign = (claims, key = team.privateKey) =>
    new SignJWT({ email: 'admin@example.test' })
      .setProtectedHeader({ alg: 'RS256', kid: 'team-key' })
      .setIssuedAt()
      .setIssuer(claims.iss ?? issuer)
      .setAudience(claims.aud ?? access.aud)
      .setExpirationTime(claims.exp ?? '5m')
      .sign(key);
});

describe('Cloudflare Access assertion', () => {
  it('accepts a token of the team for the application, unexpired', async () => {
    expect(await verify(await sign({}))).toBe(true);
  });

  it('refuses a token signed by another key', async () => {
    expect(await verify(await sign({}, strangerKey))).toBe(false);
  });

  it('refuses a token for another application or another team', async () => {
    expect(await verify(await sign({ aud: 'other-aud' }))).toBe(false);
    expect(await verify(await sign({ iss: 'https://other.cloudflareaccess.com' }))).toBe(false);
  });

  it('refuses an expired token', async () => {
    expect(await verify(await sign({ exp: Math.floor(Date.now() / 1000) - 120 }))).toBe(false);
  });

  it('refuses a missing, malformed or oversized header', async () => {
    expect(await verify(undefined)).toBe(false);
    expect(await verify('')).toBe(false);
    expect(await verify('not.a.jwt')).toBe(false);
    expect(await verify('x'.repeat(10_000))).toBe(false);
  });

  it('refuses when the team keys cannot be fetched', async () => {
    const offline = createAccessVerifier(access, async () => {
      throw new Error('network down');
    });
    expect(await offline(await sign({}))).toBe(false);
  });
});
