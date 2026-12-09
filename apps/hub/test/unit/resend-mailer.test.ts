import { describe, expect, it, vi } from 'vitest';
import { MailError } from '../../src/platform/mail/mailer.ts';
import { createResendMailer, RESEND_API_URL } from '../../src/platform/mail/resend-mailer.ts';

// A fake key of Resend's shape; not a real credential.
const KEY = 're_FakeKeyForTests_0000000000';
const MESSAGE = { to: 'ana@example.com', subject: 'Hello', html: '<p>secret body</p>', text: 'secret body' };

describe('Resend mailer', () => {
  it('posts the mail to Resend with the key as bearer and the configured sender', async () => {
    const fetchFake = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ id: 'm1' }), { status: 200 }));
    await createResendMailer({ apiKey: KEY, from: 'Gom Feed <no-reply@mail.example.com>', fetch: fetchFake }).send(MESSAGE);
    expect(fetchFake).toHaveBeenCalledOnce();
    const [url, init] = fetchFake.mock.calls[0]!;
    expect(url).toBe(RESEND_API_URL);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init?.body as string)).toEqual({
      from: 'Gom Feed <no-reply@mail.example.com>',
      to: ['ana@example.com'],
      subject: 'Hello',
      html: '<p>secret body</p>',
      text: 'secret body',
    });
  });

  it('rejects a refusal with the status and Resend reason, never the body or the key', async () => {
    const fetchFake = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ statusCode: 422, name: 'validation_error', message: 'The domain is not verified' }), { status: 422 }),
    );
    const error = await createResendMailer({ apiKey: KEY, from: 'a@b.co', fetch: fetchFake })
      .send(MESSAGE)
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MailError);
    expect((error as MailError).status).toBe(422);
    expect((error as Error).message).toContain('validation_error: The domain is not verified');
    expect((error as Error).message).not.toContain('secret body');
    expect((error as Error).message).not.toContain(KEY);
  });

  it('rejects a refusal without a JSON reason using the status text', async () => {
    const fetchFake = vi.fn<typeof fetch>(async () => new Response('nope', { status: 401, statusText: 'Unauthorized' }));
    await expect(createResendMailer({ apiKey: KEY, from: 'a@b.co', fetch: fetchFake }).send(MESSAGE)).rejects.toThrow(/401 Unauthorized/);
  });

  it('gives up when Resend does not answer in time', async () => {
    const hanging: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const error = await createResendMailer({ apiKey: KEY, from: 'a@b.co', fetch: hanging, timeoutMs: 20 })
      .send(MESSAGE)
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MailError);
    expect((error as MailError).status).toBeNull();
    expect((error as Error).message).toMatch(/did not answer within 20 ms/);
  });

  it('rejects when Resend cannot be reached', async () => {
    const fetchFake = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(createResendMailer({ apiKey: KEY, from: 'a@b.co', fetch: fetchFake }).send(MESSAGE)).rejects.toThrow(/could not be reached/);
  });
});
