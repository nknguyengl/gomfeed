import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { SYSTEM_AUDIT } from '@/test/fixtures/system';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { AdminAuditScreen } from './admin-audit-screen';

const DAY_MS = 86_400_000;
const table = () => screen.getByRole('table', { name: 'Nhật ký hệ thống' });
const rows = () => within(table()).getAllByRole('row').slice(1);
const auditCalls = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.startsWith('/system/audit'));
const lastParams = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(auditCalls(fetcher).at(-1)?.split('?')[1]);

describe('AdminAuditScreen', () => {
  // The hub's contract measures an open-ended range against the real clock, the screen against the fixtures'.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: FIXTURE_NOW }));
  afterEach(() => void vi.useRealTimers());

  it('reads the last week by default, from a midnight', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AdminAuditScreen />, { fetcher });
    await waitFor(() => expect(rows()).toHaveLength(SYSTEM_AUDIT.length));
    const from = Date.parse(lastParams(fetcher).get('from')!);
    expect(FIXTURE_NOW - from).toBeGreaterThan(6 * DAY_MS);
    expect(FIXTURE_NOW - from).toBeLessThanOrEqual(7 * DAY_MS);
    expect(lastParams(fetcher).has('workspaceId')).toBe(false);
    expect(screen.getByText(/Đang xem 7 ngày gần nhất/)).toBeTruthy();
  });

  it('reads one workspace over all time, with no window', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AdminAuditScreen />, { fetcher, searchParams: `?workspace=${TEST_WORKSPACE_ID}` });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(lastParams(fetcher).get('workspaceId')).toBe(TEST_WORKSPACE_ID);
    expect(lastParams(fetcher).has('from')).toBe(false);
  });

  it('asks nothing of the hub for a range longer than it allows', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AdminAuditScreen />, { fetcher, searchParams: '?at=isBetween.2026-09-01,2026-11-20' });
    expect(await within(table()).findByText(/Khoảng ngày quá dài/)).toBeTruthy();
    expect(auditCalls(fetcher)).toHaveLength(0);
  });

  it('names the admin behind a back-office row', async () => {
    renderWithApp(<AdminAuditScreen />);
    await waitFor(() => expect(rows()).toHaveLength(SYSTEM_AUDIT.length));
    const [listed, expired] = rows();
    expect(within(listed!).getByText(SYSTEM_AUDIT[0]!.actorName!)).toBeTruthy();
    expect(within(expired!).queryByText(SYSTEM_AUDIT[0]!.actorName!)).toBeNull();
  });

  it('shows the details as text, markup and all', async () => {
    const { container } = renderWithApp(<AdminAuditScreen />);
    await waitFor(() => expect(rows()).toHaveLength(SYSTEM_AUDIT.length));
    expect(within(table()).getByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });
});
