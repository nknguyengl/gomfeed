import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SidebarProvider, useSidebar } from '@/components/ui/sidebar';
import { TEST_ME, TEST_USER_ID, TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';
import { gettingStartedCookie } from '@/features/dashboard/getting-started-cookie';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { ThemeProvider } from '@/providers/theme-provider';
import { stubViewportWidth } from '@/test/match-media';
import { UNSEEN_REPLY_COUNT } from '@/test/fake-fetcher';
import { renderWithApp } from '@/test/render';

import { AppSidebar } from './app-sidebar';

vi.mock('next/navigation', () => ({
  usePathname: () => `/w/${TEST_WORKSPACE_ID}/sources`,
  useRouter: () => ({ refresh: vi.fn(), push }),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock('@/i18n/actions', () => ({ setLocale: vi.fn() }));
const signOut = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth-client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/auth-client')>()), authClient: { signOut } }));
const hardNavigate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/hard-navigate', async (importOriginal) => ({ ...(await importOriginal<object>()), hardNavigate }));

const originalMatchMedia = window.matchMedia;

function OpenDrawer() {
  const { setOpenMobile } = useSidebar();
  return (
    <button type="button" onClick={() => setOpenMobile(true)}>
      open
    </button>
  );
}

function renderSidebar(width: number, options?: Parameters<typeof renderWithApp>[1]) {
  stubViewportWidth(width);
  return renderWithApp(
    <ThemeProvider>
      <SidebarProvider>
        <OpenDrawer />
        <AppSidebar workspace={options?.workspace ?? TEST_WORKSPACE} />
      </SidebarProvider>
    </ThemeProvider>,
    options,
  );
}

describe('AppSidebar', () => {
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    vi.clearAllMocks();
  });

  it('is always on screen from 901px up, with the current screen marked', () => {
    renderSidebar(901);
    const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' });
    expect(within(nav).getByRole('link', { name: 'Nguồn' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the group labels, which the icon rail hides over the row above, from taking that row\'s clicks', () => {
    renderSidebar(1440);
    const labels = document.querySelectorAll('[data-sidebar="group-label"]');
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(label.className).toContain('group-data-[collapsible=icon]:pointer-events-none');
  });

  it("lists the user's workspaces in the switcher, the one on screen marked", async () => {
    const user = userEvent.setup();
    renderSidebar(1440);
    const switcher = screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.name) });
    expect(within(switcher).getByText('Chủ sở hữu')).toBeTruthy();

    await user.click(switcher);
    const menu = await screen.findByRole('menu');
    const [current, other] = TEST_ME.workspaces;
    const currentItem = within(menu).getByRole('menuitem', { name: current?.name });
    expect(currentItem.getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}`);
    expect(currentItem.getAttribute('aria-current')).toBe('true');
    const otherItem = within(menu).getByRole('menuitem', { name: other?.name });
    expect(otherItem.getAttribute('href')).toBe(`/w/${other?.id}`);
    expect(otherItem.getAttribute('aria-current')).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: /Tạo không gian làm việc/ }).getAttribute('href')).toBe('/new-workspace');
  });

  it('counts failing sources and leads waiting for approval beside their entries', async () => {
    renderSidebar(1440);
    const failing = SOURCE_LIST.items.filter((source) => source.lastRun?.errorCode).length;
    const pending = LEADS.filter((lead) => lead.status === 'pending_approval').length;
    expect(failing).toBeGreaterThan(0);
    expect(pending).toBeGreaterThan(0);
    // One label in the badge, one in the dot the icon rail shows instead; CSS shows only one.
    const failingLabels = await screen.findAllByText(`${failing} nguồn đang lỗi`);
    expect(failingLabels.map((label) => label.parentElement?.dataset.sidebar ?? 'rail-dot')).toEqual(['rail-dot', 'menu-badge']);
    expect(await screen.findByText(`${pending} khách tiềm năng chờ duyệt`)).toBeTruthy();
    expect(await screen.findByText(`${UNSEEN_REPLY_COUNT} phản hồi chưa xem`)).toBeTruthy();
  });

  it('offers a member who cannot manage sources no way to add one', async () => {
    const permissions = ['workspace:read', 'lead:read'] as typeof TEST_WORKSPACE.permissions;
    const workspace = { ...TEST_WORKSPACE, role: 'viewer' as const, permissions };
    const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === TEST_WORKSPACE_ID ? { ...w, role: 'viewer' as const, permissions } : w)) };
    const user = userEvent.setup();
    renderSidebar(1440, { me, workspace });
    expect(screen.queryByRole('link', { name: 'Thêm nguồn' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Lối tắt cho Nguồn' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Thêm nguồn' })).toBeNull();
    expect(within(menu).getAllByRole('menuitem').length).toBeGreaterThan(0);
  });

  it('opens the settings through one entry, active on every settings page', () => {
    renderSidebar(1440);
    const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' });
    const settings = within(nav).getByRole('link', { name: 'Cài đặt' });
    expect(settings.getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}/settings/members`);
    for (const name of ['Thành viên', 'Không gian làm việc', 'Liên kết của tôi', 'Tích hợp', 'Giới hạn']) {
      expect(within(nav).queryByRole('link', { name })).toBeNull();
    }
  });

  it('hides the audit log from a viewer', () => {
    const permissions = ['workspace:read', 'lead:read'] as typeof TEST_WORKSPACE.permissions;
    const workspace = { ...TEST_WORKSPACE, role: 'viewer' as const, permissions };
    const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === TEST_WORKSPACE_ID ? { ...w, role: 'viewer' as const, permissions } : w)) };
    renderSidebar(1440, { me, workspace });
    const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' });
    expect(within(nav).getByRole('link', { name: 'Cài đặt' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'Nhật ký hoạt động' })).toBeNull();
  });

  it('links every entry an owner may open, none of them disabled', () => {
    renderSidebar(1440);
    const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' });
    expect(within(nav).getByRole('link', { name: 'Nhật ký hoạt động' }).getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}/audit`);
    expect(nav.querySelector('[aria-disabled="true"]')).toBeNull();
  });

  it('links each row menu and the add action into the screen\'s own filters', async () => {
    const user = userEvent.setup();
    renderSidebar(1440);
    expect(screen.getByRole('link', { name: 'Thêm nguồn' }).getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}/sources?new=true`);

    await user.click(screen.getByRole('button', { name: 'Lối tắt cho Khách tiềm năng' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Khách chờ duyệt' }).getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}/leads?status=pending_approval`);
  });

  it('keeps the theme and the language in the account menu', async () => {
    const user = userEvent.setup();
    renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitemradio', { name: 'Tự động' }).getAttribute('aria-checked')).toBe('true');
    expect(within(menu).getByRole('menuitemradio', { name: 'Tiếng Việt' }).getAttribute('aria-checked')).toBe('true');
    expect(within(menu).getByRole('menuitemradio', { name: 'English' })).toBeTruthy();
  });

  it('brings back a hidden getting-started guide, and offers it only while hidden', async () => {
    const user = userEvent.setup();
    const { unmount } = renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'Hiện hướng dẫn bắt đầu' })).toBeNull();
    unmount();

    const name = gettingStartedCookie(TEST_USER_ID, TEST_WORKSPACE_ID);
    document.cookie = `${name}=1; path=/`;
    renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Hiện hướng dẫn bắt đầu' }));
    expect(document.cookie).not.toContain(`${name}=1`);
    expect(push).toHaveBeenCalledWith(`/w/${TEST_WORKSPACE_ID}`);
  });

  it('links a system admin to the back office, and no one else', async () => {
    const user = userEvent.setup();
    const { unmount } = renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'Quản trị hệ thống' })).toBeNull();
    unmount();

    renderSidebar(1440, { workspace: { ...TEST_WORKSPACE, systemAdmin: true } });
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Quản trị hệ thống' });
    expect(item.getAttribute('href')).toBe('/admin');
  });

  it('offers no support entry when the hub has no support link', async () => {
    const user = userEvent.setup();
    renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Trợ giúp và góp ý' })).toBeNull();
  });

  it('opens a support page in a new tab, and a support address in the mail app', async () => {
    const user = userEvent.setup();
    const page = { ...TEST_WORKSPACE, supportUrl: 'https://support.example.com/gomfeed' };
    const { unmount } = renderSidebar(1440, { workspace: page });
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    const pageItem = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Trợ giúp và góp ý' });
    expect(pageItem.getAttribute('href')).toBe(page.supportUrl);
    expect(pageItem.getAttribute('target')).toBe('_blank');
    expect(pageItem.getAttribute('rel')).toBe('noopener noreferrer');
    unmount();

    const mail = { ...TEST_WORKSPACE, supportUrl: 'mailto:help@example.com' };
    renderSidebar(1440, { workspace: mail, locale: 'en' });
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    const mailItem = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Help and feedback' });
    expect(mailItem.getAttribute('href')).toBe('mailto:help@example.com');
    expect(mailItem.hasAttribute('target')).toBe(false);
  });

  it('signs out and leaves for the login page with a full load', async () => {
    signOut.mockResolvedValueOnce({ data: { success: true }, error: null });
    const user = userEvent.setup();
    renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    await user.click(await screen.findByRole('menuitem', { name: 'Đăng xuất' }));
    await vi.waitFor(() => expect(hardNavigate).toHaveBeenCalledWith('/login'));
  });

  it('stays on the page and says so when signing out fails', async () => {
    signOut.mockResolvedValueOnce({ data: null, error: { status: 500, message: 'down' } });
    const toastError = vi.spyOn(toast, 'error');
    const user = userEvent.setup();
    renderSidebar(1440);
    await user.click(screen.getByRole('button', { name: new RegExp(TEST_WORKSPACE.memberName) }));
    await user.click(await screen.findByRole('menuitem', { name: 'Đăng xuất' }));
    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'Đăng xuất không thành công. Gomfeed gặp lỗi. Thử lại sau; nếu vẫn lỗi, mở Chi tiết, chép lại rồi báo người cài Gomfeed cho bạn.',
        // The code stays out of the sentence; the toast's action copies it for a report.
        expect.objectContaining({ action: expect.objectContaining({ label: 'Sao chép chi tiết' }) }),
      ),
    );
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it('becomes a drawer below 901px that closes when a screen is picked', async () => {
    renderSidebar(900);
    expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'open' }));
    const drawer = await screen.findByRole('dialog');
    const nav = within(drawer).getByRole('navigation', { name: 'Điều hướng chính' });

    await user.click(within(nav).getByRole('link', { name: 'Bài viết' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
