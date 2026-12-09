import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { PasswordInput } from './password-input';

describe('PasswordInput', () => {
  it('hides the characters until asked to show them', async () => {
    const user = userEvent.setup();
    renderWithApp(<PasswordInput aria-label="Mật khẩu" defaultValue="secret12" />);
    const input = screen.getByLabelText<HTMLInputElement>('Mật khẩu');
    expect(input.type).toBe('password');

    await user.click(screen.getByRole('button', { name: 'Hiện mật khẩu' }));
    expect(input.type).toBe('text');
    const hide = screen.getByRole('button', { name: 'Ẩn mật khẩu' });
    expect(hide.getAttribute('aria-pressed')).toBe('true');

    await user.click(hide);
    expect(input.type).toBe('password');
  });
});
