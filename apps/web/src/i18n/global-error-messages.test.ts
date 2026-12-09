import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import vi from '../../messages/vi.json';

import { GLOBAL_ERROR_MESSAGES } from './global-error-messages';

describe('global error messages', () => {
  it.each([
    ['vi', vi],
    ['en', en],
  ] as const)('match the %s message file', (locale, messages) => {
    const copy = GLOBAL_ERROR_MESSAGES[locale];
    expect(copy.errors).toEqual({ title: messages.errors.title, code: messages.errors.code, load: messages.errors.load });
    expect(copy.common).toEqual({ retry: messages.common.retry });
  });
});
