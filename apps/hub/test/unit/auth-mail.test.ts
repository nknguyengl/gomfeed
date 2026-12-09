import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createAuthMail, MAIL_COOLDOWN_MS } from '../../src/modules/identity/app/identity-auth.ts';
import { createLogger } from '../../src/platform/logger.ts';
import type { MailMessage, Mailer } from '../../src/platform/mail/mailer.ts';

const BASE = 'https://app.example.com';
const USER = { id: 'u1', email: 'Ana@Example.com', name: 'Ana' };

function setup(options: { fail?: boolean } = {}) {
  const sent: MailMessage[] = [];
  const raw: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      raw.push(chunk.toString());
      callback();
    },
  });
  const mailer: Mailer = {
    async send(message) {
      sent.push(message);
      if (options.fail) throw new Error('transport down');
    },
  };
  let now = 1_000_000;
  const mail = createAuthMail({ mailer, baseURL: `${BASE}/`, logger: createLogger({ destination, level: 'debug' }), clock: () => now });
  return { mail, sent, raw, advance: (ms: number) => (now += ms) };
}

/** Lets the background send settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const request = (headers: Record<string, string>) => new Request('https://evil.example.net/api/auth/x', { headers });

describe('auth mail', () => {
  it('builds the reset link on BETTER_AUTH_URL, not on the request host', async () => {
    const { mail, sent } = setup();
    mail.passwordReset(USER, 'tok.en', request({ host: 'evil.example.net' }));
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(USER.email);
    expect(sent[0]!.text).toContain(`${BASE}/reset-password?token=tok.en`);
    expect(sent[0]!.text).not.toContain('evil.example.net');
  });

  it('builds the reset link on the web page of BETTER_AUTH_URL and the invitation link on /invite/[id]', async () => {
    const { mail, sent } = setup();
    mail.passwordReset(USER, 'reset-token', undefined);
    mail.invitation({ id: 'inv-1', email: 'bob@example.com', organization: { name: 'Shop' }, inviter: { user: { name: 'Ana', email: 'ana@example.com' } } }, undefined);
    await settle();
    expect(sent[0]!.text).toContain(`${BASE}/reset-password?token=reset-token`);
    expect(sent[1]!.to).toBe('bob@example.com');
    expect(sent[1]!.text).toContain(`${BASE}/invite/inv-1`);
  });

  it('writes in the language of the gf_locale cookie', async () => {
    const { mail, sent } = setup();
    mail.passwordReset(USER, 't', request({ cookie: 'gf_locale=en' }));
    mail.passwordReset({ ...USER, email: 'other@example.com' }, 't', request({}));
    await settle();
    expect(sent[0]!.subject).toBe('Reset your Gom Feed password');
    expect(sent[1]!.subject).toBe('Đặt lại mật khẩu Gom Feed');
  });

  it('sends one mail of a kind per address per cooldown window, whatever the case of the address', async () => {
    const { mail, sent, advance } = setup();
    mail.passwordReset(USER, 't1', undefined);
    mail.passwordReset({ ...USER, email: 'ana@example.com' }, 't2', undefined);
    // Another kind to the same address is its own window.
    mail.invitation({ id: 'inv-1', email: 'ana@example.com', organization: { name: 'Shop' }, inviter: { user: { name: 'Bình', email: 'binh@example.com' } } }, undefined);
    await settle();
    expect(sent.map((m) => m.to.toLowerCase())).toEqual(['ana@example.com', 'ana@example.com']);
    expect(sent[1]!.text).toContain(`${BASE}/invite/inv-1`);
    advance(MAIL_COOLDOWN_MS - 1);
    mail.passwordReset(USER, 't3', undefined);
    await settle();
    expect(sent).toHaveLength(2);
    advance(1);
    mail.passwordReset(USER, 't4', undefined);
    await settle();
    expect(sent).toHaveLength(3);
    expect(sent[2]!.text).toContain('token=t4');
  });

  it('returns before the mail goes out, logs a failure without the body, and lets a retry through', async () => {
    const { mail, sent, raw } = setup({ fail: true });
    expect(mail.passwordReset(USER, 'secret-token', undefined)).toBeUndefined();
    await settle();
    const log = raw.join('');
    expect(log).toContain('mail failed');
    expect(log).toContain('password_reset');
    expect(log).not.toContain('secret-token');
    expect(log).not.toContain('Đặt lại');
    mail.passwordReset(USER, 'again', undefined);
    await settle();
    expect(sent).toHaveLength(2);
  });
});
