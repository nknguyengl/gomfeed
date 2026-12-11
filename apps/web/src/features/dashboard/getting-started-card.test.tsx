import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { renderToString } from 'react-dom/server';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TIME_ZONE } from '@/i18n/config';
import { WorkspaceProvider } from '@/providers/workspace-provider';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { renderWithApp } from '@/test/render';
import { TEST_USER_ID, TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';

import { GettingStartedCard, gettingStartedSteps, type StepFacts } from './getting-started-card';
import { gettingStartedCookie } from './getting-started-cookie';
import viMessages from '../../../messages/vi.json';

vi.mock('sonner', () => ({ toast: vi.fn() }));

const WS = TEST_WORKSPACE_ID;
const NONE: StepFacts = { hasIndustry: false, sources: [], matches: 0, hasLead: false, agents: 0, accounts: 0, hasPosted: false };
const publicSource = { backend: 'public' as const, lastRun: null };
const finished = { ...publicSource, lastRun: { ...SOURCE_LIST.items[0]!.lastRun!, finishedAt: '2026-11-30T10:00:00.000Z' } };

const open = (facts: Partial<StepFacts>) =>
  gettingStartedSteps({ ...NONE, ...facts })
    .filter((s) => !s.done)
    .map((s) => s.key);

describe('gettingStartedSteps', () => {
  it('starts with every step open and no agent step', () => {
    expect(open({})).toEqual(['industry', 'source', 'run', 'found', 'account', 'reply']);
  });

  it('closes each step from what the workspace has', () => {
    expect(open({ hasIndustry: true })).toEqual(['source', 'run', 'found', 'account', 'reply']);
    expect(open({ hasIndustry: true, sources: [publicSource] })).toEqual(['run', 'found', 'account', 'reply']);
    expect(open({ hasIndustry: true, sources: [finished] })).toEqual(['found', 'account', 'reply']);
    expect(open({ hasIndustry: true, sources: [finished], matches: 2 })).toEqual(['account', 'reply']);
    expect(open({ hasIndustry: true, sources: [finished], hasLead: true, accounts: 1, agents: 1, hasPosted: true })).toEqual([]);
  });

  it('needs no account once a reply was posted by hand', () => {
    expect(open({ hasIndustry: true, sources: [finished], hasLead: true, hasPosted: true })).toEqual([]);
  });

  it('asks for an agent once a source or an account needs one', () => {
    expect(open({ accounts: 1 })).toContain('agent');
    expect(open({ sources: [{ backend: 'account', lastRun: null }] })).toContain('agent');
    expect(open({ accounts: 1, agents: 1 })).not.toContain('agent');
  });
});

const NO_LEADS = { total: 0, posted: 0, postedManually: 0 };
const base = { ws: WS, agents: [], accounts: [], hasIndustry: false, matches: 0, counts: NO_LEADS };

const ranSource = { ...SOURCE_LIST.items[0]!, backend: 'public' as const, itemCount: 0 };

describe('GettingStartedCard', () => {
  it('shows only the next step, with a quiet button to where it is done', () => {
    renderWithApp(<GettingStartedCard {...base} sources={[]} />);
    const card = screen.getByRole('region', { name: 'Bắt đầu' });
    expect(within(card).getByText('Bước tiếp: Chọn ngành')).toBeTruthy();
    const next = within(card).getByRole('link', { name: 'Thiết lập' });
    expect(next.getAttribute('href')).toBe(`/w/${WS}/onboarding`);
    expect(next.getAttribute('class')).not.toContain('bg-primary');
    expect(within(card).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByRole('list', { name: 'Bắt đầu' })).toBeNull();
  });

  it('folds the steps into a line that opens the whole list', async () => {
    const user = userEvent.setup();
    renderWithApp(<GettingStartedCard {...base} hasIndustry sources={SOURCE_LIST.items} counts={{ total: 4, posted: 0, postedManually: 0 }} />);
    // An industry, finished runs and a lead; some sources read through an agent, which is not installed.
    expect(screen.getByText('Bước tiếp: Cài ứng dụng trên máy tính')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Tải ứng dụng' }).getAttribute('href')).toBe(`/w/${WS}/agents`);
    const toggle = screen.getByRole('button', { name: 'Xong 4/7 bước' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    const list = screen.getByRole('list', { name: 'Bắt đầu' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(7);
    expect(within(list).getAllByText('Đã xong')).toHaveLength(4);
    expect(within(list).queryAllByRole('link')).toHaveLength(0);
  });

  it('sends a workspace whose posts match nothing to its keywords', () => {
    renderWithApp(<GettingStartedCard {...base} hasIndustry sources={[{ ...ranSource, itemCount: 12 }]} />);
    expect(screen.getByText('Xong 3/6 bước')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Thêm từ khóa' }).getAttribute('href')).toBe(`/w/${WS}/settings/topics`);
  });

  it('sends a workspace that has read nothing yet to add sources, not to an empty list', () => {
    renderWithApp(<GettingStartedCard {...base} hasIndustry sources={[ranSource]} />);
    expect(screen.getByRole('link', { name: 'Thêm nguồn' }).getAttribute('href')).toBe(`/w/${WS}/sources?new=true`);
    expect(screen.queryByRole('link', { name: /Xem bài/ })).toBeNull();
  });

  it('is gone once every step is done', () => {
    const { container } = renderWithApp(
      <GettingStartedCard {...base} hasIndustry sources={SOURCE_LIST.items} agents={[{} as never]} accounts={[{} as never]} counts={{ total: 4, posted: 1, postedManually: 0 }} />,
    );
    expect(container.textContent).toBe('');
  });
});

const hasCookie = (name: string) => document.cookie.split('; ').includes(`${name}=1`);
const setCookie = (name: string) => (document.cookie = `${name}=1; path=/`);

describe('hiding the GettingStartedCard', () => {
  afterEach(() => {
    for (const pair of document.cookie.split('; ')) document.cookie = `${pair.split('=')[0]}=; path=/; max-age=0`;
    vi.clearAllMocks();
  });

  it('hides it for this member and workspace, and says where to bring it back, with an undo', async () => {
    const user = userEvent.setup();
    renderWithApp(<GettingStartedCard {...base} sources={[]} />);
    await user.click(screen.getByRole('button', { name: 'Ẩn hướng dẫn bắt đầu' }));
    expect(screen.queryByRole('region', { name: 'Bắt đầu' })).toBeNull();
    expect(hasCookie(gettingStartedCookie(TEST_USER_ID, WS))).toBe(true);

    expect(toast).toHaveBeenCalledWith('Đã ẩn hướng dẫn. Mở lại trong menu tài khoản.', expect.anything());
    const options = vi.mocked(toast).mock.calls[0]![1] as { action: { label: string; onClick: () => void } };
    expect(options.action.label).toBe('Hoàn tác');
    act(() => options.action.onClick());
    expect(screen.getByRole('region', { name: 'Bắt đầu' })).toBeTruthy();
    expect(hasCookie(gettingStartedCookie(TEST_USER_ID, WS))).toBe(false);
  });

  it('stays hidden after a reload, as the server read it', () => {
    setCookie(gettingStartedCookie(TEST_USER_ID, WS));
    const { container } = renderWithApp(<GettingStartedCard {...base} sources={[]} />, { workspace: { ...TEST_WORKSPACE, gettingStartedHidden: true } });
    expect(container.textContent).toBe('');
  });

  it('draws nothing on the server when the cookie says hidden', () => {
    const serverHtml = (gettingStartedHidden: boolean) =>
      renderToString(
        <NextIntlClientProvider locale="vi" messages={viMessages} timeZone={TIME_ZONE}>
          <WorkspaceProvider workspace={{ ...TEST_WORKSPACE, gettingStartedHidden }}>
            <GettingStartedCard {...base} sources={[]} />
          </WorkspaceProvider>
        </NextIntlClientProvider>,
      );
    expect(serverHtml(false)).toContain('Bắt đầu');
    expect(serverHtml(true)).not.toContain('Bắt đầu');
  });

  it('still shows in another workspace, and to another member on the same browser', () => {
    setCookie(gettingStartedCookie(TEST_USER_ID, 'another-workspace'));
    setCookie(gettingStartedCookie('another-user', WS));
    renderWithApp(<GettingStartedCard {...base} sources={[]} />, { workspace: TEST_WORKSPACE });
    expect(screen.getByRole('region', { name: 'Bắt đầu' })).toBeTruthy();
  });
});
