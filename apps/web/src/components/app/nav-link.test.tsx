import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SidebarMenu, SidebarMenuItem, SidebarProvider } from '@/components/ui/sidebar';
import { TEST_WORKSPACE_ID } from '@/test/workspace';
import { renderWithApp } from '@/test/render';

import { NAV_GROUPS, type NavKey } from './nav-config';
import { NavGroupLink, NavLink } from './nav-link';
import { SettingsIcon } from 'lucide-react';

const pathname = vi.hoisted(() => ({ current: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));

const ws = TEST_WORKSPACE_ID;

function renderItem(key: NavKey) {
  return renderWithApp(
    <SidebarProvider>
      <SidebarMenu>
        <SidebarMenuItem>
          <NavLink navKey={key} ws={ws} />
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarProvider>,
  );
}

describe('NavLink', () => {
  beforeEach(() => {
    pathname.current = `/w/${ws}`;
  });

  it('links a routed screen to its workspace path', () => {
    renderItem('leads');
    expect(screen.getByRole('link', { name: 'Khách tiềm năng' }).getAttribute('href')).toBe(`/w/${ws}/leads`);
  });

  it('marks the open screen as the current page, including its sub-paths', () => {
    pathname.current = `/w/${ws}/leads/abc`;
    renderItem('leads');
    const link = screen.getByRole('link', { name: 'Khách tiềm năng' });
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(link.hasAttribute('data-active')).toBe(true);
  });

  it('does not mark the dashboard while another screen is open', () => {
    pathname.current = `/w/${ws}/sources`;
    renderItem('dashboard');
    expect(screen.getByRole('link', { name: 'Tổng quan' }).hasAttribute('aria-current')).toBe(false);
  });

  it('marks only Unknown posts on its path, not Outreach above it', () => {
    pathname.current = `/w/${ws}/outreach/unknown`;
    renderItem('outreach');
    expect(screen.getByRole('link', { name: 'Tiếp cận' }).hasAttribute('aria-current')).toBe(false);
  });

  it('keeps the Settings entry active on every settings page and opens the first one', () => {
    const items = NAV_GROUPS.find((g) => g.key === 'settings')?.items ?? [];
    pathname.current = `/w/${ws}/settings/integrations`;
    renderWithApp(
      <SidebarProvider>
        <SidebarMenu>
          <SidebarMenuItem>
            <NavGroupLink label="Cài đặt" icon={SettingsIcon} items={items} ws={ws} />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarProvider>,
    );
    const link = screen.getByRole('link', { name: 'Cài đặt' });
    expect(link.getAttribute('href')).toBe(`/w/${ws}/settings/members`);
    expect(link.getAttribute('aria-current')).toBe('page');
  });
});
