import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import vi from '../../messages/vi.json';

import { sourceChip, sourceTarget, useChannelLabel, useSourceName, useSourceTitle } from './source-display';

describe('sourceTarget', () => {
  it('names what each kind of source reads', () => {
    expect(sourceTarget({ params: { sub: 'forhire' } })).toBe('r/forhire');
    expect(sourceTarget({ params: { q: 'cần làm website', type: 'recent' } })).toBe('"cần làm website"');
    expect(sourceTarget({ params: { group: 'freelance-vn' } })).toBe('freelance-vn');
    expect(sourceTarget({ params: { user: 'zuck' } })).toBe('@zuck');
    expect(sourceTarget({ params: { type: 'for-you' } })).toBe('for-you');
    expect(sourceTarget({ params: { site: 'otofun', board: '374' } })).toBe('OTOFUN #374');
    expect(sourceTarget({ params: { site: 'voz', board: '33' } })).toBe('VOZ #33');
    expect(sourceTarget({ params: { channel: 'UCabcdefghijklmnopqrstuv' } })).toBe('UCabcdefghijklmnopqrstuv');
    expect(sourceTarget({ params: {} })).toBeNull();
  });
});

describe('sourceChip', () => {
  it('keeps an action the catalog lists and drops one it does not', () => {
    expect(sourceChip({ channel: 'x', action: 'feed' })).toEqual({ channel: 'x', action: 'feed' });
    expect(sourceChip({ channel: 'x', action: 'lists' })).toEqual({ channel: 'x' });
  });
});

describe('useChannelLabel', () => {
  const labelIn = (locale: 'vi' | 'en') =>
    renderHook(() => useChannelLabel(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NextIntlClientProvider locale={locale} messages={locale === 'vi' ? vi : en} timeZone="Asia/Ho_Chi_Minh">
          {children}
        </NextIntlClientProvider>
      ),
    }).result.current;

  it('says the network and the kind of source in words', () => {
    const label = labelIn('vi');
    expect(label({ channel: 'reddit', action: 'subreddit' })).toBe('Reddit · subreddit');
    expect(label({ channel: 'facebook', action: 'group' })).toBe('Facebook · nhóm');
    expect(label({ channel: 'threads', action: 'search' })).toBe('Threads · tìm kiếm');
    expect(labelIn('en')({ channel: 'instagram', action: 'explore' })).toBe('Instagram · explore');
    expect(label({ channel: 'forum', action: 'board' })).toBe('Diễn đàn · chuyên mục');
    expect(labelIn('en')({ channel: 'forum', action: 'board' })).toBe('Forum · board');
    expect(label({ channel: 'youtube', action: 'channel' })).toBe('YouTube · kênh');
    expect(label({ channel: 'youtube', action: 'search' })).toBe('YouTube · tìm kiếm');
  });

  it('leaves only the network for an action the catalog does not list', () => {
    expect(labelIn('vi')({ channel: 'x', action: 'lists' })).toBe('X');
  });
});

describe('useSourceName', () => {
  const nameIn = (locale: 'vi' | 'en') =>
    renderHook(() => useSourceName(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NextIntlClientProvider locale={locale} messages={locale === 'vi' ? vi : en} timeZone="Asia/Ho_Chi_Minh">
          {children}
        </NextIntlClientProvider>
      ),
    }).result.current;

  it('prefers the label, then the network and its target, then how it reads', () => {
    const name = nameIn('vi');
    expect(name({ channel: 'reddit', action: 'subreddit', params: { sub: 'forhire' }, label: 'Tuyển gấp' })).toBe('Tuyển gấp');
    expect(name({ channel: 'threads', action: 'search', params: { q: 'bánh kem' }, label: null })).toBe('Threads · "bánh kem"');
    expect(name({ channel: 'facebook', action: 'feed', params: {}, label: null })).toBe('Facebook · bảng tin');
    expect(name({ channel: 'forum', action: 'board', params: { site: 'otofun', board: '374' }, label: null })).toBe('Diễn đàn · OTOFUN #374');
    expect(nameIn('en')({ channel: 'youtube', action: 'search', params: { q: 'mua xe' }, label: null })).toBe('YouTube · "mua xe"');
  });
});

describe('useSourceTitle', () => {
  it('leaves the network to the chip beside it', () => {
    const title = renderHook(() => useSourceTitle(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
          {children}
        </NextIntlClientProvider>
      ),
    }).result.current;
    expect(title({ channel: 'reddit', action: 'subreddit', params: { sub: 'VietNam' }, label: null })).toBe('r/VietNam');
  });
});
