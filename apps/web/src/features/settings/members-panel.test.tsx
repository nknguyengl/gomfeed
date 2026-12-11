import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { MEMBER_ROWS, TEAMMATE_NAME } from '@/test/fixtures/members';
import { INVITATION_ROWS } from '@/test/fixtures/settings';
import { TEAMMATE } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { findLoadedTable } from '@/test/table';
import { chooseOption } from '@/test/select';
import { TEST_ME, TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { MembersPanel } from './members-panel';

const org = vi.hoisted(() => ({
  inviteMember: vi.fn(),
  updateMemberRole: vi.fn(),
  removeMember: vi.fn(),
  cancelInvitation: vi.fn(),
}));
const orgApi = vi.hoisted(() => vi.fn(() => org));
vi.mock('@/lib/auth-client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/auth-client')>()), orgApi }));
vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const TEAMMATE_EMAIL = 'huy@example.com';
const OWNER = { id: 'e0000000-0000-4000-8000-0000000000ab', userId: 'e0000000-0000-4000-8000-0000000000ac', role: 'owner', name: 'Chủ cũ', email: 'owner@example.com', createdAt: '2026-01-01T00:00:00.000Z' };
const memberOf = ({ id, userId, role, createdAt, user }: (typeof MEMBER_ROWS.members)[number]) => ({ id, userId, role, createdAt, name: user.name, email: user.email });
const memberPage = (items: unknown[]) => Response.json({ items, total: items.length, page: 1, perPage: 50 });

/** The signed-in user as an admin beside a separate owner. */
const asAdmin: HubFetcher = (path, init) =>
  path.split('?')[0]!.endsWith('/members')
    ? Promise.resolve(memberPage([OWNER, ...MEMBER_ROWS.members.map((member) => memberOf(member.userId === TEST_ME.user.id ? { ...member, role: 'admin' } : member))]))
    : createFakeFetcher()(path, init);

/** 120 members and 120 invitations, answered a page at a time, so both tables have several pages. */
const manyRows: HubFetcher = (path, init) => {
  const [route = '', search] = path.split('?');
  const params = new URLSearchParams(search);
  const page = Number(params.get('page') ?? 1);
  const perPage = Number(params.get('perPage') ?? 50);
  const rows = (make: (n: number) => unknown) => Array.from({ length: Math.min(perPage, 120 - (page - 1) * perPage) }, (_, i) => make((page - 1) * perPage + i));
  const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  if (route.endsWith('/members'))
    return Promise.resolve(
      Response.json({ items: rows((n) => ({ ...OWNER, id: id(n), userId: id(n + 500), role: 'viewer', email: `m${n}@example.com` })), total: 120, page, perPage }),
    );
  if (route.endsWith('/invitations'))
    return Promise.resolve(Response.json({ items: rows((n) => ({ id: id(n + 1000), email: `i${n}@example.com`, role: 'viewer', expiresAt: '2026-12-30T00:00:00.000Z' })), total: 120, page, perPage }));
  return createFakeFetcher()(path, init);
};

const readsOf = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>, suffix: string) =>
  fetcher.mock.calls.map(([path]) => path).filter((path) => path.split('?')[0]!.endsWith(suffix));
const lastRead = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>, suffix: string) => Object.fromEntries(new URLSearchParams(readsOf(fetcher, suffix).at(-1)?.split('?')[1]));

describe('MembersPanel', () => {
  it('lists the members with their role and when they joined, and the pending invitations', async () => {
    renderWithApp(<MembersPanel ws={WS} />);
    const table = within(await findLoadedTable('Danh sách thành viên'));
    expect(table.getAllByRole('row').slice(1)).toHaveLength(MEMBER_ROWS.members.length);
    expect(table.getByText(TEAMMATE_NAME)).toBeTruthy();
    expect(table.getByText('Chủ sở hữu')).toBeTruthy();
    expect(table.getByText('(Bạn)')).toBeTruthy();

    const invitations = within(await findLoadedTable('Lời mời đang chờ'));
    const pending = INVITATION_ROWS.filter((invitation) => invitation.status === 'pending');
    expect(invitations.getAllByRole('row').slice(1)).toHaveLength(pending.length);
    expect(invitations.queryByText('old@example.com')).toBeNull();
  });

  it('copies the absolute link of a pending invitation', async () => {
    const user = userEvent.setup();
    renderWithApp(<MembersPanel ws={WS} />);
    const invitations = within(await findLoadedTable('Lời mời đang chờ'));
    const [first] = invitations.getAllByRole('row').slice(1);
    await user.click(within(first!).getByRole('button', { name: 'Chép đường dẫn' }));
    const pending = INVITATION_ROWS.filter((invitation) => invitation.status === 'pending');
    expect(await navigator.clipboard.readText()).toBe(`${location.origin}/invite/${pending[0]?.id}`);
  });

  it('leaves the owner and the member themself without role or remove controls', async () => {
    renderWithApp(<MembersPanel ws={WS} />, { fetcher: asAdmin });
    expect(await screen.findByRole('combobox', { name: `Vai trò của ${TEAMMATE_EMAIL}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `Gỡ ${TEAMMATE_EMAIL}` })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gỡ owner@example.com' })).toBeNull();
    expect(screen.queryByRole('button', { name: `Gỡ ${TEST_ME.user.email}` })).toBeNull();
    expect(screen.queryByRole('combobox', { name: `Vai trò của ${TEST_ME.user.email}` })).toBeNull();
  });

  it('invites as a viewer by default and shows the link to send', async () => {
    const user = userEvent.setup();
    org.inviteMember.mockResolvedValue({ id: 'inv-new' });
    renderWithApp(<MembersPanel ws={WS} />);
    const form = within(await screen.findByRole('form', { name: 'Mời thành viên' }));
    await user.type(form.getByRole('textbox', { name: 'Email' }), 'lan@example.com');
    await user.click(form.getByRole('button', { name: 'Mời' }));
    await waitFor(() => expect(org.inviteMember).toHaveBeenCalledWith('lan@example.com', 'viewer'));
    expect(orgApi).toHaveBeenCalledWith(WS);
    const link = await screen.findByTestId('invite-link');
    expect(link.textContent).toContain(`${location.origin}/invite/inv-new`);
    expect((form.getByRole('textbox', { name: 'Email' }) as HTMLInputElement).value).toBe('');
  });

  it('refuses an email that is not one', async () => {
    const user = userEvent.setup();
    renderWithApp(<MembersPanel ws={WS} />);
    const form = within(await screen.findByRole('form', { name: 'Mời thành viên' }));
    await user.type(form.getByRole('textbox', { name: 'Email' }), 'lan');
    await user.click(form.getByRole('button', { name: 'Mời' }));
    expect(await form.findByText('Nhập email hợp lệ')).toBeTruthy();
    expect(org.inviteMember).not.toHaveBeenCalled();
  });

  it('changes the role of a member', async () => {
    const user = userEvent.setup();
    org.updateMemberRole.mockResolvedValue({});
    renderWithApp(<MembersPanel ws={WS} />);
    await chooseOption(user, await screen.findByRole('combobox', { name: `Vai trò của ${TEAMMATE_EMAIL}` }), 'Quản trị');
    await waitFor(() => expect(org.updateMemberRole).toHaveBeenCalledWith(TEAMMATE, 'admin'));
    expect(toast).toHaveBeenCalledWith(`${TEAMMATE_EMAIL} giờ là Quản trị`);
  });

  it('removes a member only once it is confirmed, and keeps a refusal in the dialog', async () => {
    const user = userEvent.setup();
    org.removeMember.mockRejectedValueOnce(new Error('Not allowed.')).mockResolvedValueOnce({});
    renderWithApp(<MembersPanel ws={WS} />);
    await user.click(await screen.findByRole('button', { name: `Gỡ ${TEAMMATE_EMAIL}` }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(org.removeMember).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Gỡ' }));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Gỡ' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã gỡ ${TEAMMATE_EMAIL}`));
    expect(org.removeMember).toHaveBeenLastCalledWith(TEAMMATE);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('cancels a pending invitation', async () => {
    const user = userEvent.setup();
    org.cancelInvitation.mockResolvedValue({});
    renderWithApp(<MembersPanel ws={WS} />);
    await user.click(await screen.findByRole('button', { name: 'Hủy lời mời gửi mai@example.com' }));
    await waitFor(() => expect(org.cancelInvitation).toHaveBeenCalledWith(INVITATION_ROWS[0]?.id));
    expect(toast).toHaveBeenCalledWith('Đã hủy lời mời gửi mai@example.com');
  });

  it('spins the cancel button of the invitation being cancelled', async () => {
    const user = userEvent.setup();
    org.cancelInvitation.mockReturnValueOnce(new Promise(() => {}));
    renderWithApp(<MembersPanel ws={WS} />);
    const name = 'Hủy lời mời gửi mai@example.com';
    await user.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(screen.getByRole('button', { name }).getAttribute('aria-busy')).toBe('true'));
    expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true');
  });

  it('hides every write control and the invitations from a viewer', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<MembersPanel ws={WS} />, { fetcher, ...withPermissions(['workspace:read']) });
    expect(await screen.findByText(TEAMMATE_EMAIL)).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Mời thành viên' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Gỡ/ })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Lời mời đang chờ')).toBeNull();
    expect(readsOf(fetcher, '/invitations')).toEqual([]);
  });

  it('sends the members page, sort, role and search, and the invitations their own keys', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<MembersPanel ws={WS} />, {
      fetcher,
      searchParams: '?perPage=10&sort=name.desc&role=owner,operator&q=nguyen&invitations.role=viewer&invitations.sort=expiresAt.desc',
    });
    await findLoadedTable('Danh sách thành viên');
    await findLoadedTable('Lời mời đang chờ');
    expect(lastRead(fetcher, '/members')).toEqual({ page: '1', perPage: '10', sort: 'name.desc', role: 'operator,owner', q: 'nguyen' });
    expect(lastRead(fetcher, '/invitations')).toEqual({ page: '1', perPage: '50', sort: 'expiresAt.desc', role: 'viewer' });
  });

  it('moves the members and the invitations pages independently', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(manyRows);
    renderWithApp(<MembersPanel ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?page=2&invitations.page=2' });
    await findLoadedTable('Danh sách thành viên');
    await findLoadedTable('Lời mời đang chờ');
    expect(lastRead(fetcher, '/members').page).toBe('2');
    expect(lastRead(fetcher, '/invitations').page).toBe('2');

    await user.type(screen.getByRole('searchbox', { name: 'Tìm theo tên hoặc email' }), 'huy');
    await waitFor(() => expect(lastRead(fetcher, '/members')).toMatchObject({ q: 'huy', page: '1' }));
    let url = new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
    expect(url.has('page')).toBe(false);
    expect(url.get('invitations.page')).toBe('2');

    // The members table comes first on the screen, the invitations second.
    const [, invitationsPrevious] = screen.getAllByRole('button', { name: 'Đến trang trước' });
    await user.click(invitationsPrevious!);
    await waitFor(() => expect(lastRead(fetcher, '/invitations').page).toBe('1'));
    url = new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
    expect(url.has('invitations.page')).toBe(false);
    expect(url.get('q')).toBe('huy');
    expect(lastRead(fetcher, '/members').page).toBe('1');
  });

  it('says when no member matches the filters', async () => {
    renderWithApp(<MembersPanel ws={WS} />, { searchParams: '?q=khong-co-ai' });
    await findLoadedTable('Danh sách thành viên');
    expect(screen.getByText('Không có thành viên nào khớp bộ lọc.')).toBeTruthy();
  });
});
