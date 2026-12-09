/** One mail to one recipient: a plain-text body next to the HTML one, for clients that show only text. */
export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Sends transactional mail. The hub has one transport (Resend); tests pass a fake, which is what
 * keeps the auth flows independent of it. `send` rejects when the transport refused or did not
 * answer in time; callers decide whether that fails their operation.
 */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/**
 * The transport refused a mail or could not be reached. The message names the status and the
 * transport's own reason, never the mail's content or the credentials.
 */
export class MailError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MailError';
    this.status = status;
  }
}
