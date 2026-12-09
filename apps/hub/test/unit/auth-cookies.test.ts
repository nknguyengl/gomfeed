import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createAuth } from '../../src/modules/identity/auth.ts';

// Never connects: reading the cookie settings needs no database.
const pool = new pg.Pool({ connectionString: 'postgres://nobody:none@127.0.0.1:1/none' });

afterAll(async () => {
  await pool.end();
});

async function sessionCookie(baseURL: string) {
  const auth = createAuth(pool, { secret: randomBytes(32).toString('hex'), baseURL });
  return (await auth.$context).authCookies.sessionToken;
}

describe('session cookie follows the scheme of BETTER_AUTH_URL', () => {
  it('http on loopback (the desktop app before sharing): no Secure flag, no __Secure- prefix', async () => {
    const cookie = await sessionCookie('http://127.0.0.1:3901');
    expect(cookie.attributes.secure).toBe(false);
    expect(cookie.name).not.toMatch(/^__Secure-/);
    expect(cookie.attributes.httpOnly).toBe(true);
    expect(cookie.attributes.sameSite).toBe('lax');
  });

  it('https (a ts.net share or a domain): Secure and the __Secure- prefix', async () => {
    const cookie = await sessionCookie('https://gomfeed.example.ts.net');
    expect(cookie.attributes.secure).toBe(true);
    expect(cookie.name).toMatch(/^__Secure-/);
    expect(cookie.attributes.httpOnly).toBe(true);
  });
});
