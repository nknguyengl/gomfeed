import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { TEST_WORKSPACE_ID } from '@/test/workspace';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ITEM_SOURCE, ITEM_VERSIONS, ITEMS } from '@/test/fixtures/items';
import { SOURCE_ID, SOURCE_LIST } from '@/test/fixtures/sources';
import { stubViewportWidth } from '@/test/match-media';
import { renderWithApp } from '@/test/render';
import { chooseFilter, filterTrigger } from '@/test/select';

import { channelName } from '@/lib/source-display';

import { ItemsScreen } from './items-screen';

const WS = TEST_WORKSPACE_ID;
/** The hub's default page size, which the table asks for when the URL names none. */
const PER_PAGE = 50;
const FORHIRE = SOURCE_LIST.items.find((source) => source.id === SOURCE_ID.redditForhire)!;
const FORHIRE_NAME = FORHIRE.label ?? 'Reddit · r/forhire';

/** Waits for the first page: the table is there from the start, with placeholder rows while it loads. */
async function loaded() {
  await waitFor(() => expect(screen.getByRole('table', { name: 'Danh sách bài viết' }).getAttribute('aria-busy')).toBeNull());
}
/** A column filter of the toolbar, apart from the column header of the same name. */
const columnFilter = (name: string | RegExp) => screen.getAllByRole('button', { name }).find((button) => !button.closest('thead'))!;
const rows = () => within(screen.getByRole('table', { name: 'Danh sách bài viết' })).getAllByRole('row').slice(1);
const itemCalls = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => fetcher.mock.calls.map(([path]) => path).filter((path) => /\/items\?/.test(path));
const lastItemsCall = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) => new URLSearchParams(itemCalls(fetcher).at(-1)?.split('?')[1]);
const lastUrl = (onUrlUpdate: ReturnType<typeof vi.fn<(event: UrlUpdateEvent) => void>>) => new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
const detail = () => screen.getByRole('complementary', { name: 'Chi tiết bài viết' });

function itemWhere(test: (item: (typeof ITEMS)[number]) => boolean) {
  const item = ITEMS.find(test);
  if (!item) throw new Error('no matching item fixture');
  return item;
}

describe('ItemsScreen', () => {
  it('shows one page with the total and asks the hub for the next page', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, onUrlUpdate });
    await loaded();
    expect(ITEMS.length).toBeGreaterThan(PER_PAGE);
    expect(rows()).toHaveLength(PER_PAGE);
    expect(screen.getByText(`${ITEMS.length} dòng`)).toBeTruthy();
    expect(lastItemsCall(fetcher).get('page')).toBe('1');

    await user.click(screen.getByRole('button', { name: 'Đến trang sau' }));
    await waitFor(() => expect(rows()).toHaveLength(ITEMS.length - PER_PAGE));
    expect(lastUrl(onUrlUpdate).get('page')).toBe('2');
    expect(lastItemsCall(fetcher).get('page')).toBe('2');
    expect(screen.queryByRole('button', { name: 'Tải thêm' })).toBeNull();
  });

  it('reads an old one-value channel link as a column filter and drops the topic of older links', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, searchParams: '?channel=reddit&topic=tech' });
    await loaded();
    const expected = ITEMS.filter((item) => item.channel === 'reddit');
    expect(expected.length).toBeGreaterThan(0);
    await waitFor(() => expect(rows()).toHaveLength(Math.min(expected.length, PER_PAGE)));
    expect(lastItemsCall(fetcher).get('channel')).toBe('reddit');
    expect(lastItemsCall(fetcher).has('topic')).toBe(false);
    expect(columnFilter(/Kênh.*Reddit/)).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: /Chủ đề/ })).toBeNull();
  });

  it('ignores a channel in the URL that the hub does not know', async () => {
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, searchParams: '?channel=bogus&page=abc&sort=nope' });
    await loaded();
    expect(rows()).toHaveLength(PER_PAGE);
    expect(itemCalls(fetcher).some((path) => path.includes('channel='))).toBe(false);
    expect(lastItemsCall(fetcher).get('sort')).toBe('firstSeenAt.desc');
  });

  it('goes back to page 1 when a column filter changes', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?page=2' });
    await loaded();

    await user.click(columnFilter('Kênh'));
    await user.click(await screen.findByRole('option', { name: 'Facebook' }));
    await waitFor(() => expect(lastUrl(onUrlUpdate).get('channel')).toBe('facebook'));
    expect(lastUrl(onUrlUpdate).has('page')).toBe(false);
    await waitFor(() => expect(lastItemsCall(fetcher).get('channel')).toBe('facebook'));
    expect(lastItemsCall(fetcher).get('page')).toBe('1');
  });

  it('goes back to page 1 when the screen filters change', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { onUrlUpdate, searchParams: '?page=5&perPage=10' });
    await loaded();

    await chooseFilter(user, 'Bài khớp ngành', 'Có thể là khách');
    expect(lastUrl(onUrlUpdate).get('match')).toBe('industry');
    expect(lastUrl(onUrlUpdate).has('page')).toBe(false);
    expect(lastUrl(onUrlUpdate).get('perPage')).toBe('10');
  });

  it('waits for typing to pause, then searches from page 1', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, onUrlUpdate, searchParams: '?page=5&perPage=10' });
    await loaded();
    const before = itemCalls(fetcher).length;

    const search = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Tìm nội dung hoặc tác giả' });
    await user.type(search, 'web');
    expect(search.value).toBe('web');
    expect(itemCalls(fetcher).slice(before).some((path) => path.includes('q='))).toBe(false);
    await waitFor(() => expect(lastUrl(onUrlUpdate).get('q')).toBe('web'));
    expect(lastUrl(onUrlUpdate).has('page')).toBe(false);
    await waitFor(() => expect(lastItemsCall(fetcher).get('q')).toBe('web'));
    expect(lastItemsCall(fetcher).get('page')).toBe('1');
    expect(itemCalls(fetcher).slice(before).filter((path) => path.includes('q='))).toHaveLength(1);
  });

  it('sorts by the posted time on the hub', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const fetcher = vi.fn<HubFetcher>(createFakeFetcher());
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, onUrlUpdate });
    await loaded();

    await user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Đăng lúc' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Giảm dần' }));
    await waitFor(() => expect(lastItemsCall(fetcher).get('sort')).toBe('postedAt.desc'));
    expect(lastUrl(onUrlUpdate).get('sort')).toBe('postedAt.desc');
  });

  it('turns the client-match filter on from the URL', async () => {
    renderWithApp(<ItemsScreen ws={WS} />, { searchParams: '?match=industry' });
    await loaded();
    await waitFor(() => expect(rows()).toHaveLength(ITEMS.filter((item) => item.industryMatch).length));
    expect(filterTrigger('Bài khớp ngành').textContent).toContain('Có thể là khách');
  });

  it('lists only the posts that may be clients, and writes that choice to the URL', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { onUrlUpdate });
    await loaded();
    await chooseFilter(user, 'Bài khớp ngành', 'Có thể là khách');
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('?match=industry');
    await waitFor(() => expect(rows()).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Đặt lại bộ lọc' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
  });

  it('marks the posts that may be clients in the list', async () => {
    renderWithApp(<ItemsScreen ws={WS} />);
    await loaded();
    const marked = rows().filter((row) => within(row).queryByText('Có thể là khách'));
    expect(marked).toHaveLength(ITEMS.filter((item) => item.industryMatch).length);
    expect(marked.length).toBeGreaterThan(0);
  });

  it('reads the source filter from the URL and names it in its select', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, searchParams: `?source=${SOURCE_ID.redditForhire}` });
    await loaded();
    const expected = ITEMS.filter((item) => ITEM_SOURCE.get(item.id) === SOURCE_ID.redditForhire);
    expect(expected.length).toBeGreaterThan(0);
    await waitFor(() => expect(rows()).toHaveLength(Math.min(expected.length, PER_PAGE)));
    expect(fetcher.mock.calls.some(([path]) => path.includes(`sourceId=${SOURCE_ID.redditForhire}`))).toBe(true);
    await waitFor(() => expect(filterTrigger('Nguồn').textContent).toContain(FORHIRE_NAME));
  });

  it('writes the chosen source to the URL and clears it with the other filters', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    const fetcher = vi.fn(createFakeFetcher());
    renderWithApp(<ItemsScreen ws={WS} />, { onUrlUpdate, fetcher });
    await loaded();
    // The sources load beside the items; their names fill the select once read.
    await waitFor(() => expect(fetcher.mock.calls.some(([path]) => path.endsWith('/sources'))).toBe(true));
    await Promise.all(fetcher.mock.results.map((result) => result.value));
    await chooseFilter(user, 'Nguồn', FORHIRE_NAME);
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe(`?source=${SOURCE_ID.redditForhire}`);
    await user.click(screen.getByRole('button', { name: 'Đặt lại bộ lọc' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
  });

  it('keeps a source that is no longer listed as a choice of its own', async () => {
    renderWithApp(<ItemsScreen ws={WS} />, { searchParams: '?source=0193a000-0000-7000-8000-0000000000ee' });
    expect(await screen.findByText('Không có bài nào khớp bộ lọc')).toBeTruthy();
    // A filter that matches nothing is no first use: no sample rows.
    expect(screen.queryByText('Ví dụ')).toBeNull();
    await waitFor(() => expect(filterTrigger('Nguồn').textContent).toContain('Nguồn đã xóa'));
  });

  it('reads the earlier versions of an edited post only once they are opened', async () => {
    const [edited, versions] = [...ITEM_VERSIONS.entries()][0] ?? [];
    const item = ITEMS.find((candidate) => candidate.id === edited);
    if (!item || !versions) throw new Error('no edited item fixture');
    const fetcher = vi.fn(createFakeFetcher());
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { fetcher, searchParams: `?item=${item.id}` });
    await loaded();
    const read = () => fetcher.mock.calls.filter(([path]) => path.endsWith(`/items/${item.id}/versions`));
    const toggle = within(detail()).getByRole('button', { name: `${item.versionCount} bản trước khi tác giả sửa` });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(read()).toHaveLength(0);

    await user.click(toggle);
    const region = within(detail()).getByRole('region', { name: 'Các bản trước của bài này' });
    expect(await within(region).findAllByRole('listitem')).toHaveLength(versions.items.length);
    expect(within(region).getByText(versions.items[0]!.text)).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(read()).toHaveLength(1);
  });

  it('offers no versions for a post that was never edited', async () => {
    const plain = itemWhere((item) => item.versionCount === 0);
    renderWithApp(<ItemsScreen ws={WS} />, { searchParams: `?item=${plain.id}` });
    await loaded();
    expect(within(detail()).queryByRole('button', { name: /bản trước khi tác giả sửa/ })).toBeNull();
  });

  it('opens a post in the side panel and closes it again', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const user = userEvent.setup();
    const [first] = ITEMS;
    if (!first) throw new Error('no item fixture');
    renderWithApp(<ItemsScreen ws={WS} />, { onUrlUpdate });
    await loaded();
    expect(within(detail()).getByText('Chọn một bài để xem chi tiết')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: first.text }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe(`?item=${first.id}`);
    expect(within(detail()).getByText(first.text)).toBeTruthy();
    expect(within(detail()).queryByText(first.nativeId)).toBeNull();
    expect(within(detail()).getByRole('link', { name: 'Mở bài viết' }).getAttribute('href')).toBe(first.url);
    expect(rows()[0]?.getAttribute('aria-current')).toBe('true');

    await user.click(within(detail()).getByRole('button', { name: 'Đóng' }));
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
  });

  it('opens a post in a dialog below 1440px and closes it on Escape', async () => {
    const originalMatchMedia = window.matchMedia;
    stubViewportWidth(1200);
    try {
      const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
      const user = userEvent.setup();
      const [first] = ITEMS;
      if (!first) throw new Error('no item fixture');
      renderWithApp(<ItemsScreen ws={WS} />, { onUrlUpdate });
      await loaded();
      expect(screen.queryByRole('complementary', { name: 'Chi tiết bài viết' })).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();

      await user.click(screen.getByRole('button', { name: first.text }));
      const dialog = await screen.findByRole('dialog', { name: 'Chi tiết bài viết' });
      expect(within(dialog).getByText(first.text)).toBeTruthy();

      await user.keyboard('{Escape}');
      expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe('');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('shows the missing fields of a post plainly', async () => {
    const anonymous = itemWhere((item) => item.author === null);
    renderWithApp(<ItemsScreen ws={WS} />, { searchParams: `?item=${anonymous.id}` });
    await loaded();
    expect(within(detail()).getByText('Ẩn danh')).toBeTruthy();
    const links = screen.getAllByRole('link', { name: `Mở bài của Ẩn danh trên ${channelName(anonymous.channel, 'Diễn đàn')}` });
    expect(links.every((link) => link.getAttribute('target') === '_blank' && link.getAttribute('rel') === 'noopener noreferrer')).toBe(true);
  });

  it('keeps the open post when it leaves the page shown', async () => {
    const user = userEvent.setup();
    const [first] = ITEMS;
    if (!first) throw new Error('no item fixture');
    renderWithApp(<ItemsScreen ws={WS} />);
    await loaded();
    await user.click(screen.getByRole('button', { name: first.text }));
    expect(within(detail()).getByText(first.text)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Đến trang sau' }));
    await waitFor(() => expect(rows()).toHaveLength(ITEMS.length - PER_PAGE));
    expect(within(detail()).getByText(first.text)).toBeTruthy();
    expect(within(detail()).queryByText('Không tìm thấy bài này trong danh sách hiện tại')).toBeNull();
  });

  it('says so when the picked post is not among the pages loaded', async () => {
    renderWithApp(<ItemsScreen ws={WS} />, { searchParams: '?item=17000000-0000-4000-8000-0000000fffff' });
    await loaded();
    expect(within(detail()).getByText('Không tìm thấy bài này trong danh sách hiện tại')).toBeTruthy();
  });

  it('offers to clear filters that match nothing', async () => {
    const user = userEvent.setup();
    renderWithApp(<ItemsScreen ws={WS} />, { searchParams: '?q=khong-co-bai-nay&channel=reddit' });
    expect(await screen.findByText('Không có bài nào khớp bộ lọc')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    await waitFor(() => expect(rows()).toHaveLength(PER_PAGE));
  });

  it('shows the loading, error and empty states', async () => {
    const { unmount } = renderWithApp(<ItemsScreen ws={WS} />, { fetcher: createFakeFetcher('loading') });
    expect(await screen.findByText('Đang tải bảng…')).toBeTruthy();
    unmount();

    const error = renderWithApp(<ItemsScreen ws={WS} />, { fetcher: createFakeFetcher('error') });
    // The code sits under "Details", out of the sentence.
    expect(screen.queryByText(/BUSY/)).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Chi tiết' }));
    expect(screen.getByText('Mã lỗi: BUSY')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    error.unmount();

    renderWithApp(<ItemsScreen ws={WS} />, { fetcher: createFakeFetcher('empty') });
    expect((await screen.findByRole('link', { name: 'Xem nguồn' })).getAttribute('href')).toBe(`/w/${WS}/sources`);
    expect(screen.getByText('Ví dụ').closest('[aria-hidden="true"]')).toBeTruthy();
  });
});
