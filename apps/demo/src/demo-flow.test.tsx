import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ path: '/', search: '', router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => nav.path,
  useParams: () => ({ ws: nav.path.split('/')[2] }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
// The browser's address bar; the adapter of the exported app writes to Next's router.
vi.mock('nuqs/adapters/next/app', async () => {
  const { NuqsTestingAdapter } = await import('nuqs/adapters/testing');
  return {
    NuqsAdapter: ({ children }: { children: ReactNode }) => (
      <NuqsTestingAdapter searchParams={nav.search} hasMemory>
        {children}
      </NuqsTestingAdapter>
    ),
  };
});

import { POST_AFTER_MS } from './data/demo-fetcher';
import { SAMPLE_LEAD_IDS } from './data/sample-leads';
import { DEMO_HOME } from './routes';
import { AppOnlyPage, LeadsPage, OverviewPage, SourcesPage } from './screens/pages';
import { DemoRoot } from './shell/demo-root';

const network = vi.fn();
const REPLY = 'Chào chị, bên em làm được trong tháng này ạ.';

/** Opens a page of the demo as a fresh load does. */
async function visit(path: string, page: ReactNode, search = '') {
  nav.path = path;
  nav.search = search;
  window.history.replaceState(null, '', `/demo${path}/${search}`);
  const user = userEvent.setup();
  const view = render(<DemoRoot>{page}</DemoRoot>);
  // The shell is in place once the app's messages are read.
  await screen.findByRole('link', { name: /^(?:Tổng quan|Dashboard)$/ }, { timeout: 5000 });
  return { user, ...view };
}
const detail = () => within(screen.getByRole('complementary', { name: 'Chi tiết khách tiềm năng' }));
const editor = () => detail().getByRole<HTMLTextAreaElement>('textbox', { name: 'Câu trả lời' });
const openLead = () => visit(`${DEMO_HOME}/leads`, <LeadsPage />, `?lead=${SAMPLE_LEAD_IDS[0]}`);

beforeEach(() => {
  network.mockReset();
  vi.stubGlobal('fetch', network);
  localStorage.clear();
  sessionStorage.clear();
  for (const call of Object.values(nav.router)) call.mockClear();
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  expect(window.location.pathname).toMatch(/^\/demo\//);
  vi.unstubAllGlobals();
});

describe('the demo', () => {
  it('always says the data is a sample and offers the app', async () => {
    await visit(DEMO_HOME, <OverviewPage />);
    const bar = within(screen.getByRole('region', { name: 'Bản xem thử' }));
    expect(bar.getByText('Dữ liệu mẫu')).toBeTruthy();
    expect(bar.getByRole('link', { name: 'Tải ứng dụng' }).getAttribute('href')).toBe('/download/');
    expect(await screen.findByText(/khách trong 24 giờ qua/)).toBeTruthy();
  });

  it('edits and approves a sample reply, which then reads as posted; a new load starts over', async () => {
    const { user, unmount } = await openLead();
    await waitFor(() => expect(editor().value).not.toBe(''));
    const original = editor().value;
    await user.click(detail().getByRole('button', { name: 'Nhận xử lý' }));
    await detail().findByText('Bạn đang xử lý khách này');
    await user.clear(editor());
    await user.type(editor(), REPLY);
    await user.click(detail().getByRole('button', { name: 'Lưu nháp' }));
    await screen.findByText('Đã lưu bản nháp');
    await user.click(detail().getByRole('button', { name: 'Duyệt' }));

    expect(await screen.findByText('Đây là bản xem thử, không có bình luận nào được đăng.', {}, { timeout: 3000 })).toBeTruthy();
    await waitFor(() => expect(detail().getAllByText('Đã đăng').length).toBeGreaterThan(0), { timeout: POST_AFTER_MS + 3000 });
    expect(detail().queryByRole('button', { name: 'Duyệt' })).toBeNull();
    // Nothing in the history is dated ahead of the clock on screen.
    expect(detail().queryByText(/^sau /)).toBeNull();
    unmount();

    await openLead();
    await waitFor(() => expect(editor().value).toBe(original));
    expect(detail().getByRole('button', { name: 'Duyệt' })).toBeTruthy();
  }, 20_000);

  it('forgets a reply left unsaved when the page is left', async () => {
    const { user, unmount } = await openLead();
    await waitFor(() => expect(editor().value).not.toBe(''));
    const original = editor().value;
    await user.type(editor(), REPLY);
    await waitFor(() => expect(Object.keys(localStorage).some((key) => key.startsWith('lead-draft:'))).toBe(true));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(Object.keys(localStorage).some((key) => key.startsWith('lead-draft:'))).toBe(false);
    unmount();
    await openLead();
    await waitFor(() => expect(editor().value).toBe(original));
  }, 15_000);

  it('signs out to nowhere: the visitor stays and is told where that lives', async () => {
    const { user } = await visit(`${DEMO_HOME}/sources`, <SourcesPage />);
    await user.click(screen.getByRole('button', { name: /Nguyễn Ngọc Hà/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Đăng xuất' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Có trong bản cài đặt' }));
    expect(dialog.getByRole('link', { name: 'Tải ứng dụng' }).getAttribute('href')).toBe('/download/');
    // The screen behind the dialog is still there.
    expect(screen.getByRole('heading', { level: 1, name: 'Nguồn', hidden: true })).toBeTruthy();
    expect(nav.router.push).not.toHaveBeenCalled();
    expect(nav.router.replace).not.toHaveBeenCalled();
  });

  it('answers a menu entry it leaves out with a dialog the keyboard can close', async () => {
    const { user } = await visit(DEMO_HOME, <OverviewPage />);
    const agents = screen.getByRole('link', { name: 'Agent' });
    agents.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Có trong bản cài đặt' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(agents));
    expect(nav.router.push).not.toHaveBeenCalled();
  });

  it('speaks the link’s language and keeps it when chosen', async () => {
    await visit(`${DEMO_HOME}/leads`, <LeadsPage />, '?lang=en');
    expect(screen.getByRole('heading', { level: 1, name: 'Leads' })).toBeTruthy();
    // Set by an effect, which can run after the first paint of the screen.
    await waitFor(() => expect(document.documentElement.lang).toBe('en'));
    expect(screen.getByRole('link', { name: 'Download the app' }).getAttribute('href')).toBe('/en/download/');
  });

  it('shows a page it does not run as part of the installed app', async () => {
    await visit(`${DEMO_HOME}/audit`, <AppOnlyPage />);
    expect(screen.getByText('Có trong bản cài đặt')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Về Tổng quan' }).getAttribute('href')).toBe(`/demo${DEMO_HOME}`);
  });
});
