import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { stubViewportWidth } from '@/test/match-media';
import { AGENT_ID, AGENT_LIST } from '@/test/fixtures/agents';
import { ago, ahead } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { findLoadedTable } from '@/test/table';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { AgentsTable } from './agents-table';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const agentReads = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => fetcher.mock.calls.map(([path]) => path).filter((path) => path.split('?')[0]!.endsWith('/agents'));
const lastAgentRead = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(agentReads(fetcher).at(-1)?.split('?')[1]);
const rowOf = (hostname: string) => {
  const row = screen.getByText(hostname).closest('tr');
  if (!row) throw new Error(`no row for ${hostname}`);
  return within(row);
};

describe('AgentsTable', () => {
  it('lists every agent with its status, version and who owns it', async () => {
    renderWithApp(<AgentsTable ws={WS} />);
    const table = await findLoadedTable('Danh sách máy');
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(AGENT_LIST.items.length);
    expect(rowOf('DESKTOP-SALES-7').getByText('Cũ')).toBeTruthy();
    expect(rowOf('old-thinkpad').getByText('Thành viên cũ')).toBeTruthy();
    expect(rowOf('old-thinkpad').getByText('Đã thu hồi')).toBeTruthy();
    expect(screen.getByText('Máy dùng bản cũ hơn 0.9.0 sẽ tạm dừng cho tới khi cập nhật ứng dụng Gomfeed.')).toBeTruthy();
  });

  it('sends its page, sort and filters to the hub and keeps the jobs keys apart', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AgentsTable ws={WS} />, { fetcher, searchParams: '?page=1&perPage=10&sort=hostname.asc&status=online,offline&writes=false&jobs.state=failed' });
    const table = await findLoadedTable('Danh sách máy');
    const query = lastAgentRead(fetcher);
    expect(Object.fromEntries(query)).toEqual({ page: '1', perPage: '10', sort: 'hostname.asc', status: 'offline,online', writes: 'false' });
    const expected = AGENT_LIST.items.filter((agent) => agent.status !== 'revoked' && !agent.writes).map((agent) => agent.hostname).sort();
    expect(within(table).getAllByRole('row').slice(1).map((row) => row.querySelector('b')?.textContent)).toEqual(expected);
  });

  it('says when no agent matches the filters', async () => {
    renderWithApp(<AgentsTable ws={WS} />, { searchParams: '?status=revoked&writes=true' });
    await findLoadedTable('Danh sách máy');
    expect(screen.getByText('Không có máy nào khớp bộ lọc.')).toBeTruthy();
    expect(screen.queryByText('Chưa có máy nào')).toBeNull();
  });

  it('tells whether an agent may post and how to turn posting on', async () => {
    renderWithApp(<AgentsTable ws={WS} />);
    await findLoadedTable('Danh sách máy');
    expect(rowOf('mac-mini-01').getByTestId('agent-writes').dataset.writes).toBe('true');
    const off = rowOf('mac-mini-02').getByTestId('agent-writes');
    expect(off.dataset.writes).toBe('false');
    expect(off.textContent).toContain('bấm biểu tượng Gomfeed rồi chọn Bật đăng bình luận');
    // Sellers are never asked to type a command.
    expect(off.textContent).not.toContain('gomfeed writes on');
  });

  /** The hub's answers, with mac-mini-01 resting until `until`. */
  const resting = (until: string): HubFetcher => {
    const base = createFakeFetcher();
    return async (path, init) => {
      const res = await base(path, init);
      if (init?.method === 'POST' || !path.split('?')[0]!.endsWith('/agents')) return res;
      const page = (await res.json()) as { items: { id: string }[] };
      return Response.json({ ...page, items: page.items.map((agent) => (agent.id === AGENT_ID.macMini1 ? { ...agent, rest: { until, accounts: 2 } } : agent)) });
    };
  };

  it('says until when and why a machine rests, and lets it work again after a confirmation', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(resting(ahead(90)));
    renderWithApp(<AgentsTable ws={WS} />, { fetcher });
    await findLoadedTable('Danh sách máy');
    expect(rowOf('mac-mini-01').getByTestId('agent-rest').textContent).toMatch(/^Máy này nghỉ tới .* vì 2 tài khoản bị yêu cầu xác minh\.$/);
    expect(rowOf('mac-mini-02').queryByTestId('agent-rest')).toBeNull();

    await user.click(rowOf('mac-mini-01').getByRole('button', { name: 'Tùy chọn nâng cao cho mac-mini-01' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Cho chạy lại' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('có thể khiến thêm tài khoản bị khóa');
    await user.click(within(dialog).getByRole('button', { name: 'Cho chạy lại' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('mac-mini-01 đã chạy lại'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/agents/${AGENT_ID.macMini1}/end-rest`) && init?.method === 'POST')).toBe(true);
  });

  it('shows no rest once its time has passed', async () => {
    renderWithApp(<AgentsTable ws={WS} />, { fetcher: resting(ago(1)) });
    await findLoadedTable('Danh sách máy');
    expect(screen.queryByTestId('agent-rest')).toBeNull();
  });

  it('hides Rotate and Revoke from a member who cannot manage agents', async () => {
    renderWithApp(<AgentsTable ws={WS} />, withPermissions(['workspace:read']));
    await findLoadedTable('Danh sách máy');
    expect(screen.queryByRole('button', { name: /^Tùy chọn nâng cao/ })).toBeNull();
  });

  it('keeps Rotate and Revoke folded under Advanced until it is opened', async () => {
    const user = userEvent.setup();
    renderWithApp(<AgentsTable ws={WS} />);
    await findLoadedTable('Danh sách máy');
    expect(screen.queryByRole('menuitem')).toBeNull();
    const advanced = rowOf('mac-mini-01').getByRole('button', { name: 'Tùy chọn nâng cao cho mac-mini-01' });
    expect(advanced.textContent).toBe('Nâng cao');

    await user.click(advanced);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Cấp lại mã kết nối', 'Thu hồi']);
  });

  it('offers only Delete on a revoked agent, and Delete on no live one', async () => {
    renderWithApp(<AgentsTable ws={WS} />);
    await findLoadedTable('Danh sách máy');
    expect(rowOf('old-thinkpad').getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Xóa old-thinkpad']);
    expect(rowOf('mac-mini-01').queryByRole('button', { name: /^Xóa/ })).toBeNull();
  });

  it('hides Delete from a member who cannot manage agents', async () => {
    renderWithApp(<AgentsTable ws={WS} />, withPermissions(['workspace:read']));
    await findLoadedTable('Danh sách máy');
    expect(screen.queryByRole('button', { name: /^Xóa/ })).toBeNull();
  });

  it('deletes a revoked agent after a confirmation that names the lost job history, and reads the lists again', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AgentsTable ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Xóa old-thinkpad' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('lịch sử việc đã làm');
    const reads = agentReads(fetcher).length;
    await user.click(within(dialog).getByRole('button', { name: 'Xóa' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã xóa old-thinkpad'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/agents/${AGENT_ID.oldLaptop}`) && init?.method === 'DELETE')).toBe(true);
    await waitFor(() => expect(agentReads(fetcher).length).toBeGreaterThan(reads));
  });

  it('says what to resolve first when the hub keeps a computer that still has work', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    const fetcher: HubFetcher = (path, init) =>
      init?.method === 'DELETE'
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code: 'CONFLICT', message: 'A comment of this agent is still unresolved' } }), {
              status: 409,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : base(path, init);
    renderWithApp(<AgentsTable ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Xóa old-thinkpad' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Xóa' }));

    expect(await within(dialog).findByText(/Xử lý ở mục Bình luận chưa rõ đã đăng trong Tiếp cận/)).toBeTruthy();
    expect(toast).not.toHaveBeenCalledWith('Đã xóa old-thinkpad');
  });

  it('revokes after a confirmation and reads the agents again', async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<AgentsTable ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Tùy chọn nâng cao cho mac-mini-02' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Thu hồi' }));
    const dialog = await screen.findByRole('alertdialog');
    const reads = agentReads(fetcher).length;
    await user.click(within(dialog).getByRole('button', { name: 'Thu hồi' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã thu hồi mac-mini-02'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/agents/${AGENT_ID.macMini2}/revoke`) && init?.method === 'POST')).toBe(true);
    await waitFor(() => expect(agentReads(fetcher).length).toBeGreaterThan(reads));
  });

  it('rotates the secret and says when it takes effect', async () => {
    const user = userEvent.setup();
    renderWithApp(<AgentsTable ws={WS} />);
    await user.click(await screen.findByRole('button', { name: 'Tùy chọn nâng cao cho mac-mini-01' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Cấp lại mã kết nối' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('mac-mini-01 sẽ dùng mã mới ở lần kết nối tới'));
  });

  it('names the agent whose key could not be rotated', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    const fetcher: HubFetcher = (path, init) =>
      path.endsWith('/rotate') && init?.method === 'POST'
        ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Not allowed.' } }), { status: 403, headers: { 'content-type': 'application/json' } }))
        : base(path, init);
    renderWithApp(<AgentsTable ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Tùy chọn nâng cao cho mac-mini-01' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Cấp lại mã kết nối' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Không cấp lại mã kết nối cho mac-mini-01 được\. /);
  });

  describe('on a phone', () => {
    const realMatchMedia = window.matchMedia;
    afterEach(() => {
      window.matchMedia = realMatchMedia;
    });

    const cardOf = async (hostname: string) => {
      const list = await screen.findByRole('list', { name: 'Danh sách máy' });
      await waitFor(() => expect(within(list).getAllByRole('article')).toHaveLength(AGENT_LIST.items.length));
      return within(within(list).getByRole('article', { name: hostname }));
    };

    it('shows each agent as a card: its machine, status, version, when it was last seen and its actions', async () => {
      stubViewportWidth(390);
      renderWithApp(<AgentsTable ws={WS} />);
      const card = await cardOf('DESKTOP-SALES-7');
      expect(screen.queryByRole('table')).toBeNull();
      expect(card.getByText('Trực tuyến')).toBeTruthy();
      expect(card.getByText('0.8.2')).toBeTruthy();
      expect(card.getByText('Cũ')).toBeTruthy();
      expect(card.getByText(/^Lần cuối kết nối/)).toBeTruthy();
      expect(card.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Tùy chọn nâng cao cho DESKTOP-SALES-7']);
      expect((await cardOf('old-thinkpad')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Xóa old-thinkpad']);
    });

    it('leaves the actions off a card for a member who cannot manage agents', async () => {
      stubViewportWidth(390);
      renderWithApp(<AgentsTable ws={WS} />, withPermissions(['workspace:read']));
      expect((await cardOf('mac-mini-01')).queryAllByRole('button')).toHaveLength(0);
    });
  });
});
