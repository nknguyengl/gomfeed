import { describe, expect, it } from 'vitest';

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

/** Every string of a catalog with its key path, outside the namespaces where the wording is for operators. */
function sellerStrings(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return OPERATOR_NAMESPACES.has(path) ? [] : sellerStrings(value, path);
  });
}

/** The back office and the Signal Room are read by operators, who keep the technical terms. */
const OPERATOR_NAMESPACES = new Set(['admin', 'signals']);

/** The text a reader sees: ICU argument names such as `{job}` or `{count, plural, ...}` are code. */
const visibleText = (message: string) => message.replace(/\{\s*\w+/g, '{');

describe('Vietnamese wording for sellers', () => {
  const strings = sellerStrings(vi).map(([path, message]) => [path, visibleText(message)] as const);

  it('says "khách tiềm năng" rather than "lead"', () => {
    expect(strings.filter(([, text]) => /\blead/i.test(text)).map(([path]) => path)).toEqual([]);
  });

  it('never names the hub', () => {
    expect(strings.filter(([, text]) => /\bhub\b/i.test(text)).map(([path]) => path)).toEqual([]);
  });

  it('skips only the operator namespaces', () => {
    expect(strings.some(([path]) => path.startsWith('leads.'))).toBe(true);
    expect(strings.some(([path]) => path.startsWith('admin.') || path.startsWith('signals.'))).toBe(false);
  });
});

describe('English wording for sellers', () => {
  const strings = sellerStrings(en).map(([path, message]) => [path, visibleText(message)] as const);

  it('never names the hub', () => {
    expect(strings.filter(([, text]) => /\bhub\b/i.test(text)).map(([path]) => path)).toEqual([]);
  });
});

describe('resolveLocale', () => {
  it('keeps a supported locale and falls back to Vietnamese otherwise', () => {
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale('vi')).toBe('vi');
    expect(resolveLocale('fr')).toBe('vi');
    expect(resolveLocale(undefined)).toBe('vi');
  });
});
