import { createAuthMiddleware } from 'better-auth/api';
import type pg from 'pg';
import type { SocialConfig } from '../../../platform/config.ts';
import type { Logger } from '../../../platform/logger.ts';
import type { Mailer, MailMessage } from '../../../platform/mail/mailer.ts';
import { ac, roles } from '../access-control.ts';
import { createAuth } from '../auth.ts';
import { invitationMail, mailLocale, passwordResetMail } from '../domain/mail-templates.ts';
import { PASSWORD_RESET_OPTIONS, RESET_PASSWORD_TTL_SECONDS } from '../password-reset.ts';
import type { PasswordChange } from './api-key-access.ts';
import { createOrganizationRequestHooks, createOrganizationHooks, type OrganizationHookDeps } from './organization-hooks.ts';
import { checkSocialSignIn } from './social-sign-in-check.ts';

/** Invitation links stay valid for seven days. */
const INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;

export { RESET_PASSWORD_TTL_SECONDS };

/**
 * One mail of a kind per recipient in this window: asking again sooner sends nothing, so the hub
 * cannot be used to flood an address. Per process, like the other in-memory limits.
 */
export const MAIL_COOLDOWN_MS = 5 * 60_000;

/**
 * better-auth's request limits on the routes that send mail (per client address, in seconds),
 * stated here rather than left to the library's defaults. better-auth applies them where its rate
 * limiter runs (`NODE_ENV=production`).
 */
const MAIL_ROUTE_LIMITS = {
  '/request-password-reset': { window: 60, max: 3 },
};

export type AuthMailKind = 'password_reset' | 'invitation';

/** What better-auth hands `sendInvitationEmail`, as far as the mail needs it. */
export interface InvitationMailData {
  id: string;
  email: string;
  organization: { name: string };
  inviter: { user: { name: string; email: string } };
}

/**
 * The hub's auth mail. Each call returns at once: the mail goes out in the background, so an
 * answer takes as long whether or not a mail was due (the forgot-password page must not tell an
 * unknown address from a known one), and a transport that fails or hangs never fails the request.
 * Failures are logged with the kind of mail, never its content.
 */
export interface AuthMail {
  passwordReset(user: { id: string; email: string; name: string }, token: string, request: Request | undefined): void;
  invitation(data: InvitationMailData, request: Request | undefined): void;
}

export interface AuthMailDeps {
  mailer: Mailer;
  /** `BETTER_AUTH_URL`: the public origin of the app; every link is built on it, never on a request's Host. */
  baseURL: string;
  logger: Logger;
  cooldownMs?: number;
  /** Tests move time. */
  clock?: () => number;
}

/** The most recipients remembered for the cooldown; the oldest is forgotten first. */
const MAX_COOLDOWN_KEYS = 10_000;

export function createAuthMail(deps: AuthMailDeps): AuthMail {
  const origin = new URL(deps.baseURL).origin;
  const cooldownMs = deps.cooldownMs ?? MAIL_COOLDOWN_MS;
  const clock = deps.clock ?? Date.now;
  /** `kind:recipient` → when the last mail of that kind went out; insertion order is age order. */
  const lastSent = new Map<string, number>();

  /** Takes the recipient's slot for `kind`; false while the last mail of that kind is too recent. */
  function claim(key: string): boolean {
    const now = clock();
    const last = lastSent.get(key);
    if (last !== undefined && now - last < cooldownMs) return false;
    lastSent.delete(key);
    lastSent.set(key, now);
    if (lastSent.size > MAX_COOLDOWN_KEYS) {
      const oldest = lastSent.keys().next().value;
      if (oldest !== undefined) lastSent.delete(oldest);
    }
    return true;
  }

  function deliver(kind: AuthMailKind, ref: Record<string, string>, message: MailMessage): void {
    const key = `${kind}:${message.to.toLowerCase()}`;
    if (!claim(key)) {
      deps.logger.info({ kind, ...ref }, 'mail skipped: one of this kind went to the address recently');
      return;
    }
    void deps.mailer.send(message).then(
      () => deps.logger.info({ kind, ...ref }, 'mail sent'),
      (err: unknown) => {
        // A failed mail does not hold the slot: asking again may send it.
        lastSent.delete(key);
        deps.logger.error({ err, kind, ...ref }, 'mail failed');
      },
    );
  }

  const localeOf = (request: Request | undefined) => mailLocale(request?.headers.get('cookie'));

  return {
    passwordReset(user, token, request) {
      const link = `${origin}/reset-password?token=${encodeURIComponent(token)}`;
      const mail = passwordResetMail({ locale: localeOf(request), name: user.name, url: link, expiresInMinutes: RESET_PASSWORD_TTL_SECONDS / 60 });
      deliver('password_reset', { userId: user.id }, { to: user.email, ...mail });
    },

    invitation(data, request) {
      const mail = invitationMail({
        locale: localeOf(request),
        inviterName: data.inviter.user.name,
        inviterEmail: data.inviter.user.email,
        workspaceName: data.organization.name,
        url: `${origin}/invite/${encodeURIComponent(data.id)}`,
        expiresInDays: INVITATION_TTL_SECONDS / 86_400,
      });
      deliver('invitation', { invitationId: data.id }, { to: data.email, ...mail });
    },
  };
}

/** The user in the answer of a successful `POST /change-password`. */
function changedUserId(returned: unknown): string | undefined {
  const user = (returned as { user?: { id?: unknown } } | null | undefined)?.user;
  return typeof user?.id === 'string' ? user.id : undefined;
}

export interface IdentityAuthSettings {
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  /**
   * The transport when the hub runs with mail: password reset and invitation mail. Null: neither,
   * as before mail existed.
   */
  mailer: Mailer | null;
  /** Takes away what else acts for a user whose password was just replaced: their API keys. */
  onPasswordChange: (userId: string, how: PasswordChange) => Promise<void>;
  /** The sign-in providers that are on; a provider without a client is not registered. */
  social: SocialConfig;
}

/**
 * better-auth configured for the hub: workspace roles, invitation links, organization hooks
 * (leaving included), and with a mailer, the mail flows. Signing up is open to anyone and the new
 * account is signed in at once; its email is never verified.
 */
export function createIdentityAuth(appPool: pg.Pool, settings: IdentityAuthSettings, hookDeps: OrganizationHookDeps) {
  const organizationRequests = createOrganizationRequestHooks(hookDeps);
  const redirectOrigins = [new URL(settings.baseURL).origin, ...settings.trustedOrigins];
  const mail = settings.mailer ? createAuthMail({ mailer: settings.mailer, baseURL: settings.baseURL, logger: hookDeps.logger }) : null;
  return createAuth(appPool, {
    secret: settings.secret,
    baseURL: settings.baseURL,
    extend: {
      trustedOrigins: settings.trustedOrigins,
      socialProviders: {
        ...(settings.social.google ? { google: { ...settings.social.google } } : {}),
        ...(settings.social.facebook ? { facebook: { ...settings.social.facebook } } : {}),
      },
      // An email that already has an account is linked only when both sides vouch for it: the
      // account's email is verified (only one a provider created is) and the provider says its email is verified. Google does, for
      // the addresses it confirmed; Facebook never says so, so it is refused and the person signs in
      // with the password. No provider is trusted past that: a trusted one would link an address it
      // had not confirmed.
      account: { accountLinking: { enabled: true } },
      hooks: {
        before: createAuthMiddleware(async (ctx) => {
          if (ctx.path === '/sign-in/social') checkSocialSignIn(ctx.body, redirectOrigins);
          await organizationRequests.before(ctx);
        }),
        after: createAuthMiddleware(async (ctx) => {
          await organizationRequests.after(ctx);
          // better-auth has a callback for a reset, none for a change; a refused change returns no user.
          if (ctx.path === '/change-password') {
            const userId = changedUserId(ctx.context.returned);
            if (userId) await settings.onPasswordChange(userId, 'password_changed');
          }
        }),
      },
      // Checking a password is the hub's to do, behind its own limit (deleting a workspace); over
      // HTTP it would let a stolen session guess the password under better-auth's looser limit.
      // Emails are never verified, so better-auth's verification routes stay off too.
      disabledPaths: ['/verify-password', '/send-verification-email', '/verify-email'],
      rateLimit: { customRules: MAIL_ROUTE_LIMITS },
      // A reset token is taken the same way with or without mail: without it, the only tokens are
      // the ones an operator issues (`hub system users reset-link`), and asking for one by mail is refused.
      emailAndPassword: {
        enabled: true,
        ...PASSWORD_RESET_OPTIONS,
        onPasswordReset: ({ user }) => settings.onPasswordChange(user.id, 'password_reset'),
        ...(mail ? { sendResetPassword: async ({ user, token }, request) => mail.passwordReset(user, token, request) } : {}),
      },
    },
    organization: {
      ac,
      roles,
      creatorRole: 'owner',
      invitationExpiresIn: INVITATION_TTL_SECONDS,
      // Without mail the inviter copies the link from the members page; with it, the link is also mailed.
      sendInvitationEmail: async (data, request) => mail?.invitation(data, request),
      organizationHooks: createOrganizationHooks(hookDeps),
    },
  });
}

export type IdentityAuth = ReturnType<typeof createIdentityAuth>;
