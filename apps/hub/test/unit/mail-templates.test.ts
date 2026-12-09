import { describe, expect, it } from 'vitest';
import { escapeHtml, invitationMail, mailLocale, passwordResetMail } from '../../src/modules/identity/domain/mail-templates.ts';

const URL_WITH_QUERY = 'https://app.example.com/reset-password?token=abc&next=%2Finvite%2F1';
const HOSTILE = '<img src=x onerror="alert(1)">&\'';

describe('mail locale', () => {
  it('follows the gf_locale cookie and falls back to Vietnamese', () => {
    expect(mailLocale('a=1; gf_locale=en; b=2')).toBe('en');
    expect(mailLocale('gf_locale=vi')).toBe('vi');
    expect(mailLocale('gf_locale=fr')).toBe('vi');
    expect(mailLocale('other_gf_locale=en')).toBe('vi');
    expect(mailLocale('')).toBe('vi');
    expect(mailLocale(null)).toBe('vi');
    expect(mailLocale(undefined)).toBe('vi');
  });
});

describe('mail templates', () => {
  const account = { name: 'Ana', url: URL_WITH_QUERY, expiresInMinutes: 60 };

  it('renders the password reset mail in both languages with its link in both parts', () => {
    const render = passwordResetMail;
    const vi = render({ ...account, locale: 'vi' });
    const en = render({ ...account, locale: 'en' });
    expect(vi.subject).not.toBe(en.subject);
    expect(vi.text).toContain('Chào Ana');
    expect(en.text).toContain('Hi Ana');
    for (const mail of [vi, en]) {
      expect(mail.text).toContain(URL_WITH_QUERY);
      // The HTML part carries the link with its ampersand escaped, as an attribute must.
      expect(mail.html).toContain(`href="${escapeHtml(URL_WITH_QUERY)}"`);
      expect(mail.text).toContain('60');
    }
    expect(vi.html).toContain('lang="vi"');
    expect(en.html).toContain('lang="en"');
  });

  it('escapes a hostile account name in the HTML part and keeps it out of the subject', () => {
    for (const render of [passwordResetMail]) {
      for (const locale of ['vi', 'en'] as const) {
        const mail = render({ ...account, locale, name: HOSTILE });
        expect(mail.html).not.toContain('<img');
        expect(mail.html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;');
        expect(mail.subject).not.toContain('img');
      }
    }
  });

  it('greets without a name when the account has none', () => {
    expect(passwordResetMail({ ...account, locale: 'vi', name: '  ' }).text).toMatch(/^Chào bạn,/);
    expect(passwordResetMail({ ...account, locale: 'en', name: '' }).text).toMatch(/^Hi,/);
  });

  it('cuts a very long name', () => {
    const mail = passwordResetMail({ ...account, locale: 'en', name: 'x'.repeat(500) });
    expect(mail.text).not.toContain('x'.repeat(81));
  });

  const invitation = {
    inviterName: 'Bình',
    inviterEmail: 'binh@example.com',
    workspaceName: 'Shop Hoa',
    url: 'https://app.example.com/invite/0b9c1c7e-5f1d-4d5e-9f00-000000000001',
    expiresInDays: 7,
  };

  it('renders the invitation in both languages with the invitation link, who invites, and to what', () => {
    for (const locale of ['vi', 'en'] as const) {
      const mail = invitationMail({ ...invitation, locale });
      expect(mail.text).toContain(invitation.url);
      expect(mail.html).toContain(`href="${invitation.url}"`);
      expect(mail.text).toContain('Bình (binh@example.com)');
      expect(mail.text).toContain('Shop Hoa');
      expect(mail.text).toContain('7');
    }
  });

  it('keeps the workspace name out of the subject and escapes it and the inviter in the HTML part', () => {
    for (const locale of ['vi', 'en'] as const) {
      const mail = invitationMail({ ...invitation, locale, workspaceName: `Win a prize ${HOSTILE}`, inviterName: HOSTILE });
      expect(mail.subject).not.toContain('prize');
      expect(mail.subject).not.toContain('img');
      expect(mail.html).not.toContain('<img');
      expect(mail.html).toContain('Win a prize &lt;img');
    }
  });

  it('names the inviter by email when it has no name', () => {
    expect(invitationMail({ ...invitation, locale: 'en', inviterName: '' }).text).toContain('binh@example.com (binh@example.com)');
  });
});
