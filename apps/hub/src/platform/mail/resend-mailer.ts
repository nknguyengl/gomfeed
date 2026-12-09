import { MailError, type Mailer, type MailMessage } from './mailer.ts';

export const RESEND_API_URL = 'https://api.resend.com/emails';

/** How long one send may take before it is abandoned. */
export const RESEND_TIMEOUT_MS = 10_000;

export interface ResendMailerOptions {
  /** `HUB_RESEND_API_KEY` (secret: sent only in the Authorization header, never logged). */
  apiKey: string;
  /** `HUB_MAIL_FROM`, e.g. `Gom Feed <no-reply@mail.example.com>`, on a domain verified in Resend. */
  from: string;
  /** Tests pass a fake. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** The longest piece of Resend's error reply kept in a MailError. */
const MAX_REASON = 200;

/** Resend's error reply (`{ statusCode, name, message }`), reduced to a short reason. */
async function reasonOf(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { name?: unknown; message?: unknown };
    const parts = [body.name, body.message].filter((part): part is string => typeof part === 'string' && part.length > 0);
    return parts.join(': ').slice(0, MAX_REASON) || res.statusText;
  } catch {
    return res.statusText;
  }
}

/** Sends through Resend's HTTP API (`POST /emails`), without the SDK. */
export function createResendMailer(options: ResendMailerOptions): Mailer {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? RESEND_TIMEOUT_MS;
  return {
    async send(message: MailMessage): Promise<void> {
      let res: Response;
      try {
        res = await doFetch(RESEND_API_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: options.from, to: [message.to], subject: message.subject, html: message.html, text: message.text }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new MailError(timedOut ? `resend did not answer within ${timeoutMs} ms` : 'resend could not be reached', null, { cause: err });
      }
      if (res.ok) {
        // Drain the body so the connection goes back to the pool.
        await res.arrayBuffer().catch(() => undefined);
        return;
      }
      throw new MailError(`resend refused the mail: ${res.status} ${await reasonOf(res)}`, res.status);
    },
  };
}
