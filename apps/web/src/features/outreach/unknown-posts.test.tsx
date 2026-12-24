import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { UNKNOWN_POSTS } from '@/test/fixtures/outreach';
import { ahead } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { UnknownPosts } from './unknown-posts';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
const [CHECKED, UNCHECKED] = UNKNOWN_POSTS.items;
if (!CHECKED || !UNCHECKED) throw new Error('two unknown writes');
const recording = (base: HubFetcher = createFakeFetcher()) => vi.fn<HubFetcher>(base);

const cards = async () => {
  await screen.findByRole('list', { name: 'Danh sách bình luận chưa rõ đã đăng' });
  return screen.getAllByTestId('unknown-post').map((card) => within(card));
};

function bodyOf(fetcher: ReturnType<typeof recording>, path: string): unknown {
  const call = fetcher.mock.calls.findLast(([p, init]) => p.endsWith(path) && init?.method === 'POST');
  if (!call) throw new Error(`no POST ${path}`);
  return JSON.parse(String(call[1]?.body));
}

/** The fixtures, except that resolving answers CONFLICT: the agent reported in the meantime. */
const raced: HubFetcher = (path, init) =>
  path.endsWith('/resolve')
    ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'CONFLICT', message: 'Already resolved.' } }), { status: 409, headers: { 'content-type': 'application/json' } }))
    : createFakeFetcher()(path, init);

describe('UnknownPosts', () => {
  it('shows each write with the last check, its screenshots, and Not posted only after a check found nothing', async () => {
    renderWithApp(<UnknownPosts ws={WS} />);
    const [checked, unchecked] = await cards();
    if (!checked || !unchecked) throw new Error('two cards');
    expect(checked.getByText(CHECKED.post.text)).toBeTruthy();
    expect(checked.getByText('không thấy bình luận')).toBeTruthy();
    const shot = checked.getByRole('img', { name: 'Ảnh chụp màn hình 1' });
    expect(shot.getAttribute('src')).toBe(`/api/w/${WS}/artifacts/${CHECKED.artifacts[0]?.id}`);
    // The page the check saved opens as a link, next to the screenshot that opens full size.
    expect(checked.getAllByRole('link', { name: /^Ảnh chụp màn hình \d+$/ }).map((link) => link.getAttribute('href'))).toEqual(CHECKED.artifacts.map((artifact) => `/api/w/${WS}/artifacts/${artifact.id}`));
    expect((checked.getByRole('button', { name: 'Đánh dấu chưa đăng' }) as HTMLButtonElement).disabled).toBe(false);

    expect(unchecked.getByText('tài khoản đã xóa')).toBeTruthy();
    expect(unchecked.getByText('Chưa kiểm tra trang lần nào.')).toBeTruthy();
    const notPosted = unchecked.getByRole('button', { name: 'Đánh dấu chưa đăng' }) as HTMLButtonElement;
    expect(notPosted.disabled).toBe(true);
    expect(notPosted.getAttribute('aria-describedby')).toBe(`not-posted-hint-${UNCHECKED.post.jobId}`);
    expect(document.getElementById(`not-posted-hint-${UNCHECKED.post.jobId}`)?.textContent).toMatch(/^Bấm Kiểm tra lại trước/);
  });

  it('says a queued check waits for the machine to finish its rest', async () => {
    const base = createFakeFetcher();
    const fetcher: HubFetcher = async (path, init) => {
      const res = await base(path, init);
      if (!path.endsWith('/outreach/unknown')) return res;
      const list = (await res.json()) as typeof UNKNOWN_POSTS;
      const latestVerify = { jobId: CHECKED.post.jobId, state: 'queued', found: null, commentUrl: null, finishedAt: null };
      return Response.json({ items: list.items.map((item) => (item.post.jobId === CHECKED.post.jobId ? { ...item, latestVerify, checkWaitsUntil: ahead(60) } : item)) });
    };
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher });
    const [checked, unchecked] = await cards();
    expect(checked!.getByText(/^Máy đang nghỉ, sẽ kiểm tra sau /)).toBeTruthy();
    expect(unchecked!.queryByText(/^Máy đang nghỉ/)).toBeNull();
  });

  it('marks a write posted with the link of the comment', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher });
    const [checked] = await cards();
    await user.click(checked?.getByRole('button', { name: 'Đánh dấu đã đăng' }) as HTMLElement);
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Đánh dấu đã đăng?' }));
    await user.type(dialog.getByRole('textbox', { name: 'Link bình luận (không bắt buộc)' }), 'https://www.instagram.com/p/abc/c/1');
    await user.click(dialog.getByRole('button', { name: 'Đã đăng' }));
    await waitFor(() =>
      expect(bodyOf(fetcher, `/outreach/unknown/${CHECKED.post.jobId}/resolve`)).toEqual({ outcome: 'posted', commentUrl: 'https://www.instagram.com/p/abc/c/1' }),
    );
    expect(toast).toHaveBeenCalledWith('Đã đánh dấu là đã đăng');
  });

  it('refuses a link that is not a web address and sends nothing', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher });
    const [checked] = await cards();
    await user.click(checked?.getByRole('button', { name: 'Đánh dấu đã đăng' }) as HTMLElement);
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Link bình luận (không bắt buộc)' }), 'javascript:alert(1)');
    await user.click(dialog.getByRole('button', { name: 'Đã đăng' }));
    expect(dialog.getByText('Nhập link https của bình luận, hoặc để trống')).toBeTruthy();
    expect(fetcher.mock.calls.some(([path]) => path.endsWith('/resolve'))).toBe(false);
  });

  it('marks a checked write not posted', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher });
    const [checked] = await cards();
    await user.click(checked?.getByRole('button', { name: 'Đánh dấu chưa đăng' }) as HTMLElement);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Chưa đăng, thử lại' }));
    await waitFor(() => expect(bodyOf(fetcher, `/outreach/unknown/${CHECKED.post.jobId}/resolve`)).toEqual({ outcome: 'not_posted' }));
    expect(toast).toHaveBeenCalledWith('Đã đánh dấu chưa đăng. Gomfeed sẽ đăng lại.');
  });

  it('says the write changed when someone else resolved it first', async () => {
    const user = userEvent.setup();
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher: raced });
    const [checked] = await cards();
    await user.click(checked?.getByRole('button', { name: 'Đánh dấu đã đăng' }) as HTMLElement);
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Đã đăng' }));
    expect(await dialog.findByText(/^Bình luận này vừa thay đổi/)).toBeTruthy();
  });

  it('queues a check of the page', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher });
    const [, unchecked] = await cards();
    await user.click(unchecked?.getByRole('button', { name: 'Kiểm tra lại' }) as HTMLElement);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Máy sẽ kiểm tra trang thêm một lần'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/outreach/unknown/${UNCHECKED.post.jobId}/verify`) && init?.method === 'POST')).toBe(true);
  });

  it('gives a member who may not publish no decision buttons', async () => {
    renderWithApp(<UnknownPosts ws={WS} />, withPermissions(['workspace:read', 'lead:read']));
    await cards();
    expect(screen.queryByRole('button', { name: /^Đánh dấu/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kiểm tra lại' })).toBeNull();
  });

  it('says when there is nothing to resolve', async () => {
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect(await screen.findByText('Không có bình luận nào chưa rõ')).toBeTruthy();
    // Nothing posted yet: sample cards show what will land here.
    await waitFor(() => expect(document.querySelector('[data-slot="empty-preview"]')).not.toBeNull());
  });

  it('shows no samples once replies have been posted, when none to check is the healthy state', async () => {
    const empty = createFakeFetcher('empty');
    const posted: HubFetcher = (path, init) =>
      path.endsWith('/leads/counts') ? Promise.resolve(new Response(JSON.stringify({ total: 12, posted: 5, postedManually: 0 }), { headers: { 'content-type': 'application/json' } })) : empty(path, init);
    const fetcher = recording(posted);
    renderWithApp(<UnknownPosts ws={WS} />, { fetcher });
    expect(await screen.findByText('Không có bình luận nào chưa rõ')).toBeTruthy();
    await waitFor(() => expect(fetcher.mock.calls.some(([path]) => path.endsWith('/leads/counts'))).toBe(true));
    expect(document.querySelector('[data-slot="empty-preview"]')).toBeNull();
  });
});
