import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { renderWithApp } from '@/test/render';

import { AcceptInvitation } from './accept-invitation';

const invites = vi.hoisted(() => ({ getInvitation: vi.fn(), acceptInvitation: vi.fn(), rejectInvitation: vi.fn() }));
vi.mock('@/lib/auth-client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/auth-client')>()), workspaceAuth: invites, authClient: { signOut: vi.fn() } }));
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const INVITATION = { id: 'inv-1', inviterEmail: 'owner@example.com', organizationName: 'Acme', role: 'operator' };

afterEach(() => vi.clearAllMocks());

describe('AcceptInvitation', () => {
  it('names who invites the user, to what and as which role', async () => {
    invites.getInvitation.mockResolvedValueOnce(INVITATION);
    renderWithApp(<AcceptInvitation invitationId="inv-1" email="b@example.com" />);
    const body = await screen.findByText(/mời bạn vào/);
    expect(body.textContent).toBe('owner@example.com mời bạn vào Acme với vai trò Nhân viên.');
    expect(screen.getByText('Đang đăng nhập bằng b@example.com.')).toBeTruthy();
  });

  it('opens the workspace once accepted', async () => {
    invites.getInvitation.mockResolvedValueOnce(INVITATION);
    invites.acceptInvitation.mockResolvedValueOnce({ member: { organizationId: 'org-1' } });
    const user = userEvent.setup();
    renderWithApp(<AcceptInvitation invitationId="inv-1" email="b@example.com" />);
    await user.click(await screen.findByRole('button', { name: 'Nhận lời mời' }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/w/org-1'));
  });

  it('spins the pressed button and holds the other while the answer is on its way', async () => {
    invites.getInvitation.mockResolvedValueOnce(INVITATION);
    invites.acceptInvitation.mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    renderWithApp(<AcceptInvitation invitationId="inv-1" email="b@example.com" />);
    await user.click(await screen.findByRole('button', { name: 'Nhận lời mời' }));
    const accept = screen.getByRole('button', { name: 'Nhận lời mời' });
    await vi.waitFor(() => expect(accept.getAttribute('aria-busy')).toBe('true'));
    expect(accept.getAttribute('aria-disabled')).toBe('true');
    const decline = screen.getByRole('button', { name: 'Từ chối' });
    expect(decline.hasAttribute('disabled')).toBe(true);
    expect(decline.hasAttribute('aria-busy')).toBe(false);
  });

  it('goes into the app once declined', async () => {
    invites.getInvitation.mockResolvedValueOnce(INVITATION);
    invites.rejectInvitation.mockResolvedValueOnce({});
    const user = userEvent.setup();
    renderWithApp(<AcceptInvitation invitationId="inv-1" email="b@example.com" />);
    await user.click(await screen.findByRole('button', { name: 'Từ chối' }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/app'));
  });

  it('offers another account for an invitation that is not there for this user', async () => {
    invites.getInvitation.mockRejectedValueOnce(new HubError(404, 'NOT_FOUND', 'Invitation not found'));
    renderWithApp(<AcceptInvitation invitationId="inv-1" email="b@example.com" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Lời mời không tồn tại, đã hết hạn hoặc không gửi cho bạn.');
    expect(screen.getByRole('button', { name: 'Dùng tài khoản khác' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Về danh sách không gian làm việc' }).getAttribute('href')).toBe('/app');
    expect(screen.queryByRole('button', { name: 'Nhận lời mời' })).toBeNull();
  });
});
