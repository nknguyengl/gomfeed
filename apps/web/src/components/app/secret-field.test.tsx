import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { renderWithApp } from '@/test/render';

import { SecretField } from './secret-field';

const SECRET = 'sk-test-not-a-real-key-cdef';

/** Every text node and attribute value in the document, so a leak anywhere is caught. */
function everythingRendered(): string {
  const parts: string[] = [document.body.textContent ?? ''];
  for (const el of document.body.querySelectorAll('*')) {
    for (const attr of el.attributes) parts.push(attr.value);
  }
  return parts.join('\n');
}

describe('SecretField', () => {
  it('never renders the typed secret and forgets it after saving', async () => {
    const user = userEvent.setup();
    const saved: string[] = [];
    renderWithApp(
      <SecretField
        label="API key"
        status={{ configured: true, last4: 'cdef', updatedAt: null }}
        onSave={async (value) => {
          saved.push(value);
        }}
      />,
    );

    const input = screen.getByLabelText<HTMLInputElement>('API key');
    expect(input.type).toBe('password');
    await user.type(input, SECRET);
    expect(everythingRendered()).not.toContain(SECRET);

    await user.click(screen.getByRole('button', { name: 'Thay' }));

    await waitFor(() => expect(saved).toEqual([SECRET]));
    expect(input.value).toBe('');
    expect(everythingRendered()).not.toContain(SECRET);
    expect(screen.getByTestId('secret-status').textContent).toContain('••••cdef');
  });

  it('clears the input even when the save fails', async () => {
    const user = userEvent.setup();
    renderWithApp(
      <SecretField
        label="Bot token"
        status={{ configured: false, last4: null, updatedAt: null }}
        onSave={() => Promise.reject(new HubError(403, 'FORBIDDEN', 'hub refused'))}
      />,
    );

    const input = screen.getByLabelText<HTMLInputElement>('Bot token');
    await user.type(input, SECRET);
    await user.click(screen.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(screen.getByText('Vai trò của bạn chưa được phép làm thao tác này. Nhờ chủ sở hữu không gian làm việc cấp quyền.')).toBeTruthy());
    expect(screen.queryByText(/FORBIDDEN/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: FORBIDDEN')).toBeTruthy();
    expect(input.value).toBe('');
    expect(everythingRendered()).not.toContain(SECRET);
  });

  it('rejects an empty value without calling the hub', async () => {
    const user = userEvent.setup();
    const saved: string[] = [];
    renderWithApp(<SecretField label="API key" status={{ configured: false, last4: null, updatedAt: null }} onSave={async (value) => void saved.push(value)} />);

    await user.click(screen.getByRole('button', { name: 'Lưu' }));

    expect(await screen.findByText('Nhập một giá trị')).toBeTruthy();
    expect(saved).toEqual([]);
  });
});
