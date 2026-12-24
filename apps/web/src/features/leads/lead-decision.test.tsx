import type { Lead } from '@gomfeed/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { LEADS } from '@/test/fixtures/leads';
import { LEAD_SETTINGS } from '@/test/fixtures/settings';
import { POST_ACCOUNTS, TEAMMATE_NAME } from '@/test/fixtures/members';
import { renderWithApp } from '@/test/render';
import { OWNER_PERMISSIONS, TEST_ME, TEST_WORKSPACE_ID, withPermissions } from '@/test/workspace';

import { useDraftEditor } from './lead-draft-editor';
import { LeadsScreen } from './leads-screen';
import { readLocalDraft, writeLocalDraft } from './local-draft';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const WS = TEST_WORKSPACE_ID;
const MINE = 'Câu trả lời tôi đang gõ.';
const THEIRS = 'Bản của đồng đội, vừa lưu.';

const detail = () => within(screen.getByRole('complementary', { name: 'Chi tiết khách tiềm năng' }));
const editor = () => detail().getByRole('textbox', { name: 'Câu trả lời' }) as HTMLTextAreaElement;
const button = (name: string) => detail().getByRole('button', { name }) as HTMLButtonElement;

function leadBy(author: string): Lead {
  const lead = LEADS.find((l) => l.item.author === author);
  if (!lead) throw new Error(`no lead by ${author}`);
  return lead;
}
/** Drafted, open and held by nobody. */
const FREE = leadBy('u/dev_hunter_demo');
/** Waiting for approval and held by the signed-in member. */
const MY_PENDING = leadBy('Minh Trần');

/** The body of the last write sent to a path ending in `suffix`. */
const bodyOf = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>, suffix: string) => {
  const call = fetcher.mock.calls.findLast(([path, init]) => path.endsWith(suffix) && init?.method !== undefined);
  return JSON.parse(String(call?.[1]?.body));
};

/**
 * A hub where, just before this tab's first draft save lands, something else writes the lead:
 * the save then carries an old version and is refused as the hub would.
 */
function racedHub(lead: Lead, write: 'edit' | 'skip') {
  const fake = createFakeFetcher();
  let raced = false;
  return vi.fn<HubFetcher>(async (path, init) => {
    if (!raced && init?.method === 'PATCH' && path.endsWith('/draft')) {
      raced = true;
      const [suffix, method, body] =
        write === 'edit' ? ['draft', 'PATCH', { version: lead.version, text: THEIRS }] : ['decide', 'POST', { version: lead.version, action: 'skip' }];
      await fake(`/w/${WS}/leads/${lead.id}/${suffix}`, { method, body: JSON.stringify(body) });
    }
    return fake(path, init);
  });
}

async function openWithTyping(fetcher: HubFetcher, lead: Lead) {
  const user = userEvent.setup();
  renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${lead.id}` });
  await waitFor(() => expect(editor().value).toBe(lead.draft?.text));
  await user.clear(editor());
  await user.type(editor(), MINE);
  return user;
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  localStorage.clear();
});

describe('LeadDecision', () => {
  it('saves an edited draft against its version and claims the lead for the editor', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    const user = await openWithTyping(fetcher, FREE);
    expect(detail().getByText(/chưa lưu/)).toBeTruthy();
    expect(readLocalDraft({ userId: TEST_ME.user.id, ws: WS, leadId: FREE.id })).toEqual({ text: MINE, version: FREE.version });

    await user.click(button('Lưu nháp'));
    expect(toast).toHaveBeenCalledWith('Đã lưu bản nháp');
    expect(bodyOf(fetcher, '/draft')).toEqual({ version: FREE.version, text: MINE });
    await detail().findByText('Bạn đang xử lý khách này');
    expect(editor().value).toBe(MINE);
    expect(detail().queryByText(/chưa lưu/)).toBeNull();
    expect(readLocalDraft({ userId: TEST_ME.user.id, ws: WS, leadId: FREE.id })).toBeNull();
  });

  it('marks a draft an assistant edited until a person keeps or changes it', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    let reviewed = false;
    const flag = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(flag);
      if (value === null || typeof value !== 'object') return value;
      const row = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, flag(inner)]));
      return row.id === FREE.id && row.draft ? { ...row, draft: { ...(row.draft as object), needsReview: true } } : row;
    };
    const fetcher = vi.fn<HubFetcher>(async (path, init) => {
      const answer = await base(path, init);
      if (init?.method === 'PATCH') reviewed = true;
      return reviewed ? answer : Response.json(flag(await answer.json()), { status: answer.status });
    });
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${FREE.id}` });
    expect(await screen.findByText('AI đã sửa, cần người xem')).toBeTruthy();
    // Keeping the text as it is counts as the review, so it can be saved unchanged.
    await user.click(button('Đã xem, giữ nguyên nháp'));
    await waitFor(() => expect(screen.queryByText('AI đã sửa, cần người xem')).toBeNull());
    expect(bodyOf(fetcher, '/draft')).toEqual({ version: FREE.version, text: FREE.draft?.text });
    expect(button('Lưu nháp').disabled).toBe(true);
  });

  it('holds the approval of a draft an assistant swaps in until the member says they read it', async () => {
    const user = userEvent.setup();
    const flagged = (text: string, version: number): Lead => ({ ...MY_PENDING, version, draft: { ...MY_PENDING.draft!, text, needsReview: true } });
    function Probe({ lead }: { lead: Lead }) {
      const draft = useDraftEditor(lead, null, true, false);
      return (
        <button type="button" onClick={draft.confirmRead}>
          {`${draft.editor.text}|${draft.replaced}`}
        </button>
      );
    }
    const { rerender } = render(<Probe lead={MY_PENDING} />);
    const shown = () => screen.getByRole('button').textContent;
    expect(shown()).toBe(`${MY_PENDING.draft!.text}|false`);
    // A new version with the same words (a claim, a rule) says nothing new.
    rerender(<Probe lead={flagged(MY_PENDING.draft!.text, MY_PENDING.version + 1)} />);
    expect(shown()).toBe(`${MY_PENDING.draft!.text}|false`);
    rerender(<Probe lead={flagged(THEIRS, MY_PENDING.version + 2)} />);
    expect(shown()).toBe(`${THEIRS}|true`);
    await user.click(screen.getByRole('button'));
    expect(shown()).toBe(`${THEIRS}|false`);
  });

  it('does not read this browser\'s storage in the first render', () => {
    const key = { userId: TEST_ME.user.id, ws: WS, leadId: FREE.id };
    writeLocalDraft(key, { text: MINE, version: FREE.version });
    function Probe() {
      return <output>{useDraftEditor(FREE, key, true, false).editor.text}</output>;
    }
    // The server render runs no effect: what it shows is what the first client render must match.
    expect(renderToString(<Probe />)).toContain(FREE.draft?.text ?? '');
    expect(renderToString(<Probe />)).not.toContain(MINE);
  });

  it('keeps typed text through my own claim without calling it a conflict', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    const user = await openWithTyping(fetcher, FREE);
    await user.click(button('Nhận xử lý'));
    await detail().findByText('Bạn đang xử lý khách này');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(editor().value).toBe(MINE);
    await user.click(button('Lưu nháp'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu bản nháp'));
    expect(bodyOf(fetcher, '/draft')).toEqual({ version: FREE.version + 1, text: MINE });
  });

  it('restores unsaved text left in this browser after the first render', async () => {
    const first = renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${FREE.id}` });
    await waitFor(() => expect(editor().value).toBe(FREE.draft?.text));
    const user = userEvent.setup();
    await user.clear(editor());
    await user.type(editor(), MINE);
    first.unmount();

    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${FREE.id}` });
    await waitFor(() => expect(editor().value).toBe(MINE));
    expect(detail().getByText('Đã khôi phục phần bạn gõ dở trên trình duyệt này.')).toBeTruthy();
    expect(button('Lưu nháp').disabled).toBe(false);
  });

  it('refuses a reply longer than the hub takes', async () => {
    const user = userEvent.setup();
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${FREE.id}` });
    await waitFor(() => expect(editor().value).toBe(FREE.draft?.text));
    await user.click(editor());
    await user.paste('x'.repeat(5001));
    expect(detail().getByText('Câu trả lời dài quá 5000 ký tự.')).toBeTruthy();
    expect(button('Lưu nháp').disabled).toBe(true);
    expect(button('Duyệt').disabled).toBe(true);
  });

  describe('when the lead changed under unsaved text', () => {
    async function refusedSave() {
      const user = await openWithTyping(racedHub(FREE, 'edit'), FREE);
      await user.click(button('Lưu nháp'));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/Có người vừa cập nhật hoặc đang xử lý khách này/)).toBeTruthy();
      return { user, dialog: within(dialog) };
    }

    it('keeps my text over the new version and saves it', async () => {
      const fetcher = racedHub(FREE, 'edit');
      const user = await openWithTyping(fetcher, FREE);
      await user.click(button('Lưu nháp'));
      const dialog = within(await screen.findByRole('alertdialog'));
      await user.click(dialog.getByRole('button', { name: 'Giữ bản của tôi' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(editor().value).toBe(MINE);
      await user.click(button('Lưu nháp'));
      await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu bản nháp'));
      // Resent against the version the teammate's save made, not the one it was typed on.
      expect(bodyOf(fetcher, '/draft')).toEqual({ version: FREE.version + 1, text: MINE });
    });

    it('loads the latest draft and sets my text aside', async () => {
      const { user, dialog } = await refusedSave();
      await user.click(dialog.getByRole('button', { name: 'Tải bản mới nhất' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(editor().value).toBe(THEIRS);
      expect((detail().getByRole('textbox', { name: 'Bản của bạn' }) as HTMLTextAreaElement).value).toBe(MINE);
      await user.click(button('Bỏ bản của tôi'));
      expect(detail().queryByRole('textbox', { name: 'Bản của bạn' })).toBeNull();
    });

    it('discards my text for the latest draft', async () => {
      const { user, dialog } = await refusedSave();
      await user.click(dialog.getByRole('button', { name: 'Bỏ bản của tôi' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(editor().value).toBe(THEIRS);
      expect(detail().queryByRole('textbox', { name: 'Bản của bạn' })).toBeNull();
      expect(readLocalDraft({ userId: TEST_ME.user.id, ws: WS, leadId: FREE.id })).toBeNull();
    });

    it('keeps my text beside a lead that closed meanwhile', async () => {
      const user = await openWithTyping(racedHub(FREE, 'skip'), FREE);
      await user.click(button('Lưu nháp'));
      await detail().findByText('Khách này giờ ở trạng thái Bỏ qua nên bản nháp không đổi được nữa. Phần bạn gõ dở ở dưới nếu cần.');
      expect((detail().getByRole('textbox', { name: 'Phần bạn gõ dở' }) as HTMLTextAreaElement).value).toBe(MINE);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      await user.click(button('Bỏ phần gõ dở'));
      expect(detail().queryByRole('textbox', { name: 'Phần bạn gõ dở' })).toBeNull();
    });
  });

  it('warns in place when a write is refused but the lead did not move', async () => {
    const fake = createFakeFetcher();
    const fetcher = vi.fn<HubFetcher>((path, init) =>
      init?.method === 'PATCH' ? Promise.resolve(Response.json({ error: { code: 'CONFLICT', message: 'Held.' } }, { status: 409 })) : fake(path, init),
    );
    const user = await openWithTyping(fetcher, FREE);
    await user.click(button('Lưu nháp'));
    const text = await detail().findByText(/Có người vừa cập nhật hoặc đang xử lý khách này/);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const alert = text.closest<HTMLElement>('[data-slot="alert"]');
    if (!alert) throw new Error('the warning should be an alert');
    await user.click(within(alert).getByRole('button', { name: 'Đóng' }));
    expect(detail().queryByText(/Có người vừa cập nhật hoặc đang xử lý khách này/)).toBeNull();
    expect(editor().value).toBe(MINE);
  });

  it('approves with the account of the lead channel, sending the edited text', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    const account = POST_ACCOUNTS.items.find((a) => a.platform === MY_PENDING.item.channel);
    if (!account) throw new Error('the workspace should have an account on this channel');
    const user = await openWithTyping(fetcher, MY_PENDING);
    expect(detail().getByRole('combobox', { name: 'Đăng bằng' }).textContent).toContain(account.handle);

    await user.click(button('Duyệt'));
    expect(toast).toHaveBeenCalledWith(`Đã duyệt câu trả lời cho ${MY_PENDING.item.author}`);
    expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'approve', version: MY_PENDING.version, accountId: account.id, text: MINE });
    const approved = (await detail().findByRole('textbox', { name: `Bản nháp trả lời ${MY_PENDING.item.author}` })) as HTMLTextAreaElement;
    expect(approved.readOnly).toBe(true);
    expect(approved.value).toBe(MINE);
    expect(detail().queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(readLocalDraft({ userId: TEST_ME.user.id, ws: WS, leadId: MY_PENDING.id })).toBeNull();
  });

  it('explains an approval the hub refused for the posting budget', async () => {
    const fake = createFakeFetcher();
    const fetcher = vi.fn<HubFetcher>((path, init) =>
      path.endsWith('/decide')
        ? Promise.resolve(Response.json({ error: { code: 'BUDGET_EXHAUSTED', message: 'No slot left.' } }, { status: 429 }))
        : fake(path, init),
    );
    const user = userEvent.setup();
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${MY_PENDING.id}` });
    await waitFor(() => expect(button('Duyệt').disabled).toBe(false));
    await user.click(button('Duyệt'));
    const alert = await detail().findByText(/đã hết lượt đăng trong 24 giờ tới/);
    expect(alert.textContent).not.toMatch(/BUDGET_EXHAUSTED|\(Mã:/);
    expect(alert.textContent).not.toContain('No slot left');
    await user.click(detail().getByRole('button', { name: 'Chi tiết' }));
    expect(detail().getByText('Mã lỗi: BUDGET_EXHAUSTED')).toBeTruthy();
  });

  it('skips a lead with the reason given', async () => {
    const fetcher = vi.fn(createFakeFetcher());
    const user = userEvent.setup();
    renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${FREE.id}` });
    await waitFor(() => expect(button('Bỏ qua').disabled).toBe(false));
    await user.click(button('Bỏ qua'));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Bỏ qua khách này?' }));
    await user.type(dialog.getByRole('textbox', { name: 'Lý do (không bắt buộc)' }), 'Không đúng dịch vụ');
    await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã bỏ qua khách ${FREE.item.author}`));
    expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'skip', version: FREE.version, reason: 'Không đúng dịch vụ' });
  });

  describe('skipping a post that is not a lead', () => {
    const NOT_A_LEAD = 'Không phải khách tiềm năng';
    const EXCLUDES = 'Thêm từ khóa loại trừ (không bắt buộc)';
    const settingsPuts = (fetcher: ReturnType<typeof vi.fn<HubFetcher>>) =>
      fetcher.mock.calls.filter(([path, init]) => path.endsWith('/topics') && init?.method === 'PUT').map(([, init]) => JSON.parse(String(init?.body)));

    async function openSkip(fetcher: HubFetcher, options: { permissions?: readonly string[] } = {}) {
      const user = userEvent.setup();
      renderWithApp(<LeadsScreen ws={WS} />, {
        fetcher,
        searchParams: `?lead=${FREE.id}`,
        ...(options.permissions ? withPermissions(options.permissions) : {}),
      });
      await waitFor(() => expect(button('Bỏ qua').disabled).toBe(false));
      await user.click(button('Bỏ qua'));
      const dialog = within(await screen.findByRole('alertdialog', { name: 'Bỏ qua khách này?' }));
      return { user, dialog };
    }

    it('says so to the hub, with its own toast, and labels the skipped lead', async () => {
      const fetcher = vi.fn(createFakeFetcher());
      const { user, dialog } = await openSkip(fetcher);
      expect(dialog.queryByRole('textbox', { name: EXCLUDES })).toBeNull();
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã ghi nhận: không phải khách'));
      expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'skip', version: FREE.version, kind: 'not_a_lead' });
      expect(await detail().findByText('Không phải khách')).toBeTruthy();
      // No words added, so the settings are not written.
      expect(settingsPuts(fetcher)).toEqual([]);
    });

    it('refuses a single-word exclude keyword, keeps it in the field and says why', async () => {
      const fetcher = vi.fn(createFakeFetcher());
      const { user, dialog } = await openSkip(fetcher);
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      const words = dialog.getByRole('textbox', { name: EXCLUDES }) as HTMLInputElement;
      await user.type(words, 'bán, bên em nhận{Enter}');
      expect(dialog.getByText('bên em nhận')).toBeTruthy();
      expect(dialog.queryByText('bán')).toBeNull();
      expect(words.value).toBe('bán');
      expect(dialog.getByRole('alert').textContent).toContain('ít nhất 2 từ');
      await user.type(words, ' hàng');
      expect(dialog.queryByRole('alert')).toBeNull();
    });

    it('adds the exclude keywords typed beside the post to the saved ones, after the skip', async () => {
      const fetcher = vi.fn(createFakeFetcher());
      const { user, dialog } = await openSkip(fetcher);
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      expect(dialog.getByText(FREE.item.text.slice(0, 20), { exact: false })).toBeTruthy();
      const words = dialog.getByRole('textbox', { name: EXCLUDES });
      await user.type(words, 'bên em nhận{Enter}');
      await user.type(words, 'Tuyển dev{Enter}');
      await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
      await waitFor(() => expect(settingsPuts(fetcher)).toHaveLength(1));
      const [put] = settingsPuts(fetcher);
      // Read fresh, merged without repeats; the link and language are left for the hub to keep.
      expect(put).toEqual({
        industryId: LEAD_SETTINGS.industryId,
        keywords: LEAD_SETTINGS.keywords,
        minScore: LEAD_SETTINGS.minScore,
        staleAfterHours: LEAD_SETTINGS.staleAfterHours,
        serviceProfile: LEAD_SETTINGS.serviceProfile,
        assignmentRules: LEAD_SETTINGS.assignmentRules,
        excludeKeywords: [...LEAD_SETTINGS.excludeKeywords, 'bên em nhận'],
      });
      const order = fetcher.mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path.replace(`/w/${WS}`, '')}`);
      expect(order.indexOf(`POST /leads/${FREE.id}/decide`)).toBeLessThan(order.indexOf('PUT /topics'));
      expect(bodyOf(fetcher, '/decide')).toMatchObject({ kind: 'not_a_lead' });
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('does not offer exclude keywords without lead:configure', async () => {
      const fetcher = vi.fn(createFakeFetcher());
      const { user, dialog } = await openSkip(fetcher, { permissions: OWNER_PERMISSIONS.filter((p) => p !== 'lead:configure') });
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      expect(dialog.queryByRole('textbox', { name: EXCLUDES })).toBeNull();
      await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã ghi nhận: không phải khách'));
      expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'skip', version: FREE.version, kind: 'not_a_lead' });
      expect(settingsPuts(fetcher)).toEqual([]);
    });

    it('keeps the lead skipped and says so apart when the keywords are not saved', async () => {
      const fake = createFakeFetcher();
      const fetcher = vi.fn<HubFetcher>((path, init) =>
        path.endsWith('/topics') && init?.method === 'PUT'
          ? Promise.resolve(Response.json({ error: { code: 'INTERNAL', message: 'down' } }, { status: 500 }))
          : fake(path, init),
      );
      const { user, dialog } = await openSkip(fetcher);
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      await user.type(dialog.getByRole('textbox', { name: EXCLUDES }), 'bên em nhận{Enter}');
      await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'Chưa lưu được từ khóa loại trừ. Khách vẫn đã được bỏ qua.',
          expect.objectContaining({ action: expect.objectContaining({ label: 'Mở cài đặt' }) }),
        ),
      );
      expect(toast).toHaveBeenCalledWith('Đã ghi nhận: không phải khách');
      expect(await detail().findByText('Không phải khách')).toBeTruthy();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('names the words that did not fit when the saved list is full', async () => {
      const fake = createFakeFetcher();
      const full = Array.from({ length: 50 }, (_, i) => `cụm số ${i}`);
      const fetcher = vi.fn<HubFetcher>((path, init) =>
        path.endsWith('/topics') && (init?.method ?? 'GET') === 'GET' ? Promise.resolve(Response.json({ ...LEAD_SETTINGS, excludeKeywords: full })) : fake(path, init),
      );
      const { user, dialog } = await openSkip(fetcher);
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      await user.type(dialog.getByRole('textbox', { name: EXCLUDES }), 'bên em nhận{Enter}');
      await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'Danh sách từ khóa loại trừ đã đủ 50 cụm, chưa thêm được: bên em nhận. Khách vẫn đã được bỏ qua.',
          expect.objectContaining({ action: expect.objectContaining({ label: 'Mở cài đặt' }) }),
        ),
      );
      // Nothing new fits, so the settings are not written.
      expect(settingsPuts(fetcher)).toEqual([]);
    });

    it('still tells of a skip refused for a race, and saves no keyword', async () => {
      const fake = createFakeFetcher();
      const fetcher = vi.fn<HubFetcher>((path, init) =>
        path.endsWith('/decide') ? Promise.resolve(Response.json({ error: { code: 'CONFLICT', message: 'Moved.' } }, { status: 409 })) : fake(path, init),
      );
      const { user, dialog } = await openSkip(fetcher);
      await user.click(dialog.getByRole('checkbox', { name: NOT_A_LEAD }));
      await user.type(dialog.getByRole('textbox', { name: EXCLUDES }), 'bên em nhận{Enter}');
      await user.click(dialog.getByRole('button', { name: 'Bỏ qua khách' }));
      expect(await detail().findByText(/Có người vừa cập nhật hoặc đang xử lý khách này/)).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(settingsPuts(fetcher)).toEqual([]);
      expect(toast).not.toHaveBeenCalled();
    });
  });

  describe('posting by hand', () => {
    /** The fake hub, where the member has no account to post with. */
    const withoutAccounts = () => {
      const fake = createFakeFetcher();
      return vi.fn<HubFetcher>((path, init) => (path.endsWith('/post-accounts') ? Promise.resolve(Response.json({ items: [] })) : fake(path, init)));
    };

    it('without an account: copy the edited draft, open the post, then mark it posted', async () => {
      const fetcher = withoutAccounts();
      const user = await openWithTyping(fetcher, FREE);
      const writeText = vi.spyOn(navigator.clipboard, 'writeText');
      await detail().findByText(/Chép bản nháp, tự đăng lên bài viết rồi đánh dấu đã đăng/);
      expect(detail().queryByRole('button', { name: 'Duyệt' })).toBeNull();
      expect(button('Chép bản nháp').dataset.variant).toBe('default');
      expect(button('Đánh dấu đã đăng').dataset.variant).toBe('outline');
      const open = detail().getByRole('link', { name: 'Mở bài viết' });
      expect(open.getAttribute('href')).toBe(FREE.item.url);
      expect(open.getAttribute('target')).toBe('_blank');
      expect(open.getAttribute('rel')).toBe('noopener noreferrer');

      await user.click(button('Chép bản nháp'));
      expect(writeText).toHaveBeenCalledWith(MINE);
      expect(await navigator.clipboard.readText()).toBe(MINE);
      await waitFor(() => expect(button('Đánh dấu đã đăng').dataset.variant).toBe('default'));
      expect(button('Chép bản nháp').dataset.variant).toBe('outline');
      expect(toast).toHaveBeenCalledWith('Đã chép bản nháp');
      // Typing after copying asks for a fresh copy first.
      await user.type(editor(), '!');
      expect(button('Chép bản nháp').dataset.variant).toBe('default');
      await user.click(button('Chép bản nháp'));
      expect(writeText).toHaveBeenLastCalledWith(`${MINE}!`);

      await user.click(button('Đánh dấu đã đăng'));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã đánh dấu đã đăng trả lời cho ${FREE.item.author}`));
      expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'posted_manually', version: FREE.version, text: `${MINE}!` });
      await detail().findByText('Đăng tay, không theo dõi phản hồi');
      expect(detail().getByText(/^Bạn đánh dấu đã đăng/)).toBeTruthy();
      expect(detail().getByRole('heading', { name: 'Đăng tay', level: 4 })).toBeTruthy();
      expect(detail().queryByRole('button', { name: 'Đánh dấu đã đăng' })).toBeNull();
      writeText.mockRestore();
    });

    it('without an account: the draft as it is is sent with no text', async () => {
      const fetcher = withoutAccounts();
      const user = userEvent.setup();
      renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${MY_PENDING.id}` });
      await waitFor(() => expect(button('Đánh dấu đã đăng').disabled).toBe(false));
      await user.click(button('Đánh dấu đã đăng'));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã đánh dấu đã đăng trả lời cho ${MY_PENDING.item.author}`));
      expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'posted_manually', version: MY_PENDING.version });
    });

    it('with an account: Approve stays the main action and posting by hand sits in a menu', async () => {
      const fetcher = vi.fn(createFakeFetcher());
      const user = await openWithTyping(fetcher, MY_PENDING);
      const writeText = vi.spyOn(navigator.clipboard, 'writeText');
      await waitFor(() => expect(button('Duyệt').dataset.variant).toBe('default'));
      expect(detail().queryByRole('button', { name: 'Chép bản nháp' })).toBeNull();
      expect(detail().queryByRole('button', { name: 'Đánh dấu đã đăng' })).toBeNull();

      await user.click(button('Đăng tay'));
      await user.click(await screen.findByRole('menuitem', { name: 'Chép bản nháp' }));
      expect(writeText).toHaveBeenCalledWith(MINE);

      await user.click(button('Đăng tay'));
      const open = await screen.findByRole('menuitem', { name: 'Mở bài viết' });
      expect(open.getAttribute('href')).toBe(MY_PENDING.item.url);
      expect(open.getAttribute('rel')).toBe('noopener noreferrer');
      await user.click(await screen.findByRole('menuitem', { name: 'Đánh dấu đã đăng' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã đánh dấu đã đăng trả lời cho ${MY_PENDING.item.author}`));
      expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'posted_manually', version: MY_PENDING.version, text: MINE });
      await detail().findByText('Đăng tay, không theo dõi phản hồi');
      writeText.mockRestore();
    });

    it('on a channel Gomfeed only reads: no account, no approval, only posting by hand', async () => {
      // The free lead, as if it were found on TikTok: every lead the hub returns carries that channel.
      const fake = createFakeFetcher();
      const onTiktok = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(onTiktok);
        if (value === null || typeof value !== 'object') return value;
        const entries = Object.entries(value).map(([key, inner]) => [key, onTiktok(inner)]);
        const object = Object.fromEntries(entries) as Record<string, unknown>;
        return object.id === FREE.item.id && 'channel' in object ? { ...object, channel: 'tiktok' } : object;
      };
      const fetcher = vi.fn<HubFetcher>(async (path, init) => {
        const response = await fake(path, init);
        if (!path.includes('/leads') || !response.ok) return response;
        return Response.json(onTiktok(await response.json()), { status: response.status });
      });
      const user = userEvent.setup();
      renderWithApp(<LeadsScreen ws={WS} />, { fetcher, searchParams: `?lead=${FREE.id}` });
      await detail().findByText(/Gomfeed không đăng lên TikTok/);
      expect(detail().queryByRole('button', { name: 'Duyệt' })).toBeNull();
      expect(detail().queryByRole('button', { name: 'Đăng tay' })).toBeNull();
      expect(detail().getByRole('link', { name: 'Mở bài viết' }).getAttribute('href')).toBe(FREE.item.url);
      expect(fetcher.mock.calls.some(([path]) => path.endsWith('/post-accounts'))).toBe(false);

      await user.click(button('Đánh dấu đã đăng'));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(`Đã đánh dấu đã đăng trả lời cho ${FREE.item.author}`));
      expect(bodyOf(fetcher, '/decide')).toEqual({ action: 'posted_manually', version: FREE.version });
    });

    it('says so when the clipboard refuses', async () => {
      const user = await openWithTyping(withoutAccounts(), FREE);
      const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
      await user.click(await detail().findByRole('button', { name: 'Chép bản nháp' }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Không chép được: hãy chọn bản nháp và chép tay.'));
      expect(button('Chép bản nháp').dataset.variant).toBe('default');
      writeText.mockRestore();
    });
  });

  it('offers only approving again on a failed post', async () => {
    const failed = LEADS.find((l) => l.status === 'failed');
    if (!failed) throw new Error('a failed lead fixture');
    renderWithApp(<LeadsScreen ws={WS} />, { searchParams: `?lead=${failed.id}` });
    await detail().findByText('Lần đăng trước thất bại. Duyệt lại để xếp một lượt đăng mới với cùng bản nháp.');
    expect(button('Duyệt lại')).toBeTruthy();
    expect(editor().readOnly).toBe(true);
    expect(detail().queryByRole('button', { name: 'Lưu nháp' })).toBeNull();
    expect(detail().queryByRole('button', { name: 'Bỏ qua' })).toBeNull();
  });

  it('shows the draft read-only to a member who may neither edit nor approve', async () => {
    renderWithApp(<LeadsScreen ws={WS} />, { ...withPermissions(['workspace:read', 'lead:read']), searchParams: `?lead=${MY_PENDING.id}` });
    const draft = (await detail().findByRole('textbox', { name: `Bản nháp trả lời ${MY_PENDING.item.author}` })) as HTMLTextAreaElement;
    expect(draft.readOnly).toBe(true);
    expect(detail().queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(detail().queryByRole('button', { name: 'Lưu nháp' })).toBeNull();
  });

  it('leaves a lead a teammate holds to them', async () => {
    const held = LEADS.find((l) => l.status === 'pending_approval' && l.assignee !== null && l.assignee !== MY_PENDING.assignee);
    if (!held) throw new Error('a lead a teammate holds');
    const member = OWNER_PERMISSIONS.filter((p) => p !== 'lead:configure');
    renderWithApp(<LeadsScreen ws={WS} />, { ...withPermissions(member), searchParams: `?lead=${held.id}` });
    await detail().findByText(`${TEAMMATE_NAME} đang xử lý khách này: chỉ họ hoặc quản trị viên được sửa và duyệt.`);
    expect(editor().readOnly).toBe(true);
    expect(button('Duyệt').disabled).toBe(true);
    expect(button('Bỏ qua').disabled).toBe(true);
  });
});
