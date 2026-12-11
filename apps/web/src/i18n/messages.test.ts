import { BASE_ERROR_CODES } from 'better-auth';
import { organization } from 'better-auth/plugins/organization';
import { describe, expect, it } from 'vitest';

import { KNOWN_AUDIT_ACTIONS } from '@/features/audit/audit-actions';
import { JOB_KIND_KEYS } from '@/lib/agent-display';
import { AUTH_ERROR_CODES } from '@/lib/auth-errors';

import en from '../../messages/en.json';
import vi from '../../messages/vi.json';
import { resolveLocale } from './config';

function keyPaths(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null) return [prefix];
  return Object.entries(node).flatMap(([key, value]) => keyPaths(value, prefix ? `${prefix}.${key}` : key));
}

describe('messages', () => {
  it('have the same keys in Vietnamese and English', () => {
    expect(keyPaths(en).sort()).toEqual(keyPaths(vi).sort());
  });

  it('have no empty strings', () => {
    for (const catalog of [vi, en]) {
      const empty = keyPaths(catalog).filter((path) => {
        const value = path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], catalog);
        return typeof value !== 'string' || value.trim() === '';
      });
      expect(empty).toEqual([]);
    }
  });
});

describe('error and label words', () => {
  const keys = { vi: new Set(keyPaths(vi)), en: new Set(keyPaths(en)) };
  const missing = (paths: readonly string[]) =>
    Object.entries(keys).flatMap(([locale, set]) => paths.filter((path) => !set.has(path)).map((path) => `${locale}: ${path}`));

  it('word every better-auth code the web tells in its own words', () => {
    expect(missing(AUTH_ERROR_CODES.map((code) => `auth.errors.${code}`))).toEqual([]);
  });

  it('only name better-auth codes better-auth sends, TOO_MANY_REQUESTS being the web\'s name for its 429', () => {
    const sent = new Set([...Object.keys(BASE_ERROR_CODES), ...Object.keys(organization().$ERROR_CODES), 'TOO_MANY_REQUESTS']);
    expect(AUTH_ERROR_CODES.filter((code) => !sent.has(code))).toEqual([]);
  });

  it('name every job kind', () => {
    expect(missing(Object.values(JOB_KIND_KEYS).map((key) => `agents.jobs.kinds.${key}`))).toEqual([]);
  });

  it('say in words every action the activity log knows', () => {
    expect(missing(KNOWN_AUDIT_ACTIONS.map((action) => `audit.actions.${action}`))).toEqual([]);
  });

  it('never put a code in the sentence; it goes under Details', () => {
    const coded = [vi, en].flatMap((catalog) => sellerStrings(catalog).filter(([, text]) => /\((Mã|Code):/.test(text)).map(([path]) => path));
    expect(coded).toEqual([]);
  });
});

/** Every string of a catalog with its key path, outside the namespaces where the wording is for operators. */
function sellerStrings(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return OPERATOR_NAMESPACES.has(path) ? [] : sellerStrings(value, path);
  });
}

/**
 * The back office and the Signal Room are read by operators, who keep the technical terms; the
 * component kit is only served by a development server, to the people building the app.
 */
const OPERATOR_NAMESPACES = new Set(['admin', 'signals', 'kit']);

/** The text a reader sees: ICU argument names such as `{job}` or `{count, plural, ...}` are code. */
const visibleText = (message: string) => message.replace(/\{\s*\w+/g, '{');

/**
 * Words a seller does not use. A Vietnamese sentence says "không gian làm việc", "mã", "điểm tối
 * thiểu", "AI" and so on instead; a code or command is shown under Details or in an advanced fold.
 */
const TECHNICAL_WORD = /(?<![\p{L}\p{N}_])(workspace|token|slug|IANA|LLM|prompt|ngưỡng|UUID|JSON|API|webhook|cron|backend|proxy|cookie)s?(?![\p{L}\p{N}_])/iu;

/**
 * The only seller strings that may keep a technical word, each because the seller meets the same
 * word outside Gomfeed and has to match it.
 */
const TECHNICAL_WORD_ALLOWED: ReadonlySet<string> = new Set([
  // BotFather and Discord call the value to paste a "token": the label names it in brackets.
  'settings.integrations.tokenLabel',
  // The AI provider page is only for whoever runs their own Gomfeed; each provider's console calls it an "API key".
  'settings.llm.editDescription',
  'settings.llm.form.apiKey',
  'settings.llm.form.apiKeyOptional',
  'settings.llm.form.anthropicKey',
  'settings.llm.table.anthropicApi',
  'settings.llm.key.title',
]);

describe('Vietnamese wording for sellers', () => {
  const strings = sellerStrings(vi).map(([path, message]) => [path, visibleText(message)] as const);

  it('says "khách tiềm năng" rather than "lead"', () => {
    expect(strings.filter(([, text]) => /\blead/i.test(text)).map(([path]) => path)).toEqual([]);
  });

  it('never names the hub', () => {
    expect(strings.filter(([, text]) => /\bhub\b/i.test(text)).map(([path]) => path)).toEqual([]);
  });

  it('keeps technical words out of the sentences, outside the allowed labels', () => {
    const technical = strings.filter(([path, text]) => !TECHNICAL_WORD_ALLOWED.has(path) && TECHNICAL_WORD.test(text)).map(([path]) => path);
    expect(technical).toEqual([]);
  });

  it('allows a technical word only where a seller still finds it', () => {
    const allowed = strings.filter(([path]) => TECHNICAL_WORD_ALLOWED.has(path));
    expect(allowed.map(([path]) => path).sort()).toEqual([...TECHNICAL_WORD_ALLOWED].sort());
    expect(allowed.every(([, text]) => TECHNICAL_WORD.test(text))).toBe(true);
  });

  it('skips only the operator namespaces', () => {
    expect(strings.some(([path]) => path.startsWith('leads.'))).toBe(true);
    expect(strings.some(([path]) => path.startsWith('admin.') || path.startsWith('signals.') || path.startsWith('kit.'))).toBe(false);
  });
});

describe('English wording for sellers', () => {
  const strings = sellerStrings(en).map(([path, message]) => [path, visibleText(message)] as const);

  it('never names the hub', () => {
    expect(strings.filter(([, text]) => /\bhub\b/i.test(text)).map(([path]) => path)).toEqual([]);
  });
});

describe('spelling', () => {
  it('writes the brand as Gomfeed, in one word', () => {
    expect([vi, en].flatMap((catalog) => allStrings(catalog).filter(([, text]) => /Gom\s+Feed/i.test(text)).map(([path]) => path))).toEqual([]);
  });

  it('puts the Vietnamese tone mark on the main vowel: hủy, xóa, khóa, hóa, tùy', () => {
    expect(allStrings(vi).filter(([, text]) => /(huỷ|xoá|khoá|hoá|tuỳ)|[óòỏõọ]a\p{L}|[úùủũụ]y\p{L}/iu.test(text)).map(([path]) => path)).toEqual([]);
  });
});

/** Every string of a catalog with its key path, operator namespaces included. */
function allStrings(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => allStrings(value, prefix ? `${prefix}.${key}` : key));
}

describe('resolveLocale', () => {
  it('keeps a supported locale and falls back to Vietnamese otherwise', () => {
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale('vi')).toBe('vi');
    expect(resolveLocale('fr')).toBe('vi');
    expect(resolveLocale(undefined)).toBe('vi');
  });
});
