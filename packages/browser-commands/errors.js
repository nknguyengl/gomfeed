// Errors the commands throw. Each carries a machine-readable `code`, a `hint` for the member and the exit
// status the command host ends with; the agent maps both to its own error codes.

export const EXIT_CODES = {
  GENERIC_ERROR: 1,
  USAGE_ERROR: 2,
  EMPTY_RESULT: 66,
  TEMPFAIL: 75,
  NOPERM: 77,
  CONFIG_ERROR: 78,
};

export class CliError extends Error {
  constructor(code, message, hint, exitCode = EXIT_CODES.GENERIC_ERROR) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.hint = hint;
    this.exitCode = exitCode;
  }
}

export class CommandExecutionError extends CliError {
  constructor(message, hint) {
    super('COMMAND_EXEC', message, hint, EXIT_CODES.GENERIC_ERROR);
  }
}

export class AuthRequiredError extends CliError {
  constructor(domain, message, hint) {
    super('AUTH_REQUIRED', message ?? `Not logged in to ${domain}`, hint ?? `Open this profile's Chrome window and log in to https://${domain}`, EXIT_CODES.NOPERM);
    this.domain = domain;
  }
}

export class ArgumentError extends CliError {
  constructor(message, hint) {
    super('ARGUMENT', message, hint, EXIT_CODES.USAGE_ERROR);
  }
}

export class EmptyResultError extends CliError {
  constructor(command, hint) {
    super('EMPTY_RESULT', `${command} returned no data`, hint ?? 'The page structure may have changed, or you may need to log in', EXIT_CODES.EMPTY_RESULT);
  }
}

/**
 * A feed page that opened and gave no posts for a reason worth telling the member. `reason` is one of the
 * agent protocol's read warnings; the exit status stays "no rows", so nothing treats the read as failed.
 */
export class EmptyFeedError extends CliError {
  constructor(reason, command, detail) {
    super(`SC_${reason}`, `${command} returned no data: ${detail}`, undefined, EXIT_CODES.EMPTY_RESULT);
  }
}

export class TimeoutError extends CliError {
  constructor(label, seconds, hint) {
    super('TIMEOUT', `${label} timed out after ${seconds}s`, hint ?? 'Try again later', EXIT_CODES.TEMPFAIL);
  }
}

/** A JSON endpoint answered with an HTML page: a login wall, a rate limit or a bot challenge. */
export class LoginWallError extends CliError {
  constructor(message, status, url, bodyPreview, hint) {
    super('LOGIN_WALL', message, hint ?? 'The site returned a page instead of data: log in again in this profile\'s Chrome window, or wait a few minutes before retrying.', EXIT_CODES.NOPERM);
    this.status = status;
    this.url = url;
    this.bodyPreview = bodyPreview;
  }
}

/** Throws a LoginWallError for the sniffer's sentinel; otherwise returns the value unchanged. */
export function throwIfLoginWall(value, opts = {}) {
    if (value && typeof value === 'object' && value.__loginWall === true && typeof value.status === 'number') {
        throw new LoginWallError(`Server returned HTML instead of JSON (status=${value.status}). Likely a login wall, rate limit, or WAF challenge.`, value.status, opts.url || value.url || '', value.bodyPreview);
    }
    return value;
}
