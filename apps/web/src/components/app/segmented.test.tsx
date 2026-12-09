import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { Segmented } from './segmented';

const OPTIONS = [
  { value: 'public', label: 'Công khai', description: 'Nguồn công khai' },
  { value: 'account', label: 'Tài khoản', description: 'Trình duyệt đã đăng nhập' },
] as const;

function renderSegmented() {
  const onValueChange = vi.fn();
  renderWithApp(<Segmented aria-label="Cách đọc" name="reads" options={OPTIONS} value="public" onValueChange={onValueChange} />);
  return onValueChange;
}

describe('Segmented', () => {
  it('is a labelled radio group with the current option checked and the descriptions shown', () => {
    renderSegmented();
    expect(screen.getByRole('radiogroup', { name: 'Cách đọc' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Công khai/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Tài khoản/ }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Trình duyệt đã đăng nhập')).toBeTruthy();
  });

  it('picks an option when its card is clicked', async () => {
    const onValueChange = renderSegmented();
    await userEvent.setup().click(screen.getByText('Trình duyệt đã đăng nhập'));
    expect(onValueChange).toHaveBeenCalledWith('account');
  });

  it('moves the choice with the arrow keys', async () => {
    const onValueChange = renderSegmented();
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Công khai/ }));
    await user.keyboard('{ArrowRight}');
    expect(onValueChange).toHaveBeenCalledWith('account');
  });
});
