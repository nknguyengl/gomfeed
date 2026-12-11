import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { CopyButton } from './copy-button';

describe('CopyButton', () => {
  it('puts the text on the clipboard and says so', async () => {
    const user = userEvent.setup();
    renderWithApp(<CopyButton text="gomfeed login --token" label="Chép lệnh" />);
    await user.click(screen.getByRole('button', { name: 'Chép lệnh' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Đã chép' })).toBeTruthy());
    expect(await navigator.clipboard.readText()).toBe('gomfeed login --token');
  });

  it('builds the text only when clicked', async () => {
    const user = userEvent.setup();
    let built = 0;
    const text = () => `link ${++built}`;
    renderWithApp(<CopyButton text={text} label="Chép đường dẫn" />);
    expect(built).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Chép đường dẫn' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Đã chép' })).toBeTruthy());
    expect(await navigator.clipboard.readText()).toBe('link 1');
  });

  it('says so when the browser refuses to copy', async () => {
    const user = userEvent.setup();
    renderWithApp(<CopyButton text="x" label="Chép" />);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('NotAllowedError'));
    await user.click(screen.getByRole('button', { name: 'Chép' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Chưa chép được' })).toBeTruthy());
    write.mockRestore();
  });
});
