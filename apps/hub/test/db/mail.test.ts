import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { createLogger } from '../../src/platform/logger.ts';
import {
  Browser,
  createWorkspace,
  FakeMailer,
  HUB_ORIGIN,
  mailLink,
  signUp,
  startTestHub,
  TEST_RESEND_KEY,
  testEmail,
  testPassword,
  type TestHub,
} from './hub-client.ts';

const RESET_SUBJECT = /Đặt lại mật khẩu|Reset your/;
const INVITATION_SUBJECT = /Bạn được mời|You are invited/;

let mailHub: TestHub;
let mailer: FakeMailer;
let plainHub: TestHub;
let systemPool: pg.Pool;
/** Every line the mail hub logged, raw, to check what it never writes down. */
const logged: string[] = [];

/** A fresh client address per call, so a limit hit by one test leaves the others alone. */
let lastOctet = 0;
const nextIp = () => `198.51.100.${++lastOctet}`;

/** Signs up on `hub` with the email form; the browser holds whatever the answer set. */
async function signUpOnly(hub: TestHub, options: { email?: string; headers?: Record<string, string> } = {}) {
  const browser = new Browser(hub);
  const email = options.email ?? testEmail('mail');
  const password = testPassword();
  const res = await browser.post('/api/auth/sign-up/email', { name: 'Mail Tester', email, password }, { 'x-forwarded-for': nextIp(), ...options.headers });
  return { res, browser, email, password };
}

const session = async (browser: Browser) => (await (await browser.request('/api/auth/get-session')).json()) as { user?: { id: string } } | null;

async function userRow(email: string): Promise<{ id: string; email_verified: boolean } | undefined> {
  const { rows } = await systemPool.query('select id, email_verified from "user" where email = $1', [email]);
  return rows[0];
}

/** Lets a mail sent in the background reach the fake mailer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeAll(async () => {
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      logged.push(chunk.toString());
      callback();
    },
  });
  mailer = new FakeMailer();
  mailHub = await startTestHub({ mailer, env: { HUB_TRUST_PROXY: 'loopback' }, logger: createLogger({ name: 'hub-mail-test', level: 'info', destination }) });
  plainHub = await startTestHub();
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
});

afterAll(async () => {
  await mailHub?.close();
  await plainHub?.close();
  await systemPool?.end();
});

describe('hub with mail', () => {
  it('says so in the public config', async () => {
    expect(await (await fetch(new URL('/api/public-config', mailHub.url))).json()).toEqual({ mail: true, supportUrl: null, socialProviders: [] });
  });

  it('signs up straight into a session and mails nothing to confirm the address', async () => {
    const { res, browser, email, password } = await signUpOnly(mailHub);
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().some((c) => c.includes('session_token=') && !/max-age=0/i.test(c))).toBe(true);
    expect((await session(browser))?.user?.id).toBe((await userRow(email))?.id);
    // The address is never confirmed; only an account a provider vouched for is marked verified.
    expect((await userRow(email))?.email_verified).toBe(false);
    expect((await new Browser(mailHub).post('/api/auth/sign-in/email', { email, password })).status).toBe(200);
    await settle();
    expect(mailer.to(email)).toEqual([]);
  });

  it('serves none of the email verification routes', async () => {
    const { email } = await signUpOnly(mailHub);
    expect((await new Browser(mailHub).post('/api/auth/send-verification-email', { email, callbackURL: '/' })).status).toBe(404);
    expect((await new Browser(mailHub).request('/api/auth/verify-email?token=not-a-token')).status).toBe(404);
    await settle();
    expect(mailer.to(email)).toEqual([]);
  });

  it('writes the mail in the language of the gf_locale cookie', async () => {
    const user = await signUp(mailHub, 'english');
    const res = await new Browser(mailHub).post('/api/auth/request-password-reset', { email: user.email, redirectTo: '/reset-password' }, { cookie: 'gf_locale=en' });
    expect(res.status).toBe(200);
    expect((await mailer.waitFor(user.email, RESET_SUBJECT)).subject).toBe('Reset your Gom Feed password');
  });

  it('lets an invitee sign up and accept its invitation at once', async () => {
    const owner = await signUp(mailHub, 'mail-owner');
    const workspaceId = await createWorkspace(owner.browser, 'Mail Shop');
    const email = testEmail('mail-invitee');
    const invited = await owner.browser.post('/api/auth/organization/invite-member', { email, role: 'viewer', organizationId: workspaceId });
    expect(invited.status).toBe(200);
    const { id } = (await invited.json()) as { id: string };

    const invitation = await mailer.waitFor(email, INVITATION_SUBJECT);
    expect(mailLink(invitation)).toBe(`/invite/${id}`);
    expect(invitation.text).toContain('Mail Shop');
    expect(invitation.subject).not.toContain('Mail Shop');

    const { res, browser } = await signUpOnly(mailHub, { email });
    expect(res.status).toBe(200);
    expect((await browser.post('/api/auth/organization/accept-invitation', { invitationId: id })).status).toBe(200);
  });

  it('resets a password from the mail and ends every session from before', async () => {
    const user = await signUp(mailHub, 'reset');
    expect((await user.browser.request('/api/me')).status).toBe(200);

    const other = new Browser(mailHub);
    const asked = await other.post('/api/auth/request-password-reset', { email: user.email, redirectTo: '/reset-password' });
    expect(asked.status).toBe(200);
    const mail = await mailer.waitFor(user.email, RESET_SUBJECT);
    const link = mailLink(mail);
    expect(link).toMatch(/^\/reset-password\?token=[^&]+$/);
    const token = new URL(link, HUB_ORIGIN).searchParams.get('token');

    const newPassword = testPassword();
    expect((await other.post('/api/auth/reset-password', { newPassword, token })).status).toBe(200);
    expect((await user.browser.request('/api/me')).status).toBe(401);
    expect((await new Browser(mailHub).post('/api/auth/sign-in/email', { email: user.email, password: user.password })).status).toBe(401);
    expect((await new Browser(mailHub).post('/api/auth/sign-in/email', { email: user.email, password: newPassword })).status).toBe(200);
    // The link works once.
    expect((await other.post('/api/auth/reset-password', { newPassword: testPassword(), token })).status).toBe(400);
  });

  it('answers a reset request for an unknown address exactly like a known one, and mails nothing', async () => {
    const known = await signUp(mailHub, 'known');
    const unknownEmail = testEmail('unknown');
    const a = await new Browser(mailHub).post('/api/auth/request-password-reset', { email: known.email, redirectTo: '/reset-password' });
    const b = await new Browser(mailHub).post('/api/auth/request-password-reset', { email: unknownEmail, redirectTo: '/reset-password' });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await b.json()).toEqual(await a.json());
    await mailer.waitFor(known.email, RESET_SUBJECT);
    expect(mailer.to(unknownEmail)).toEqual([]);
  });

  it('sends one reset mail per address per cooldown however often it is asked', async () => {
    const user = await signUp(mailHub, 'flood');
    for (let i = 0; i < 3; i++) {
      expect((await new Browser(mailHub).post('/api/auth/request-password-reset', { email: user.email, redirectTo: '/reset-password' })).status).toBe(200);
    }
    await mailer.waitFor(user.email, RESET_SUBJECT);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mailer.to(user.email).filter((m) => RESET_SUBJECT.test(m.subject))).toHaveLength(1);
  });

  it('keeps sign-up and reset working when the transport fails, logging the failure without the mail', async () => {
    mailer.failing = true;
    try {
      const { res, email } = await signUpOnly(mailHub);
      expect(res.status).toBe(200);
      expect(await userRow(email)).toBeDefined();
      expect((await new Browser(mailHub).post('/api/auth/request-password-reset', { email, redirectTo: '/reset-password' })).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(mailer.to(email)).toEqual([]);
      const failures = logged.filter((line) => line.includes('mail failed'));
      expect(failures.length).toBeGreaterThan(0);
      expect(failures.join('')).not.toContain('reset-password?token');
      expect(failures.join('')).not.toContain(email);
    } finally {
      mailer.failing = false;
    }
  });
});

describe('hub without mail', () => {
  it('signs up straight into a session and sends nothing', async () => {
    expect(plainHub.mail).toBeNull();
    expect(plainHub.config.MAIL).toBeNull();
    const { res, browser } = await signUpOnly(plainHub);
    expect(res.status).toBe(200);
    expect((await session(browser))?.user?.id).toEqual(expect.any(String));
    expect(await (await fetch(new URL('/api/public-config', plainHub.url))).json()).toEqual({ mail: false, supportUrl: null, socialProviders: [] });
  });
});

/** `hub system users reset-link` against `hub`'s database and auth settings, in this process. */
async function resetLink(hub: TestHub, userId: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['system', 'users', 'reset-link', userId, '--actor', 'cli:reset-test'], {
    env: { SYSTEM_DATABASE_URL: inject('systemUrl'), BETTER_AUTH_SECRET: hub.config.BETTER_AUTH_SECRET, BETTER_AUTH_URL: hub.config.BETTER_AUTH_URL },
    logger: createLogger({ name: 'reset-link-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

async function issueToken(hub: TestHub, userId: string): Promise<{ token: string; expiresAt: string }> {
  const run = await resetLink(hub, userId);
  expect(run.code).toBe(0);
  expect(run.stdout).toHaveLength(1);
  return JSON.parse(run.stdout[0]!) as { token: string; expiresAt: string };
}

describe('reset link from the operator, on a hub without mail', () => {
  it('still refuses to mail a reset, as before', async () => {
    const user = await signUp(plainHub, 'no-mail-forgot');
    const res = await new Browser(plainHub).post('/api/auth/request-password-reset', { email: user.email, redirectTo: '/reset-password' });
    expect(res.status).toBe(400);
  });

  it('resets the password through the web route and ends every session from before', async () => {
    const user = await signUp(plainHub, 'operator-reset');
    expect((await user.browser.request('/api/me')).status).toBe(200);

    const before = Date.now();
    const { token, expiresAt } = await issueToken(plainHub, user.userId);
    expect(token.length).toBeGreaterThanOrEqual(16);
    const expires = new Date(expiresAt).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 59 * 60_000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 60 * 60_000);

    const { rows: audits } = await systemPool.query<{ actor_id: string; metadata: Record<string, unknown> }>(
      `select actor_id, metadata from audit_log where action = 'user.password_reset_issued' and metadata->>'userId' = $1`,
      [user.userId],
    );
    expect(audits).toEqual([{ actor_id: 'cli:reset-test', metadata: { userId: user.userId, expiresAt } }]);
    const { rows: anyAudit } = await systemPool.query(`select 1 from audit_log where metadata::text like '%' || $1 || '%'`, [token]);
    expect(anyAudit).toEqual([]);

    const other = new Browser(plainHub);
    const newPassword = testPassword();
    expect((await other.post('/api/auth/reset-password', { newPassword, token })).status).toBe(200);
    expect((await user.browser.request('/api/me')).status).toBe(401);
    expect((await new Browser(plainHub).post('/api/auth/sign-in/email', { email: user.email, password: user.password })).status).toBe(401);
    expect((await new Browser(plainHub).post('/api/auth/sign-in/email', { email: user.email, password: newPassword })).status).toBe(200);
    // The token works once.
    expect((await other.post('/api/auth/reset-password', { newPassword: testPassword(), token })).status).toBe(400);
  });

  it('refuses a token past its expiry', async () => {
    const user = await signUp(plainHub, 'operator-reset-expired');
    const { token } = await issueToken(plainHub, user.userId);
    const expired = await systemPool.query(`update verification set expires_at = now() - interval '1 minute' where value = $1`, [user.userId]);
    expect(expired.rowCount).toBe(1);
    expect((await new Browser(plainHub).post('/api/auth/reset-password', { newPassword: testPassword(), token })).status).toBe(400);
    expect((await new Browser(plainHub).post('/api/auth/sign-in/email', { email: user.email, password: user.password })).status).toBe(200);
  });

  it('names an unknown account and issues nothing', async () => {
    const missing = await resetLink(plainHub, '00000000-0000-4000-8000-000000000000');
    expect(missing.code).toBe(1);
    expect(missing.stdout).toEqual([]);
    expect(missing.stderr.join('')).toContain('account not found');
    const malformed = await resetLink(plainHub, 'not-an-id');
    expect(malformed.code).toBe(1);
    expect(malformed.stderr.join('')).toContain('account not found');
  });
});

describe('logs', () => {
  it('never carry the Resend key', () => {
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('')).not.toContain(TEST_RESEND_KEY);
  });
});
