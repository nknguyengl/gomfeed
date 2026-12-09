/**
 * The hub's transactional mail: verifying an email, resetting a password, an invitation to a
 * workspace. Pure functions of their input; every value that comes from a user (names, workspace
 * names) is escaped in the HTML part and kept out of subjects, so a mail cannot be made to carry
 * someone's markup or a workspace's name as its headline.
 */

export const MAIL_LOCALES = ['vi', 'en'] as const;
export type MailLocale = (typeof MAIL_LOCALES)[number];

/** The web app's language cookie; the mail follows the language the reader picked. */
export const LOCALE_COOKIE = 'gf_locale';

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

const isMailLocale = (value: string): value is MailLocale => (MAIL_LOCALES as readonly string[]).includes(value);

/** The language of a request's `Cookie` header: `gf_locale` when it names a known one, else Vietnamese. */
export function mailLocale(cookieHeader: string | null | undefined): MailLocale {
  for (const part of (cookieHeader ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== LOCALE_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return isMailLocale(value) ? value : 'vi';
  }
  return 'vi';
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** The longest user-given name a mail repeats; longer ones are cut, so a name cannot fill the mail. */
const MAX_NAME = 80;

/** A user-given name on one line, trimmed and cut to `MAX_NAME`. */
function plainName(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_NAME ? `${flat.slice(0, MAX_NAME - 1)}…` : flat;
}

interface Layout {
  locale: MailLocale;
  subject: string;
  greeting: string;
  /** Paragraphs before the button; HTML already escaped where it holds user data. */
  lead: { html: string; text: string }[];
  action: string;
  url: string;
  /** Paragraphs after the button, plain text without user data. */
  after: string[];
}

const FOOTER: Record<MailLocale, string> = {
  vi: 'Gom Feed. Thư này được gửi tự động, vui lòng không trả lời.',
  en: 'Gom Feed. This message was sent automatically; please do not reply.',
};

const LINK_FALLBACK: Record<MailLocale, string> = {
  vi: 'Nếu nút không mở được, chép đường dẫn này vào trình duyệt:',
  en: 'If the button does not work, copy this link into your browser:',
};

/** One layout for every mail: greeting, lead, one button with its link spelled out, notes, footer. */
function render(layout: Layout): RenderedMail {
  const url = escapeHtml(layout.url);
  const paragraph = (inner: string) => `<p style="margin:0 0 16px">${inner}</p>`;
  const html = [
    '<!doctype html>',
    `<html lang="${layout.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(layout.subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f6f6f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f1f1c;font-size:15px;line-height:1.5">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">',
    paragraph(escapeHtml(layout.greeting)),
    ...layout.lead.map((p) => paragraph(p.html)),
    `<p style="margin:24px 0"><a href="${url}" style="display:inline-block;background:#1f1f1c;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:6px;font-weight:600">${escapeHtml(layout.action)}</a></p>`,
    paragraph(`${escapeHtml(LINK_FALLBACK[layout.locale])}<br><a href="${url}" style="color:#1f5fbf;word-break:break-all">${url}</a>`),
    ...layout.after.map((p) => paragraph(escapeHtml(p))),
    `<p style="margin:24px 0 0;color:#6b6b66;font-size:13px">${escapeHtml(FOOTER[layout.locale])}</p>`,
    '</div></body></html>',
  ].join('');
  const text = [layout.greeting, ...layout.lead.map((p) => p.text), `${layout.action}: ${layout.url}`, ...layout.after, FOOTER[layout.locale]].join('\n\n');
  return { subject: layout.subject, html, text: `${text}\n` };
}

const plain = (text: string) => ({ html: escapeHtml(text), text });

function greeting(locale: MailLocale, name: string): string {
  const who = plainName(name);
  if (locale === 'en') return who ? `Hi ${who},` : 'Hi,';
  return who ? `Chào ${who},` : 'Chào bạn,';
}

export interface AccountMailInput {
  locale: MailLocale;
  /** The account's name, as its owner typed it. */
  name: string;
  url: string;
  /** How long the link works, in minutes. */
  expiresInMinutes: number;
}

/** "Reset your password": the link opens the page that sets a new one. */
export function passwordResetMail(input: AccountMailInput): RenderedMail {
  const { locale, url, expiresInMinutes: minutes } = input;
  if (locale === 'en') {
    return render({
      locale,
      subject: 'Reset your Gom Feed password',
      greeting: greeting(locale, input.name),
      lead: [plain('Someone asked to reset the password of your Gom Feed account. Choose a new password with the button below.')],
      action: 'Choose a new password',
      url,
      after: [
        `The link works for ${minutes} minutes and only once. Setting a new password signs out every device.`,
        'If you did not ask for this, ignore this message: your password stays as it is.',
      ],
    });
  }
  return render({
    locale,
    subject: 'Đặt lại mật khẩu Gom Feed',
    greeting: greeting(locale, input.name),
    lead: [plain('Có người vừa yêu cầu đặt lại mật khẩu tài khoản Gom Feed của bạn. Chọn mật khẩu mới bằng nút bên dưới.')],
    action: 'Chọn mật khẩu mới',
    url,
    after: [
      `Đường dẫn dùng được một lần, trong ${minutes} phút. Đặt mật khẩu mới sẽ đăng xuất mọi thiết bị.`,
      'Nếu bạn không yêu cầu, hãy bỏ qua thư này: mật khẩu của bạn vẫn giữ nguyên.',
    ],
  });
}

export interface InvitationMailInput {
  locale: MailLocale;
  inviterName: string;
  inviterEmail: string;
  workspaceName: string;
  /** The invitation page, the same link the members page copies. */
  url: string;
  expiresInDays: number;
}

/** "You are invited": names who invites to what in the body only; the subject stays generic. */
export function invitationMail(input: InvitationMailInput): RenderedMail {
  const { locale, url, expiresInDays: days } = input;
  const inviter = plainName(input.inviterName) || input.inviterEmail;
  const who = { html: `<b>${escapeHtml(inviter)}</b> (${escapeHtml(input.inviterEmail)})`, text: `${inviter} (${input.inviterEmail})` };
  const workspace = { html: `<b>${escapeHtml(plainName(input.workspaceName))}</b>`, text: plainName(input.workspaceName) };
  if (locale === 'en') {
    return render({
      locale,
      subject: 'You are invited to a workspace on Gom Feed',
      greeting: 'Hi,',
      lead: [{ html: `${who.html} invites you to the workspace ${workspace.html} on Gom Feed.`, text: `${who.text} invites you to the workspace ${workspace.text} on Gom Feed.` }],
      action: 'Open the invitation',
      url,
      after: [
        `Sign in or create an account with this email address to accept. The invitation expires in ${days} days.`,
        'If you do not know the sender, ignore this message.',
      ],
    });
  }
  return render({
    locale,
    subject: 'Bạn được mời vào một không gian làm việc trên Gom Feed',
    greeting: 'Chào bạn,',
    lead: [{ html: `${who.html} mời bạn vào không gian làm việc ${workspace.html} trên Gom Feed.`, text: `${who.text} mời bạn vào không gian làm việc ${workspace.text} trên Gom Feed.` }],
    action: 'Mở lời mời',
    url,
    after: [
      `Đăng nhập hoặc tạo tài khoản bằng chính địa chỉ email này để nhận lời mời. Lời mời hết hạn sau ${days} ngày.`,
      'Nếu bạn không biết người gửi, hãy bỏ qua thư này.',
    ],
  });
}
