import { beforeEach, describe, expect, it, vi } from 'vitest';

const set = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({ cookies: async () => ({ set }) }));

import { setLocale } from './actions';
import { LOCALE_COOKIE } from './config';

describe('setLocale', () => {
  beforeEach(() => set.mockClear());

  it('stores a supported locale for a year on every path', async () => {
    await setLocale('en');
    expect(set).toHaveBeenCalledWith(LOCALE_COOKIE, 'en', { path: '/', sameSite: 'lax', maxAge: 31_536_000 });
  });

  it.each(['fr', '', 'VI', null, 42])('rejects %j without writing a cookie', async (value) => {
    await expect(setLocale(value)).rejects.toThrow(TypeError);
    expect(set).not.toHaveBeenCalled();
  });
});
