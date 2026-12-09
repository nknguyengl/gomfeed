import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher, UNSEEN_REPLY_COUNT } from '@/test/fake-fetcher';
import { TEAMMATE_NAME } from '@/test/fixtures/members';
import { REPLIES } from '@/test/fixtures/replies';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { RepliesScreen } from './replies-screen';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const recording = (base: HubFetcher = createFakeFetcher()) => vi.fn<HubFetcher>(base);
const replies = async () => within(await screen.findByRole('list', { name: 'Danh sách phản hồi' })).getAllByRole('listitem');
const replyBy = (author: string) => within(screen.getByRole('listitem', { name: `Phản hồi của ${author}` }));

function reply(index: number) {
  const found = REPLIES[index];
  if (!found) throw new Error(`no reply ${index}`);
  return found;
}

function bodyOf(fetcher: ReturnType<typeof recording>): unknown {
  const call = fetcher.mock.calls.findLast(([p, init]) => p.endsWith('/replies/seen') && init?.method === 'POST');
  if (!call) throw new Error('no POST /replies/seen');
  return JSON.parse(String(call[1]?.body));
}

const refuse: HubFetcher = (path, init) =>
  init?.method === 'POST'
    ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Not allowed.' } }), { status: 403, headers: { 'content-type': 'application/json' } }))
    : createFakeFetcher()(path, init);

describe('RepliesScreen', () => {
  it('lists every reply newest first, new ones marked, with who saw the others', async () => {
    renderWithApp(<RepliesScreen ws={WS} />);
    const items = await replies();
    expect(items.map((item) => item.getAttribute('aria-label'))).toEqual(REPLIES.map((r) => `Phản hồi của ${r.author}`));
    expect(items.filter((item) => item.dataset.seen === 'false')).toHaveLength(UNSEEN_REPLY_COUNT);

    const first = replyBy(reply(0).author);
    expect(first.getByText('Mới')).toBeTruthy();
    expect(first.getByText(reply(0).text)).toBeTruthy();
    expect(first.getByRole('link', { name: reply(0).author }).getAttribute('href')).toBe(reply(0).authorUrl);
    expect(first.getByRole('link', { name: 'Khách tiềm năng' }).getAttribute('href')).toBe(`/w/${WS}/leads?lead=${reply(0).leadId}`);

    expect(replyBy(reply(3).author).getByText(new RegExp(`^${TEAMMATE_NAME} đã xem`))).toBeTruthy();
    expect(replyBy(reply(4).author).getByText(/^Một thành viên cũ đã xem/)).toBeTruthy();
  });

  it('links an author only when the address is a web page', async () => {
    renderWithApp(<RepliesScreen ws={WS} />);
    await replies();
    const odd = replyBy(reply(1).author);
    expect(odd.queryByRole('link', { name: reply(1).author })).toBeNull();
    expect(odd.getByText(reply(1).author)).toBeTruthy();
    expect(odd.queryByRole('link', { name: 'Mở phản hồi' })).toBeNull();
  });

  it('marks one reply seen by its id', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<RepliesScreen ws={WS} />, { fetcher });
    await replies();
    await user.click(screen.getByRole('button', { name: `Đánh dấu đã xem phản hồi của ${reply(0).author}` }));
    await waitFor(() => expect(bodyOf(fetcher)).toEqual({ ids: [reply(0).id] }));
  });

  it('spins only the mark button pressed while the others wait', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    // The mark stays in flight so the waiting state can be read.
    const fetcher: HubFetcher = (path, init) => (path.endsWith('/replies/seen') && init?.method === 'POST' ? new Promise<Response>(() => {}) : base(path, init));
    renderWithApp(<RepliesScreen ws={WS} />, { fetcher });
    await replies();
    const pressed = screen.getByRole('button', { name: `Đánh dấu đã xem phản hồi của ${reply(0).author}` });
    await user.click(pressed);
    await waitFor(() => expect(pressed.getAttribute('aria-busy')).toBe('true'));
    expect(pressed.getAttribute('aria-disabled')).toBe('true');
    const all = screen.getByRole('button', { name: 'Đánh dấu tất cả đã xem' });
    expect(all).toHaveProperty('disabled', true);
    expect(all.getAttribute('aria-busy')).toBeNull();
  });

  it('marks every reply up to the newest seen', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<RepliesScreen ws={WS} />, { fetcher });
    await replies();
    await user.click(screen.getByRole('button', { name: 'Đánh dấu tất cả đã xem' }));
    await waitFor(() => expect(bodyOf(fetcher)).toEqual({ upTo: reply(0).firstSeenAt }));
    expect(toast).toHaveBeenCalledWith(`Đã đánh dấu ${UNSEEN_REPLY_COUNT} phản hồi là đã xem`);
  });

  it('marks a reply and every older one seen, offered only while an older one is unseen', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<RepliesScreen ws={WS} />, { fetcher });
    await replies();
    // The oldest unseen reply has nothing unseen below it, so "up to here" would mark it alone.
    expect(screen.queryByRole('button', { name: `Đánh dấu đã xem phản hồi của ${reply(2).author} và mọi phản hồi cũ hơn` })).toBeNull();
    await user.click(screen.getByRole('button', { name: `Đánh dấu đã xem phản hồi của ${reply(1).author} và mọi phản hồi cũ hơn` }));
    await waitFor(() => expect(bodyOf(fetcher)).toEqual({ upTo: reply(1).firstSeenAt }));
  });

  it('says why a reply could not be marked', async () => {
    const user = userEvent.setup();
    renderWithApp(<RepliesScreen ws={WS} />, { fetcher: refuse });
    await replies();
    await user.click(screen.getByRole('button', { name: `Đánh dấu đã xem phản hồi của ${reply(0).author}` }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Không đánh dấu được/);
  });

  it('shows only the unseen replies when asked, and writes it to the URL', async () => {
    const user = userEvent.setup();
    const onUrlUpdate = vi.fn();
    const fetcher = recording();
    renderWithApp(<RepliesScreen ws={WS} />, { fetcher, onUrlUpdate });
    await replies();
    await user.click(screen.getByRole('checkbox', { name: 'Chỉ chưa xem' }));
    await waitFor(() => expect(onUrlUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ queryString: '?unseen=true' })));
    await waitFor(async () => expect(await replies()).toHaveLength(UNSEEN_REPLY_COUNT));
    expect(fetcher.mock.calls.some(([path]) => path.includes('/replies?') && path.includes('unseen=true'))).toBe(true);
  });

  it('says so when there are no replies, and when none is left unseen', async () => {
    const { unmount } = renderWithApp(<RepliesScreen ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Chưa có phản hồi')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Đánh dấu tất cả đã xem' }) as HTMLButtonElement).disabled).toBe(true);
    unmount();

    renderWithApp(<RepliesScreen ws={WS} />, { fetcher: createFakeFetcher('empty'), searchParams: '?unseen=true' });
    expect(await screen.findByText('Không còn phản hồi chưa xem')).toBeTruthy();
  });
});
