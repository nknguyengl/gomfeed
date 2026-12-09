import { IndustrySuggestion } from '@gomfeed/contracts';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeFetcher } from '@/test/fake-fetcher';
import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

import {
  clearOnboardingDraft,
  NEW_WORKSPACE_DRAFT,
  ONBOARDING_DRAFT_VERSION,
  onboardingDraftStorageKey,
  readOnboardingDraft,
  type ResultDraft,
  writeOnboardingDraft,
} from './onboarding-draft-storage';

const KEY = { userId: TEST_ME.user.id, ws: TEST_WORKSPACE_ID };
/** A wizard in a workspace: nothing to create. */
const IN_WORKSPACE = { workspace: null, workspaceId: null };
const INPUT = { text: 'Xưởng in thiệp cưới ở Tân Bình', extra: '', buyerWords: 'cần in thiệp gấp', notBuyers: 'xưởng in khác đăng quảng cáo' };

let draft: ResultDraft;

beforeAll(async () => {
  // The suggestion the fake hub ends its research stream with.
  const res = await createFakeFetcher()(`/w/${KEY.ws}/industries/suggest/stream`, { method: 'POST', body: JSON.stringify({ url: 'xuongapp.example.com' }) });
  const last = (await res.text()).trim().split('\n\n').at(-1)!;
  const { suggestion } = JSON.parse(last.slice('data: '.length)) as { suggestion: unknown };
  const parsed = IndustrySuggestion.parse(suggestion);
  draft = { suggestion: parsed, company: parsed.company, keywords: ['làm app'], excludeKeywords: ['tuyển thợ in'] };
});

beforeEach(() => sessionStorage.clear());

describe('onboarding draft storage', () => {
  it('reads back what was written', () => {
    writeOnboardingDraft(KEY, { view: 'sources', input: INPUT, draft, ...IN_WORKSPACE });
    const back = readOnboardingDraft(KEY);
    expect(back?.view).toBe('sources');
    expect(back?.input).toEqual(INPUT);
    expect(back?.draft?.keywords).toEqual(['làm app']);
    expect(back?.draft?.excludeKeywords).toEqual(['tuyển thợ in']);
  });

  it('reads a draft stored before the questions about clients and the exclude keywords, as unanswered and empty', () => {
    const { excludeKeywords: _e, ...older } = draft;
    sessionStorage.setItem(
      onboardingDraftStorageKey(KEY),
      JSON.stringify({ version: ONBOARDING_DRAFT_VERSION, view: 'sources', input: { text: INPUT.text, extra: '' }, draft: older }),
    );
    const back = readOnboardingDraft(KEY);
    expect(back?.view).toBe('sources');
    expect(back?.input).toEqual({ text: INPUT.text, extra: '', buyerWords: '', notBuyers: '' });
    expect(back?.draft?.excludeKeywords).toEqual([]);
    expect(back?.draft?.keywords).toEqual(['làm app']);
  });

  it('keeps the draft per user and workspace', () => {
    writeOnboardingDraft(KEY, { view: 'what', input: INPUT, draft: null, ...IN_WORKSPACE });
    expect(readOnboardingDraft({ ...KEY, ws: 'other' })).toBeNull();
    expect(readOnboardingDraft({ ...KEY, userId: 'someone-else' })).toBeNull();
  });

  it('never reopens the research: the profile when there is a result, the input otherwise', () => {
    writeOnboardingDraft(KEY, { view: 'research', input: INPUT, draft: null, ...IN_WORKSPACE });
    expect(readOnboardingDraft(KEY)).toMatchObject({ view: 'what', input: INPUT, draft: null, ...IN_WORKSPACE });
    writeOnboardingDraft(KEY, { view: 'research', input: INPUT, draft, ...IN_WORKSPACE });
    expect(readOnboardingDraft(KEY)?.view).toBe('confirm');
  });

  it('opens the input when a later step has no result to show', () => {
    writeOnboardingDraft(KEY, { view: 'confirm', input: INPUT, draft: null, ...IN_WORKSPACE });
    expect(readOnboardingDraft(KEY)?.view).toBe('what');
  });

  it('ignores a corrupt draft, one of another version, and one of another shape', () => {
    const raw = onboardingDraftStorageKey(KEY);
    sessionStorage.setItem(raw, '{not json');
    expect(readOnboardingDraft(KEY)).toBeNull();
    sessionStorage.setItem(raw, JSON.stringify({ version: ONBOARDING_DRAFT_VERSION + 1, view: 'what', input: INPUT, draft: null, ...IN_WORKSPACE }));
    expect(readOnboardingDraft(KEY)).toBeNull();
    sessionStorage.setItem(raw, JSON.stringify({ version: ONBOARDING_DRAFT_VERSION, view: 'run', input: INPUT, draft: null, ...IN_WORKSPACE }));
    expect(readOnboardingDraft(KEY)).toBeNull();
  });

  it('ignores a draft from when the sources step had switches, rather than misreading it', () => {
    sessionStorage.setItem(onboardingDraftStorageKey(KEY), JSON.stringify({ version: 1, view: 'sources', input: INPUT, draft: { ...draft, checked: ['threads|search|[]'] } }));
    expect(readOnboardingDraft(KEY)).toBeNull();
  });

  it('clears the draft of one workspace only', () => {
    const other = { ...KEY, ws: 'other' };
    writeOnboardingDraft(KEY, { view: 'what', input: INPUT, draft: null, ...IN_WORKSPACE });
    writeOnboardingDraft(other, { view: 'what', input: INPUT, draft: null, ...IN_WORKSPACE });
    sessionStorage.setItem('unrelated', 'kept');
    clearOnboardingDraft(KEY);
    expect(readOnboardingDraft(KEY)).toBeNull();
    expect(readOnboardingDraft(other)).not.toBeNull();
    expect(sessionStorage.getItem('unrelated')).toBe('kept');
  });

  it('keeps the new workspace and the one a save created, under the key of the wizard before any workspace', () => {
    const key = { ...KEY, ws: NEW_WORKSPACE_DRAFT };
    const workspace = { name: 'Acme', timezone: 'Asia/Ho_Chi_Minh' };
    writeOnboardingDraft(key, { view: 'name', input: INPUT, draft: null, workspace: null, workspaceId: null });
    expect(readOnboardingDraft(key)?.view).toBe('name');
    writeOnboardingDraft(key, { view: 'sources', input: INPUT, draft, workspace, workspaceId: TEST_WORKSPACE_ID });
    expect(readOnboardingDraft(key)).toMatchObject({ view: 'sources', workspace, workspaceId: TEST_WORKSPACE_ID });
    expect(readOnboardingDraft(KEY)).toBeNull();
  });

  it('carries on without storage', () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(() => writeOnboardingDraft(KEY, { view: 'what', input: INPUT, draft: null, ...IN_WORKSPACE })).not.toThrow();
    blocked.mockRestore();
    expect(readOnboardingDraft(KEY)).toBeNull();
  });
});
