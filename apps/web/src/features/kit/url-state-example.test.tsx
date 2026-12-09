import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { UrlStateExample } from './url-state-example';

describe('UrlStateExample', () => {
  it('reads q and stage from the URL', () => {
    renderWithApp(<UrlStateExample />, { searchParams: '?q=web&stage=pending' });
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Tìm khách tiềm năng' }).value).toBe('web');
    expect(screen.getByRole('button', { name: 'Chờ duyệt' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('?q=web&stage=pending')).toBeTruthy();
  });

  it('falls back to all for an unknown stage', () => {
    renderWithApp(<UrlStateExample />, { searchParams: '?stage=drafted' });
    expect(screen.getByRole('button', { name: 'Tất cả' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('(trống)')).toBeTruthy();
  });

  it('writes a stage and drops it again at the default', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderWithApp(<UrlStateExample />, { onUrlUpdate });

    await userEvent.click(screen.getByRole('button', { name: 'Đã đăng' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?stage=posted');

    await userEvent.click(screen.getByRole('button', { name: 'Tất cả' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
  });
});
