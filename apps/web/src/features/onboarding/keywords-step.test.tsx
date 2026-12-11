import type { IndustrySuggestion, SourceSuggestion } from '@gomfeed/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithApp } from '@/test/render';

import { KeywordsStep } from './keywords-step';

const SOURCES: SourceSuggestion[] = [
  { channel: 'threads', action: 'search', params: { q: 'cần làm app', type: 'recent' }, why: 'Chủ shop hỏi giá làm app.' },
  { channel: 'threads', action: 'search', params: { q: 'thuê dev', type: 'recent' }, why: '' },
  { channel: 'facebook', action: 'group', params: { group: 'freelance-vn' }, why: '' },
];

function renderStep({
  locale = 'vi',
  sources = SOURCES,
  catalogKinds,
}: { locale?: 'vi' | 'en'; sources?: SourceSuggestion[]; catalogKinds?: IndustrySuggestion['catalogKinds'] } = {}) {
  const onKeywords = vi.fn<(keywords: string[]) => void>();
  const onExcludeKeywords = vi.fn<(keywords: string[]) => void>();
  renderWithApp(
    <KeywordsStep sources={sources} catalogKinds={catalogKinds} keywords={['làm app']} onKeywords={onKeywords} excludeKeywords={['tuyển dev']} onExcludeKeywords={onExcludeKeywords} />,
    { locale },
  );
  return { onKeywords, onExcludeKeywords };
}

const whereItems = (name: string) => within(screen.getByRole('region', { name })).getAllByRole('listitem');

describe('KeywordsStep', () => {
  it('opens the keywords to edit without a click', async () => {
    const user = userEvent.setup();
    const { onKeywords } = renderStep();
    expect(screen.getByRole('heading', { name: 'Từ khóa khách hay dùng · 1' })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Từ khóa' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['làm app']);
    await user.type(screen.getByRole('textbox', { name: 'Thêm từ khóa' }), 'thuê dev{Enter}');
    expect(onKeywords).toHaveBeenCalledWith(['làm app', 'thuê dev']);
  });

  it('sums the sources up by kind, with no search phrase and no switch', () => {
    renderStep();
    const items = whereItems('Nơi hệ thống tìm');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('Threads · tìm kiếm')).toBeTruthy();
    expect(within(items[0]!).getByText('2 nguồn')).toBeTruthy();
    expect(within(items[1]!).getByText('Facebook · nhóm')).toBeTruthy();
    expect(within(items[1]!).getByText('1 nguồn')).toBeTruthy();
    expect(within(items[1]!).getByText('Nhóm kín: cần cài ứng dụng Gomfeed trên máy tính và đăng nhập Facebook')).toBeTruthy();
    expect(screen.queryByText(/cần làm app/)).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/tự thêm khi có nhóm đạt chuẩn/)).toBeTruthy();
  });

  it('counts what the system reads for an industry with a catalog, naming none and needing no agent', () => {
    renderStep({
      sources: [],
      catalogKinds: [
        { channel: 'facebook', action: 'group', count: 5 },
        { channel: 'reddit', action: 'subreddit', count: 2 },
      ],
    });
    const items = whereItems('Nơi hệ thống tìm');
    expect(items.map((item) => item.textContent)).toEqual(['Facebook · nhóm5 nguồn', 'Reddit · subreddit2 nguồn']);
    expect(screen.queryByText('Nhóm kín: cần cài ứng dụng Gomfeed trên máy tính và đăng nhập Facebook')).toBeNull();
    expect(screen.queryByText(/Chưa có nguồn cho ngành này/)).toBeNull();
    expect(screen.getByText(/Hệ thống đọc sẵn các nguồn này cho ngành của bạn/)).toBeTruthy();
  });

  it('words the summary in English too', () => {
    renderStep({ locale: 'en' });
    const items = whereItems('Where the system looks');
    expect(within(items[0]!).getByText('Threads · search')).toBeTruthy();
    expect(within(items[0]!).getByText('2 sources')).toBeTruthy();
    expect(within(items[1]!).getByText('1 source')).toBeTruthy();
  });

  it('says so when the industry brings no source yet', () => {
    renderStep({ sources: [] });
    const where = screen.getByRole('region', { name: 'Nơi hệ thống tìm' });
    expect(within(where).queryByRole('list')).toBeNull();
    expect(within(where).getByText(/Chưa có nguồn cho ngành này/)).toBeTruthy();
  });

  it('folds the exclude keywords under their own line, editable apart from the keywords', async () => {
    const user = userEvent.setup();
    const { onKeywords, onExcludeKeywords } = renderStep();
    expect(screen.queryByRole('list', { name: 'Từ khóa loại trừ' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Từ khóa loại trừ · 1/ }));
    expect(within(screen.getByRole('list', { name: 'Từ khóa loại trừ' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['tuyển dev']);
    await user.type(screen.getByRole('textbox', { name: 'Thêm từ khóa loại trừ' }), 'bên em nhận{Enter}');
    expect(onExcludeKeywords).toHaveBeenCalledWith(['tuyển dev', 'bên em nhận']);
    await user.click(screen.getByRole('button', { name: 'Bỏ từ khóa loại trừ tuyển dev' }));
    expect(onExcludeKeywords).toHaveBeenLastCalledWith([]);
    expect(onKeywords).not.toHaveBeenCalled();
  });
});
