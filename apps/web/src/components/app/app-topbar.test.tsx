import { UNSEEN_REPLIES_CAP } from '@gomfeed/contracts';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SidebarProvider } from '@/components/ui/sidebar';
import { createFakeFetcher, UNSEEN_REPLY_COUNT } from '@/test/fake-fetcher';
import { renderWithApp, type RenderWithAppOptions } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';

import { AppTopbar } from './app-topbar';

vi.mock('next/navigation', () => ({ usePathname: () => `/w/${TEST_WORKSPACE_ID}/sources` }));
vi.mock('@/providers/hub-events-provider', () => ({ useHubEventsState: () => ({ status: 'live', alerts: [], dismiss: vi.fn() }) }));

function renderTopbar(options?: RenderWithAppOptions) {
  return renderWithApp(
    <SidebarProvider>
      <AppTopbar workspace={options?.workspace ?? TEST_WORKSPACE} />
    </SidebarProvider>,
    options,
  );
}

describe('AppTopbar', () => {
  it('links the unseen replies from the bar, for the phone where the sidebar is closed', async () => {
    renderTopbar();
    const link = await screen.findByRole('link', { name: `${UNSEEN_REPLY_COUNT} phản hồi chưa xem` });
    expect(link.getAttribute('href')).toBe(`/w/${TEST_WORKSPACE_ID}/replies`);
    expect(link.className).toContain('md:hidden');
  });

  it('reads the hub cap as more than 99', async () => {
    const fake = createFakeFetcher();
    const fetcher: typeof fake = async (path, init) =>
      path.endsWith('/replies/unseen-count') ? Response.json({ count: UNSEEN_REPLIES_CAP }) : fake(path, init);
    renderTopbar({ fetcher });
    expect((await screen.findByRole('link', { name: 'Hơn 99 phản hồi chưa xem' })).textContent).toContain('99+');
  });

  it('has no replies link without replies to see', async () => {
    const fetcher = vi.fn(createFakeFetcher('empty'));
    renderTopbar({ fetcher });
    await vi.waitFor(() => expect(fetcher.mock.calls.some(([path]) => path.endsWith('/replies/unseen-count'))).toBe(true));
    await Promise.all(fetcher.mock.results.map((r) => r.value));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('link', { name: /phản hồi/ })).toBeNull();
  });

  it('has no replies link without lead:read, even with replies waiting', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    const permissions = ['workspace:read'] as typeof TEST_WORKSPACE.permissions;
    const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === TEST_WORKSPACE_ID ? { ...w, permissions } : w)) };
    renderTopbar({ me, workspace: { ...TEST_WORKSPACE, permissions }, fetcher });
    // The same count would show a link to a member who reads leads.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('link', { name: /phản hồi/ })).toBeNull();
    expect(fetcher.mock.calls.some(([path]) => path.endsWith('/replies/unseen-count'))).toBe(false);
  });
});
