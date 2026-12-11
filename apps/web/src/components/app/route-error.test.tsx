import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { renderWithApp } from '@/test/render';

import { ForbiddenState, RouteError } from './route-error';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

describe('RouteError', () => {
  it('says the page is not open to this role, with no retry', () => {
    renderWithApp(<RouteError error={new HubError(403, 'FORBIDDEN', 'no')} reset={vi.fn()} />);
    expect(screen.getByText('Không có quyền truy cập')).toBeTruthy();
    expect(screen.getByText('Bạn không có quyền xem trang này.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Về trang chủ' }).getAttribute('href')).toBe('/app');
  });

  it('offers a retry that renders the segment again on the server too', async () => {
    const reset = vi.fn();
    renderWithApp(<RouteError error={new HubError(503, 'BUSY', 'down')} reset={reset} />);
    // The code is a detail for a report, folded away from the sentence.
    expect(screen.queryByText(/BUSY/)).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: BUSY')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(reset).toHaveBeenCalledOnce();
  });

  it('retries a server error that reached the browser without its code', () => {
    renderWithApp(<RouteError error={new Error('An error occurred in the Server Components render.')} reset={vi.fn()} />, { locale: 'en' });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('ForbiddenState', () => {
  it('reads in English too', () => {
    renderWithApp(<ForbiddenState />, { locale: 'en' });
    expect(screen.getByText('You do not have access to this page.')).toBeTruthy();
  });
});
