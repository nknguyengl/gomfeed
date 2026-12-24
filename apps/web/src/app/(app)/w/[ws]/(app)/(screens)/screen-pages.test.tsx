import { QueryClient } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { ACCOUNT_LIST } from '@/test/fixtures/accounts';
import { ITEMS } from '@/test/fixtures/items';
import { LEADS } from '@/test/fixtures/leads';
import { OUTREACH_BUDGETS, OUTREACH_POSTS, UNKNOWN_POSTS } from '@/test/fixtures/outreach';
import { REPLIES } from '@/test/fixtures/replies';
import { AUDIT_ENTRIES } from '@/test/fixtures/settings';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { renderWithApp } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

import AccountsPage from './accounts/page';
import DashboardPage from './page';
import ItemsPage from './items/page';
import LeadsPage from './leads/page';
import OutreachPage from './outreach/page';
import UnknownPostsPage from './outreach/unknown/page';
import RepliesPage from './replies/page';
import SourcesPage from './sources/page';
import AuditPage from './audit/page';
import MemberLinksPage from './profile/links/page';
import SettingsIndex from './settings/page';
import ApiKeysSettingsPage from './settings/api-keys/page';
import IntegrationsSettingsPage from './settings/integrations/page';
import LlmSettingsPage from './settings/llm/page';
import MembersSettingsPage from './settings/members/page';
import OutreachSettingsPage from './settings/outreach/page';
import TopicsSettingsPage from './settings/topics/page';
import WorkspaceSettingsPage from './settings/workspace/page';

vi.mock('server-only', () => ({}));
// The workspace page's delete card navigates home once the workspace is deleted.
vi.mock('next/navigation', async (actual) => ({ ...(await actual<typeof import('next/navigation')>()), useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/data/server-query-client', () => ({ getQueryClient: () => state.client }));
vi.mock('@/data/hub/server-fetcher', async () => {
  const { createFakeFetcher: fake } = await import('@/test/fake-fetcher');
  return { serverFetcher: vi.fn(fake()) };
});
vi.mock('next-intl/server', () => ({ getTranslations: async (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key) }));
const requirePermission = vi.hoisted(() => vi.fn());
vi.mock('@/data/session', () => ({ requirePermission }));
vi.mock('@/providers/hub-events-provider', () => ({ useHubEventsState: () => ({ status: 'live', alerts: [], dismiss: vi.fn() }) }));

const WS = TEST_WORKSPACE_ID;
const props = (query: Record<string, string> = {}) => ({ params: Promise.resolve({ ws: WS }), searchParams: Promise.resolve(query) });
const reads = () => vi.mocked(serverFetcher).mock.calls.map(([path]) => path);

/**
 * Renders what the page returned against a hub that never answers: whatever shows came from the
 * server's prefetch, hydrated under the key the screen reads.
 */
const renderOffline = (page: ReactElement, searchParams = '') => renderWithApp(page, { fetcher: createFakeFetcher('loading'), searchParams });

beforeEach(() => {
  state.client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(serverFetcher).mockClear();
  requirePermission.mockReset().mockResolvedValue({ me: TEST_ME, workspace: TEST_ME.workspaces[0] });
});

describe('the workspace screens on the server', () => {
  it('hands the dashboard every list it reads', async () => {
    renderOffline(await DashboardPage(props()));
    expect(requirePermission).toHaveBeenCalledWith(WS, 'workspace:read');
    expect(screen.getByRole('list', { name: 'Khách vừa bắt được' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' })).toBeTruthy();
    expect(reads().some((path) => path.includes('sort=recent'))).toBe(true);
    expect(screen.queryByText('Đang tải…')).toBeNull();
  });

  it('hands Sources its sources and accounts', async () => {
    renderOffline(await SourcesPage(props()));
    expect(requirePermission).toHaveBeenCalledWith(WS, 'workspace:read');
    const table = screen.getByRole('table', { name: 'Danh sách nguồn' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(SOURCE_LIST.items.length);
  });

  it('hands Accounts its accounts and members, and the agents only to a member who may assign', async () => {
    renderOffline(await AccountsPage(props()));
    expect(requirePermission).toHaveBeenCalledWith(WS, 'workspace:read');
    const table = screen.getByRole('table', { name: 'Danh sách tài khoản' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(ACCOUNT_LIST.items.length);
    expect(reads()).toContain(`/w/${WS}/agents`);

    vi.mocked(serverFetcher).mockClear();
    requirePermission.mockResolvedValue({ me: TEST_ME, workspace: { ...TEST_ME.workspaces[0], permissions: ['workspace:read'] } });
    await AccountsPage(props());
    expect(reads()).toContain(`/w/${WS}/accounts`);
    expect(reads()).not.toContain(`/w/${WS}/agents`);
  });

  it('reads the items of the filters in the URL', async () => {
    renderOffline(await ItemsPage(props({ channel: 'reddit' })), '?channel=reddit');
    expect(requirePermission).toHaveBeenCalledWith(WS, 'workspace:read');
    expect(reads().find((path) => path.includes('/items?'))).toContain('channel=reddit');
    expect(reads()).toContain(`/w/${WS}/sources`);
    const reddit = ITEMS.find((item) => item.channel === 'reddit');
    const other = ITEMS.find((item) => item.channel !== 'reddit' && item.author);
    if (!reddit?.author || !other?.author) throw new Error('items on several channels');
    expect(screen.getAllByText(reddit.author).length).toBeGreaterThan(0);
    expect(screen.queryByText(other.author)).toBeNull();
  });

  it('reads the leads of the filters in the URL, with the picked lead and what its decision needs', async () => {
    const picked = LEADS.find((lead) => lead.status === 'drafted' && lead.draft);
    if (!picked?.draft) throw new Error('a drafted lead');
    const query = `?status=drafted&lead=${picked.id}`;
    renderOffline(await LeadsPage(props({ status: 'drafted', lead: picked.id })), query);
    expect(requirePermission).toHaveBeenCalledWith(WS, 'lead:read');
    expect(reads().some((path) => path.startsWith('/auth/organization/list-members'))).toBe(true);
    expect(reads().some((path) => path.endsWith('/post-accounts'))).toBe(true);

    const list = screen.getByRole('list', { name: 'Danh sách khách tiềm năng' });
    expect(within(list).getAllByRole('button')).toHaveLength(LEADS.filter((lead) => lead.status === 'drafted').length);
    const detail = within(screen.getByRole('complementary', { name: 'Chi tiết khách tiềm năng' }));
    expect((detail.getByRole('textbox', { name: 'Câu trả lời' }) as HTMLTextAreaElement).value).toBe(picked.draft.text);
  });

  it('leaves the posting accounts to a member who may approve', async () => {
    const workspace = { ...TEST_ME.workspaces[0], permissions: ['workspace:read', 'lead:read'] };
    requirePermission.mockResolvedValue({ me: TEST_ME, workspace });
    await LeadsPage(props({ lead: LEADS[0]?.id ?? '' }));
    expect(reads().some((path) => path.endsWith('/post-accounts'))).toBe(false);
  });

  it('hands Outreach its budgets and the attempts of the filters in the URL', async () => {
    renderOffline(await OutreachPage(props({ state: 'failed' })), '?state=failed');
    expect(requirePermission).toHaveBeenCalledWith(WS, 'lead:read');
    expect(reads().find((path) => path.includes('/outreach?'))).toContain('state=failed');
    const budgets = screen.getByRole('table', { name: 'Hạn mức đăng' });
    expect(within(budgets).getAllByRole('row').slice(1)).toHaveLength(OUTREACH_BUDGETS.items.length);
    const history = screen.getByRole('table', { name: 'Lịch sử đăng' });
    expect(within(history).getAllByRole('row').slice(1)).toHaveLength(OUTREACH_POSTS.filter((post) => post.state === 'failed').length);
  });

  it('hands the unknown outcomes page every write waiting for a decision', async () => {
    renderOffline(await UnknownPostsPage(props()));
    expect(requirePermission).toHaveBeenCalledWith(WS, 'lead:read');
    expect(screen.getAllByTestId('unknown-post')).toHaveLength(UNKNOWN_POSTS.items.length);
  });

  it('hands Replies the replies the URL asks for', async () => {
    renderOffline(await RepliesPage(props({ unseen: 'true' })), '?unseen=true');
    expect(requirePermission).toHaveBeenCalledWith(WS, 'lead:read');
    expect(reads().find((path) => path.includes('/replies?'))).toContain('unseen=true');
    const list = screen.getByRole('list', { name: 'Danh sách phản hồi' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(REPLIES.filter((reply) => reply.seenAt === null).length);
  });

  it('reads nothing for a role the page does not open', async () => {
    requirePermission.mockRejectedValue(new Error('NEXT_FORBIDDEN'));
    await expect(LeadsPage(props())).rejects.toThrow('NEXT_FORBIDDEN');
    await expect(ItemsPage(props())).rejects.toThrow('NEXT_FORBIDDEN');
    await expect(OutreachPage(props())).rejects.toThrow('NEXT_FORBIDDEN');
    await expect(RepliesPage(props())).rejects.toThrow('NEXT_FORBIDDEN');
    expect(reads()).toEqual([]);
  });
});

type ServerPage = (input: ReturnType<typeof props>) => Promise<ReactElement>;

/** Each settings page, the permission it is gated on, and a read it must hand over. */
const SETTINGS_PAGES: [name: string, page: ServerPage, permission: string, read: string][] = [
  ['workspace', WorkspaceSettingsPage, 'workspace:read', `/w/${WS}/settings/workspace`],
  ['members', MembersSettingsPage, 'workspace:read', `/w/${WS}/members`],
  ['topics', TopicsSettingsPage, 'lead:read', `/w/${WS}/sources`],
  ['outreach', OutreachSettingsPage, 'lead:read', `/w/${WS}/accounts`],
  ['integrations', IntegrationsSettingsPage, 'secret:manage', `/w/${WS}/integrations/discord`],
  ['API keys', ApiKeysSettingsPage, 'workspace:read', `/w/${WS}/api-keys`],
  ['llm', LlmSettingsPage, 'llm:manage', `/w/${WS}/llm/routing`],
  ['profile links', MemberLinksPage, 'workspace:read', `/w/${WS}/me/links`],
];

describe('the settings, profile and audit pages on the server', () => {
  it('sends /settings to the workspace settings', async () => {
    await expect(SettingsIndex(props())).rejects.toMatchObject({
      digest: expect.stringContaining(`/w/${WS}/settings/workspace`),
    });
  });

  it.each(SETTINGS_PAGES)('gates the %s page and hands over what it shows', async (_name, page, permission, read) => {
    renderOffline(await page(props()));
    expect(requirePermission).toHaveBeenCalledWith(WS, permission);
    expect(reads().some((path) => path.startsWith(read))).toBe(true);
    // Nothing is left waiting on the browser: every section came hydrated.
    expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  it('reads the invitations only for a member who may invite', async () => {
    await MembersSettingsPage(props());
    expect(reads().some((path) => path.includes('invitation'))).toBe(true);

    vi.mocked(serverFetcher).mockClear();
    requirePermission.mockResolvedValue({ me: TEST_ME, workspace: { ...TEST_ME.workspaces[0], permissions: ['workspace:read'] } });
    await MembersSettingsPage(props());
    expect(reads().some((path) => path.includes('invitation'))).toBe(false);
  });

  it('hands the audit log the entries of the action in the URL', async () => {
    renderOffline(await AuditPage(props({ action: 'member.invited' })), '?action=member.invited');
    expect(requirePermission).toHaveBeenCalledWith(WS, 'audit:read');
    expect(reads().find((path) => path.includes('/audit'))).toContain('action=member.invited');
    const table = screen.getByRole('table', { name: 'Nhật ký hoạt động' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(AUDIT_ENTRIES.filter((entry) => entry.action === 'member.invited').length);
  });

  it('reads nothing for a role the page does not open', async () => {
    requirePermission.mockRejectedValue(new Error('NEXT_FORBIDDEN'));
    for (const [, page] of SETTINGS_PAGES) await expect(page(props())).rejects.toThrow('NEXT_FORBIDDEN');
    await expect(AuditPage(props())).rejects.toThrow('NEXT_FORBIDDEN');
    expect(reads()).toEqual([]);
  });
});
