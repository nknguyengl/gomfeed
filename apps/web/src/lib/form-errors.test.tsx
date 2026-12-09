import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import vi from '../../messages/vi.json';
import { useFormErrorMap } from './form-errors';

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="vi" messages={vi}>
      {children}
    </NextIntlClientProvider>
  );
}

const messageOf = (schema: z.ZodType, value: unknown, error: z.core.$ZodErrorMap) =>
  schema.safeParse(value, { error }).error?.issues[0]?.message;

describe('useFormErrorMap', () => {
  it('says what a field needs in the reader\'s language', () => {
    const { result } = renderHook(() => useFormErrorMap(), { wrapper });
    const map = result.current;
    expect(messageOf(z.string().min(8), 'abc', map)).toBe('Cần ít nhất 8 ký tự');
    expect(messageOf(z.string().max(3), 'abcd', map)).toBe('Tối đa 3 ký tự');
    expect(messageOf(z.email(), 'not-an-email', map)).toBe('Nhập email hợp lệ');
    expect(messageOf(z.string().min(1), '', map)).toBe('Bắt buộc');
  });
});
