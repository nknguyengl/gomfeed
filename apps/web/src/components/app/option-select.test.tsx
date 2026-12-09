import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';
import { chooseOption } from '@/test/select';

import { OptionSelect } from './option-select';

const OPTIONS = [
  { value: 'account', label: 'Bằng tài khoản' },
  { value: 'browser', label: 'Browser' },
] as const;

describe('OptionSelect', () => {
  it('shows only the selected label in its trigger', () => {
    renderWithApp(<OptionSelect aria-label="Cách đọc" value="account" onValueChange={() => {}} options={OPTIONS} />);
    expect(screen.getByRole('combobox', { name: 'Cách đọc' }).querySelector('[data-slot="select-value"]')?.textContent).toBe('Bằng tài khoản');
  });

  it('reports the value of the option picked', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    renderWithApp(<OptionSelect aria-label="Cách đọc" value="account" onValueChange={onValueChange} options={OPTIONS} />);
    await chooseOption(user, 'Cách đọc', 'Browser');
    expect(onValueChange).toHaveBeenCalledWith('browser');
  });
});
