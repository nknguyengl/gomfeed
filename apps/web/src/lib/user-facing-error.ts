/**
 * An error whose message the web wrote itself, already in the reader's words (a check of a pasted
 * token, a social sign-in refusal). It is the only error whose message is shown as is: any other
 * error's message may be a browser's or a library's English ("Failed to fetch", a zod dump).
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}
