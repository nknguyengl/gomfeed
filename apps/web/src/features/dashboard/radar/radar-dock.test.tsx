import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';

import { dockLeads, DOCK_SIZE, NO_FILTER, type RadarLead, radarLeads } from '@/data/radar-view';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { FIXTURE_NOW, ME } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { RadarDock } from './radar-dock';

vi.mock('sonner', () => ({ toast: vi.fn() }));

const WS = TEST_WORKSPACE_ID;
const DAY = radarLeads({ items: LEADS, nextCursor: null }, FIXTURE_NOW).leads;

function renderDock(leads: readonly RadarLead[], options: Parameters<typeof renderWithApp>[1] = {}, onOpen = vi.fn()) {
  renderWithApp(
    <RadarDock ws={WS} leads={leads} anyToday={DAY.length > 0} sources={SOURCE_LIST.items} now={FIXTURE_NOW} me={ME} litId={null} onLight={vi.fn()} onOpen={onOpen} />,
    options,
  );
  return within(screen.getByRole('list', { name: 'Khách vừa bắt được' }));
}

describe('RadarDock', () => {
  it('shows the newest leads that pass the filter, newest first', () => {
    const shown = dockLeads(DAY, NO_FILTER);
    expect(shown.length).toBeLessThanOrEqual(DOCK_SIZE);
    const dock = renderDock(shown);
    const ids = dock.getAllByRole('listitem').map((item) => item.dataset.lead);
    expect(ids).toEqual(shown.map((lead) => lead.id));
    expect(screen.getByRole('link', { name: 'Xem tất cả' }).getAttribute('href')).toBe(`/w/${WS}/leads`);
  });

  it('says why it is empty: nothing in the filter, or nothing today', () => {
    renderDock([]);
    expect(screen.getByText('Không có khách nào khớp bộ lọc này.')).toBeTruthy();
  });

  it('marks a lead who left a number, and opens it at the contact from Zalo', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const lead = { ...DAY[0]!, item: { ...DAY[0]!.item, text: 'Cần báo giá, gọi 0912 345 678 nhé' } };
    const dock = renderDock([lead], {}, onOpen);
    expect(dock.getByText('Có để lại số')).toBeTruthy();
    await user.click(dock.getByRole('button', { name: /^Nhắn Zalo cho / }));
    expect(onOpen).toHaveBeenCalledWith(lead.id, 'contact');
    await user.click(dock.getByRole('button', { name: 'Trả lời' }));
    expect(onOpen).toHaveBeenLastCalledWith(lead.id);
  });

  it('claims a free lead against its version, and says so when someone took it first', async () => {
    const user = userEvent.setup();
    const free = DAY.find((lead) => lead.assignee === null && ['detected', 'drafted', 'pending_approval'].includes(lead.status));
    if (!free) throw new Error('a free open lead in the fixtures');
    const fake = createFakeFetcher();
    const fetcher = vi.fn<typeof fake>((path, init) =>
      path.endsWith('/claim') ? Promise.resolve(Response.json({ error: { code: 'CONFLICT', message: 'Taken.' } }, { status: 409 })) : fake(path, init),
    );
    const dock = renderDock([free], { fetcher });
    await user.click(dock.getByRole('button', { name: 'Nhận xử lý' }));
    const call = fetcher.mock.calls.find(([path]) => path.endsWith(`/leads/${free.id}/claim`));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ version: free.version });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Một thành viên khác vừa nhận xử lý khách này trước bạn.'));
  });

  it('leaves claiming to a member who may', () => {
    const free = DAY.find((lead) => lead.assignee === null && ['detected', 'drafted', 'pending_approval'].includes(lead.status))!;
    const dock = renderDock([free], withPermissions(['workspace:read', 'lead:read']));
    expect(dock.queryByRole('button', { name: 'Nhận xử lý' })).toBeNull();
    expect(dock.getByRole('button', { name: 'Trả lời' })).toBeTruthy();
  });

  it('marks the edges past which cards wait, as the list scrolls', () => {
    renderDock(dockLeads(DAY, NO_FILTER));
    const list = screen.getByRole('list', { name: 'Khách vừa bắt được' });
    let top = 0;
    Object.defineProperties(list, {
      scrollHeight: { get: () => 900 },
      clientHeight: { get: () => 300 },
      scrollTop: { get: () => top },
    });
    fireEvent.scroll(list);
    expect([list.hasAttribute('data-more-above'), list.hasAttribute('data-more-below')]).toEqual([false, true]);
    top = 200;
    fireEvent.scroll(list);
    expect([list.hasAttribute('data-more-above'), list.hasAttribute('data-more-below')]).toEqual([true, true]);
    top = 600;
    fireEvent.scroll(list);
    expect([list.hasAttribute('data-more-above'), list.hasAttribute('data-more-below')]).toEqual([true, false]);
  });
});
