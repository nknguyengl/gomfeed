import { act, renderHook, waitFor } from '@testing-library/react';
import { NuqsTestingAdapter, type UrlUpdateEvent } from 'nuqs/adapters/testing';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { hubQueryFromUrl } from './data-table-hub-query';
import { AGENT_JOBS_TABLE, ITEMS_TABLE, matchParser, searchParser } from './search-params';
import { SEARCH_DEBOUNCE_MS, useHubTableQuery, useTableExtraFilters } from './use-table-extra-filters';

const PARSERS = { q: searchParser, match: matchParser };

function setup(searchParams: string) {
  const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate} hasMemory>
      {children}
    </NuqsTestingAdapter>
  );
  const lastUrl = () => new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
  return { wrapper, onUrlUpdate, lastUrl };
}

describe('useTableExtraFilters', () => {
  it('clears the page of its own table with every write, and no other key', async () => {
    const { wrapper, lastUrl } = setup('?page=5&perPage=10&jobs.page=3');
    const { result } = renderHook(() => useTableExtraFilters(PARSERS, 'page'), { wrapper });
    act(() => result.current.set({ match: 'industry' }));
    await waitFor(() => expect(lastUrl().get('match')).toBe('industry'));
    expect(lastUrl().has('page')).toBe(false);
    expect(lastUrl().get('perPage')).toBe('10');
    expect(lastUrl().get('jobs.page')).toBe('3');
    expect(result.current.applied.match).toBe('industry');
  });

  it('clears a prefixed page for a table with an id', async () => {
    const { wrapper, lastUrl } = setup('?page=5&jobs.page=3');
    const { result } = renderHook(() => useTableExtraFilters(PARSERS, 'jobs.page'), { wrapper });
    act(() => result.current.set({ q: 'x' }));
    await waitFor(() => expect(lastUrl().get('q')).toBe('x'));
    expect(lastUrl().has('jobs.page')).toBe(false);
    expect(lastUrl().get('page')).toBe('5');
  });

  it('shows typed text at once and writes it once typing pauses', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper, onUrlUpdate } = setup('?page=2');
      const { result } = renderHook(() => useTableExtraFilters(PARSERS, 'page'), { wrapper });
      act(() => result.current.set({ q: 'w' }, { debounce: true }));
      act(() => result.current.set({ q: 'web' }, { debounce: true }));
      expect(result.current.values.q).toBe('web');
      expect(result.current.applied.q).toBe('');
      expect(onUrlUpdate).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 100);
      });
      expect(onUrlUpdate).toHaveBeenCalledTimes(1);
      const url = new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
      expect(url.get('q')).toBe('web');
      expect(url.has('page')).toBe(false);
      expect(result.current.applied.q).toBe('web');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps text still being typed when another filter writes at once', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper, onUrlUpdate } = setup('?page=3');
      const { result } = renderHook(() => useTableExtraFilters(PARSERS, 'page'), { wrapper });
      act(() => result.current.set({ q: 'web' }, { debounce: true }));
      act(() => result.current.set({ match: 'industry' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 100);
      });
      expect(onUrlUpdate).toHaveBeenCalledTimes(1);
      const url = new URLSearchParams(onUrlUpdate.mock.lastCall?.[0].queryString);
      expect(url.get('q')).toBe('web');
      expect(url.get('match')).toBe('industry');
      expect(url.has('page')).toBe(false);
      expect(result.current.values.q).toBe('web');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useHubTableQuery', () => {
  it('builds the same hub query as the server reads from the same URL', () => {
    const search = '?page=2&perPage=20&sort=postedAt.desc&channel=inArray.x,reddit&match=industry&since=7d&q=web&source=bogus';
    const { wrapper } = setup(search);
    const { result } = renderHook(() => useHubTableQuery(ITEMS_TABLE), { wrapper });
    expect(result.current.query).toEqual(hubQueryFromUrl(Object.fromEntries(new URLSearchParams(search)), ITEMS_TABLE));

    const jobs = '?jobs.page=3&jobs.state=inArray.failed,queued&jobs.sort=finishedAt.asc&state=bogus';
    const jobsUrl = setup(jobs);
    const jobsResult = renderHook(() => useHubTableQuery(AGENT_JOBS_TABLE), { wrapper: jobsUrl.wrapper });
    expect(jobsResult.result.current.query).toEqual(hubQueryFromUrl(Object.fromEntries(new URLSearchParams(jobs)), AGENT_JOBS_TABLE));
  });
});
