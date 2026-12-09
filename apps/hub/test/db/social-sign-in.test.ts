import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { FakeOAuthProviders, type FakeProfile } from '../fake-oauth-providers.ts';
import { Browser, FakeMailer, signUp, startTestHub, testEmail, testPassword, type TestHub } from './hub-client.ts';

// Fake OAuth clients of the providers' shapes; not real credentials.
const GOOGLE_ENV = { HUB_GOOGLE_CLIENT_ID: 'test-google-client.apps.googleusercontent.com', HUB_GOOGLE_CLIENT_SECRET: 'GOCSPX-FakeSecretForTests000' };
const FACEBOOK_ENV = { HUB_FACEBOOK_CLIENT_ID: '1234567890123456', HUB_FACEBOOK_CLIENT_SECRET: 'facebook-secret-for-tests' };

const providers = new FakeOAuthProviders();
/** Production-like: mail on, both providers. */
let hub: TestHub;
/** Without mail, Google only. */
let googleHub: TestHub;
let systemPool: pg.Pool;

let lastOctet = 0;
const nextIp = () => `203.0.113.${++lastOctet}`;

beforeAll(async () => {
  providers.install();
  hub = await startTestHub({ env: { ...GOOGLE_ENV, ...FACEBOOK_ENV }, mailer: new FakeMailer() });
  googleHub = await startTestHub({ env: { ...GOOGLE_ENV, HUB_TRUST_PROXY: 'loopback' } });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
});

afterAll(async () => {
  await hub?.close();
  await googleHub?.close();
  await systemPool?.end();
  providers.uninstall();
});

interface SocialAttempt {
  browser: Browser;
  /** The callback's redirect, as a path on the web origin. */
  location: string;
  /** `?error=` of the redirect; null when it went to the callback URL. */
  error: string | null;
}

/**
 * A social sign-in as the web page runs it: the button's request, then the provider sending the
 * browser back to the hub's callback with an authorization code for `profile`.
 */
async function socialSignIn(
  target: TestHub,
  provider: 'google' | 'facebook',
  profile: FakeProfile,
  options: { additionalData?: Record<string, unknown>; browser?: Browser; ip?: string } = {},
): Promise<SocialAttempt> {
  const browser = options.browser ?? new Browser(target);
  const ip = { 'x-forwarded-for': options.ip ?? nextIp() };
  const start = await browser.post(
    '/api/auth/sign-in/social',
    { provider, callbackURL: '/inbox', newUserCallbackURL: '/inbox', errorCallbackURL: '/login', additionalData: options.additionalData },
    ip,
  );
  if (start.status !== 200) throw new Error(`sign-in/social → ${start.status}: ${await start.text()}`);
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state');
  const code = providers.code(profile);
  const callback = await browser.request(`/api/auth/callback/${provider}?code=${code}&state=${state}`, { headers: ip });
  expect(callback.status).toBe(302);
  const location = callback.headers.get('location')!;
  return { browser, location, error: new URL(location, 'http://web.test').searchParams.get('error') };
}

const profileFor = (email: string | undefined, label = 'Social User'): FakeProfile => ({ id: `id-${crypto.randomUUID()}`, name: label, email });

async function userRow(email: string) {
  const { rows } = await systemPool.query<{ id: string; email_verified: boolean }>(
    'select id, email_verified from "user" where email = $1',
    [email],
  );
  return rows[0];
}

/** Marks an account's email verified, as one made while the hub still confirmed addresses is. */
async function markVerified(userId: string): Promise<void> {
  await systemPool.query('update "user" set email_verified = true where id = $1', [userId]);
}

async function providersOf(userId: string): Promise<string[]> {
  const { rows } = await systemPool.query<{ provider_id: string }>('select provider_id from account where user_id = $1 order by provider_id', [userId]);
  return rows.map((row) => row.provider_id);
}

async function sessionUser(browser: Browser): Promise<string | null> {
  const res = await browser.request('/api/auth/get-session');
  const body = (await res.json()) as { user?: { id: string } } | null;
  return body?.user?.id ?? null;
}

describe('social sign-up', () => {
  it('creates a Google account, signed in', async () => {
    const email = testEmail('google-new');
    const attempt = await socialSignIn(hub, 'google', profileFor(email));
    expect(attempt).toMatchObject({ location: '/inbox', error: null });
    const user = await userRow(email);
    expect(user).toMatchObject({ email_verified: true });
    expect(await providersOf(user!.id)).toEqual(['google']);
    expect(await sessionUser(attempt.browser)).toBe(user!.id);
  });

  it('signs a returning Google account in', async () => {
    const email = testEmail('google-back');
    const profile = profileFor(email);
    await socialSignIn(hub, 'google', profile);
    const again = await socialSignIn(hub, 'google', profile);
    expect(again).toMatchObject({ location: '/inbox', error: null });
    expect(await sessionUser(again.browser)).toBe((await userRow(email))!.id);
  });

  it('creates a Facebook account signed in at once, its email taken as the one Facebook confirmed', async () => {
    const email = testEmail('facebook-new');
    const attempt = await socialSignIn(hub, 'facebook', profileFor(email));
    expect(attempt).toMatchObject({ location: '/inbox', error: null });
    const user = await userRow(email);
    expect(await providersOf(user!.id)).toEqual(['facebook']);
    expect(await sessionUser(attempt.browser)).toBe(user!.id);
  });

  it('refuses Facebook without an email', async () => {
    const attempt = await socialSignIn(hub, 'facebook', profileFor(undefined));
    expect(attempt.error).toBe('email_not_found');
    expect(await sessionUser(attempt.browser)).toBeNull();
  });
});

describe('an email that already has an account', () => {
  it('links Google to an account of the same email whose email is verified', async () => {
    const owner = await signUp(hub, 'linked');
    await markVerified(owner.userId);
    const attempt = await socialSignIn(hub, 'google', profileFor(owner.email));
    expect(attempt).toMatchObject({ location: '/inbox', error: null });
    expect(await sessionUser(attempt.browser)).toBe(owner.userId);
    expect(await providersOf(owner.userId)).toEqual(['credential', 'google']);
  });

  it('refuses to link a Google identity whose email Google has not verified', async () => {
    const owner = await signUp(hub, 'google-unverified');
    await markVerified(owner.userId);
    const attempt = await socialSignIn(hub, 'google', { ...profileFor(owner.email), emailVerified: false });
    expect(attempt.error).toBe('account_not_linked');
    expect(await sessionUser(attempt.browser)).toBeNull();
    expect(await providersOf(owner.userId)).toEqual(['credential']);
  });

  it('refuses to link Facebook, leaving the account as it was', async () => {
    const owner = await signUp(hub, 'not-linked');
    const attempt = await socialSignIn(hub, 'facebook', profileFor(owner.email));
    expect(attempt.error).toBe('account_not_linked');
    expect(await sessionUser(attempt.browser)).toBeNull();
    expect(await providersOf(owner.userId)).toEqual(['credential']);
  });

  it('refuses to link Google to a password account, whose email nobody confirmed', async () => {
    // Someone signs up with the address of another person: the person's Google sign-in must not
    // land in that account, where the stranger's password works too.
    const email = testEmail('squatted');
    const password = testPassword();
    const squatter = new Browser(hub);
    expect((await squatter.post('/api/auth/sign-up/email', { name: 'Squatter', email, password })).status).toBe(200);
    const squatted = (await userRow(email))!;

    const attempt = await socialSignIn(hub, 'google', profileFor(email));
    // better-auth links only to an account whose email is verified, trusted provider or not.
    expect(attempt.error).toBe('account_not_linked');
    expect(await sessionUser(attempt.browser)).toBeNull();
    expect(await providersOf(squatted.id)).toEqual(['credential']);
    expect((await userRow(email))!.email_verified).toBe(false);
  });
});

describe('social sign-up without mail', () => {
  it('creates a Google account, signed in, on a hub that sends no mail', async () => {
    const email = testEmail('google-plain');
    const attempt = await socialSignIn(googleHub, 'google', profileFor(email));
    expect(attempt).toMatchObject({ location: '/inbox', error: null });
    expect(await sessionUser(attempt.browser)).toBe((await userRow(email))!.id);
  });
});

describe('the sign-in request', () => {
  it('takes no additional data', async () => {
    const browser = new Browser(hub);
    for (const additionalData of [{ callbackURL: 'https://evil.example/' }, { note: 1 }, { note: 'x' }, ['note']]) {
      const res = await browser.post('/api/auth/sign-in/social', { provider: 'google', callbackURL: '/inbox', additionalData });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'INVALID_SIGNUP_DATA' });
    }
  });

  it('sends the browser back only to the app', async () => {
    const browser = new Browser(hub);
    for (const redirect of [
      { callbackURL: 'https://evil.example/' },
      { callbackURL: '//evil.example/' },
      { errorCallbackURL: '/\\evil.example' },
      { newUserCallbackURL: 'javascript:alert(1)' },
    ]) {
      const res = await browser.post('/api/auth/sign-in/social', { provider: 'google', callbackURL: '/inbox', ...redirect });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'INVALID_CALLBACK_URL' });
    }
    const onOrigin = await browser.post('/api/auth/sign-in/social', { provider: 'google', callbackURL: 'http://hub.test/inbox', errorCallbackURL: '/login?next=%2Finbox' });
    expect(onOrigin.status).toBe(200);
  });

  it('sends a person who cancels at the provider back with access_denied', async () => {
    const browser = new Browser(hub);
    const start = await browser.post('/api/auth/sign-in/social', { provider: 'google', callbackURL: '/inbox', errorCallbackURL: '/login' });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state');
    const callback = await browser.request(`/api/auth/callback/google?error=access_denied&state=${state}`);
    expect(callback.status).toBe(302);
    expect(new URL(callback.headers.get('location')!, 'http://web.test').searchParams.get('error')).toBe('access_denied');
  });

  it('offers no provider without its client', async () => {
    const res = await new Browser(googleHub).post('/api/auth/sign-in/social', { provider: 'facebook', callbackURL: '/inbox' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const config = await (await fetch(new URL('/api/public-config', googleHub.url))).json();
    expect(config).toEqual({ mail: false, supportUrl: null, socialProviders: ['google'] });
    expect(await (await fetch(new URL('/api/public-config', hub.url))).json()).toMatchObject({ socialProviders: ['google', 'facebook'] });
  });
});
