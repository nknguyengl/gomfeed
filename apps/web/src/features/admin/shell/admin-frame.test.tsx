import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const usePathname = vi.hoisted(() => vi.fn(() => '/admin/signals'));
vi.mock('next/navigation', () => ({ usePathname }));

import { AdminFrame } from './admin-frame';

const frameOf = (pathname: string) => {
  usePathname.mockReturnValue(pathname);
  render(
    <AdminFrame defaultOpen sidebar={<nav aria-label="sections" />}>
      <main />
    </AdminFrame>,
  );
  return screen.getByRole('main').closest('[data-slot="sidebar-wrapper"]')!;
};

describe('AdminFrame', () => {
  it('gives the signal room the whole screen: dark, without the sidebar', () => {
    const frame = frameOf('/admin/signals');
    expect(frame.classList).toContain('signal-shell');
    expect(frame.classList).toContain('dark');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('keeps the sidebar and the app theme on every other section', () => {
    const frame = frameOf('/admin/users');
    expect(frame.classList).not.toContain('signal-shell');
    expect(frame.classList).not.toContain('dark');
    expect(screen.getByRole('navigation')).toBeTruthy();
  });
});
