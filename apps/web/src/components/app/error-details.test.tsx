import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ISSUES_URL } from '@/lib/support-link';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE } from '@/test/workspace';

import { ErrorDetailsToggle } from './error-details';

const DETAILS = { code: 'AGENT_OFFLINE', status: 409, detail: 'No agent is online for this account' };

describe('ErrorDetailsToggle', () => {
  it('keeps the code folded until Details is opened, then shows the code, the status and the raw message', async () => {
    const user = userEvent.setup();
    renderWithApp(<ErrorDetailsToggle details={DETAILS} />);
    expect(screen.queryByText(/AGENT_OFFLINE/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: AGENT_OFFLINE')).toBeTruthy();
    expect(screen.getByText('Mã HTTP: 409')).toBeTruthy();
    expect(screen.getByText('Nội dung gốc: No agent is online for this account')).toBeTruthy();
  });

  it('copies the details with when and where, the page without its query', async () => {
    window.history.replaceState(null, '', '/reset-password?token=secret-token');
    const user = userEvent.setup();
    renderWithApp(<ErrorDetailsToggle details={DETAILS} />);
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    await user.click(screen.getByRole('button', { name: 'Sao chép chi tiết' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Đã chép' })).toBeTruthy());
    const copied = await navigator.clipboard.readText();
    expect(copied).toMatch(/^Mã lỗi: AGENT_OFFLINE\nMã HTTP: 409\nNội dung gốc: No agent is online for this account\nThời điểm: \d{4}-\d{2}-\d{2}T[\d:.]+Z\nTrang: \/reset-password$/);
    expect(copied).not.toContain('secret-token');
    window.history.replaceState(null, '', '/');
  });

  it('sends a report to the project issues, or to the support link the hub sets', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithApp(<ErrorDetailsToggle details={DETAILS} />, { workspace: { ...TEST_WORKSPACE, supportUrl: null } });
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByRole('link', { name: 'báo lỗi trên GitHub' }).getAttribute('href')).toBe(ISSUES_URL);
    expect(screen.getByText(/gửi chi tiết này cho người cài Gomfeed cho bạn/)).toBeTruthy();
    unmount();

    renderWithApp(<ErrorDetailsToggle details={DETAILS} />, { workspace: { ...TEST_WORKSPACE, supportUrl: 'https://support.example.com' } });
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByRole('link', { name: 'liên hệ hỗ trợ' }).getAttribute('href')).toBe('https://support.example.com');
  });

  it('shows nothing when there is no detail to give', () => {
    const { container } = renderWithApp(<ErrorDetailsToggle details={{}} />);
    expect(container.textContent).toBe('');
  });
});
