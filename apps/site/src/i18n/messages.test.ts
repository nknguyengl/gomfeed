import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import vi from '../../messages/vi.json';

function keyPaths(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null) return [prefix];
  return Object.entries(node).flatMap(([key, value]) => keyPaths(value, prefix ? `${prefix}.${key}` : key));
}

describe('messages', () => {
  it('have the same keys in Vietnamese and English', () => {
    expect(keyPaths(en).sort()).toEqual(keyPaths(vi).sort());
  });

  // gomfeed.com has no accounts, no prices and no trial: the app is downloaded and run, and the demo is open to all.
  // "trọn gói" (all-in, as a builder advertises) is not a plan.
  it('never speak of an account, a price or a trial', () => {
    const FORBIDDEN = /đăng ký|đăng nhập|miễn phí|dùng thử|(?<!trọn )\bgói\b|sign[ -]?up|sign[ -]?in|\bfree\b|\btrial\b|pricing/i;
    for (const catalog of [vi, en]) {
      const words = keyPaths(catalog).flatMap((path) => {
        const value = path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], catalog);
        return typeof value === 'string' && FORBIDDEN.test(value) ? [`${path}: ${value}`] : [];
      });
      expect(words).toEqual([]);
    }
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
