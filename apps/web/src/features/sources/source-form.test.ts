import { Source } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { HubError } from '@/data/hub/errors';
import { ACCOUNT_ID, ACCOUNT_LIST } from '@/test/fixtures/accounts';

import { actionsOf, backendsOf, buildSourcePatch, draftFor, editValuesOf, memberActionsOf, paramsOf, runRefusal, type SourceDraft, validateDraft } from './source-form';

const ACCOUNTS = ACCOUNT_LIST.items;
const X_ACCOUNT = ACCOUNT_ID.xOps;

const source = (overrides: Partial<Source> = {}): Source =>
  Source.parse({
    id: '0193a000-0000-7000-8000-000000000a01',
    channel: 'x',
    action: 'feed',
    params: { type: 'for-you' },
    backend: 'account',
    socialAccountId: X_ACCOUNT,
    everyMinutes: 60,
    maxItems: 20,
    enabled: true,
    label: null,
    nextRunAt: null,
    failCount: 0,
    emptyCount: 0,
    lastRun: null,
    itemCount: 0,
    createdAt: '2026-11-20T08:00:00.000Z',
    ...overrides,
  });

describe('catalog-driven fields', () => {
  it('lists the actions of a channel and the backends and params of an action', () => {
    expect(actionsOf('threads')).toEqual(['search', 'user', 'feed']);
    expect(actionsOf('youtube')).toEqual(['channel', 'search']);
    expect(memberActionsOf('youtube')).toEqual([]);
    expect(memberActionsOf('forum')).toEqual([]);
    expect(memberActionsOf('threads')).toEqual(['search', 'user', 'feed']);
    // TikTok is searched by the member's own agent, with their TikTok account.
    expect(memberActionsOf('tiktok')).toEqual(['search']);
    expect(backendsOf('tiktok', 'search')).toEqual(['account']);
    expect(backendsOf('facebook', 'group')).toEqual(['public', 'account']);
    expect(paramsOf('threads', 'search').map((p) => p.name)).toEqual(['q', 'type']);
    expect(paramsOf('instagram', 'explore')).toEqual([]);
  });

  it('knows nothing of an action outside the catalog, even an inherited property name', () => {
    expect(backendsOf('x', 'toString')).toEqual([]);
    expect(paramsOf('x', 'nope')).toEqual([]);
  });

  it('starts a draft at the first action and backend with enum defaults filled', () => {
    expect(draftFor('threads')).toMatchObject({ action: 'search', backend: 'public', params: { q: '', type: 'recent' }, socialAccountId: '' });
    expect(draftFor('x', 'feed').params).toEqual({ type: 'for-you' });
  });

  it('keeps the schedule fields but resets params when the action changes', () => {
    const d = draftFor('threads', 'user', { everyMinutes: '30', maxItems: '5', label: 'Mine' });
    expect(d).toMatchObject({ action: 'user', params: { user: '' }, everyMinutes: '30', maxItems: '5', label: 'Mine' });
  });

  it('falls back to the first action when asked for one the channel lacks', () => {
    expect(draftFor('reddit', 'group').action).toBe('subreddit');
  });
});

describe('validateDraft', () => {
  const valid = (patch: Partial<SourceDraft>, base = draftFor('threads')): SourceDraft => ({ ...base, ...patch });

  it('builds the create input of a public source without an account', () => {
    expect(validateDraft(valid({ params: { q: '  ai agents ', type: 'top' }, label: ' ' }), ACCOUNTS)).toEqual({
      ok: true,
      input: { channel: 'threads', action: 'search', params: { q: 'ai agents', type: 'top' }, backend: 'public', everyMinutes: 120, maxItems: 20 },
    });
  });

  it('requires the required params and the enum options', () => {
    expect(validateDraft(valid({ params: { q: ' ', type: 'oldest' } }), ACCOUNTS)).toEqual({
      ok: false,
      errors: { 'param.q': { key: 'required' }, 'param.type': { key: 'oneOf', options: ['recent', 'top'] } },
    });
  });

  it('requires an account of the same platform for a source read with an account', () => {
    const base = draftFor('x', 'feed');
    expect(validateDraft(base, ACCOUNTS)).toEqual({ ok: false, errors: { socialAccountId: { key: 'chooseAccount' } } });
    // A facebook account cannot read x.
    expect(validateDraft({ ...base, socialAccountId: ACCOUNT_ID.facebookSales }, ACCOUNTS).ok).toBe(false);
    const ok = validateDraft({ ...base, socialAccountId: X_ACCOUNT }, ACCOUNTS);
    expect(ok.ok && ok.input).toMatchObject({ backend: 'account', socialAccountId: X_ACCOUNT, params: { type: 'for-you' } });
  });

  it('refuses a TikTok keyword the agent would refuse: over 100 characters, or with a control character', () => {
    const tiktok = draftFor('tiktok', 'search');
    const errorsOf = (q: string) => {
      const result = validateDraft({ ...tiktok, params: { q } }, ACCOUNTS);
      return result.ok ? {} : result.errors;
    };
    expect(errorsOf('x'.repeat(101))['param.q']).toEqual({ key: 'tooLong', values: { n: 100 } });
    expect(errorsOf('sơn\tnhà')['param.q']).toEqual({ key: 'invalid' });
    expect(errorsOf('x'.repeat(100))['param.q']).toBeUndefined();
  });

  it('keeps only the group part of a pasted Facebook group link', () => {
    const group = draftFor('facebook', 'group');
    const result = validateDraft({ ...group, params: { group: 'https://www.facebook.com/groups/hoichushop/?ref=share' } }, ACCOUNTS);
    expect(result.ok && result.input.params).toEqual({ group: 'hoichushop' });
    const plain = validateDraft({ ...group, params: { group: ' hoichushop ' } }, ACCOUNTS);
    expect(plain.ok && plain.input.params).toEqual({ group: 'hoichushop' });
  });

  it('refuses a backend the action does not offer', () => {
    const result = validateDraft({ ...draftFor('x', 'feed'), backend: 'public' }, ACCOUNTS);
    expect(result.ok === false && result.errors.backend).toEqual({ key: 'invalid' });
  });

  it('checks the schedule numbers and the label length', () => {
    expect(validateDraft(valid({ params: { q: 'ai', type: 'recent' }, everyMinutes: '4', maxItems: '1.5', label: 'x'.repeat(101) }), ACCOUNTS)).toEqual({
      ok: false,
      errors: { everyMinutes: { key: 'atLeast', values: { n: 5 } }, maxItems: { key: 'wholeNumber' }, label: { key: 'tooLong', values: { n: 100 } } },
    });
    expect(validateDraft(valid({ params: { q: 'ai' }, everyMinutes: '10081' }), ACCOUNTS)).toEqual({
      ok: false,
      errors: { everyMinutes: { key: 'atMost', values: { n: 10080 } } },
    });
  });
});

describe('buildSourcePatch', () => {
  it('is null when nothing changed', () => {
    const s = source();
    expect(buildSourcePatch(s, editValuesOf(s), ACCOUNTS)).toEqual({ ok: true, patch: null });
  });

  it('carries only the changed fields; an emptied label becomes null', () => {
    const s = source({ label: 'Timeline' });
    expect(buildSourcePatch(s, { ...editValuesOf(s), everyMinutes: '90', label: '  ' }, ACCOUNTS)).toEqual({ ok: true, patch: { everyMinutes: 90, label: null } });
  });

  it('refuses an account of another platform', () => {
    const s = source();
    expect(buildSourcePatch(s, { ...editValuesOf(s), socialAccountId: ACCOUNT_ID.facebookSales }, ACCOUNTS)).toEqual({
      ok: false,
      errors: { socialAccountId: { key: 'chooseAccount' } },
    });
  });
});

describe('runRefusal', () => {
  it('names the account guard refusals of Run now, and nothing else', () => {
    expect(runRefusal(new HubError(409, 'CHECKPOINT', 'locked until 12:00'))).toBe('CHECKPOINT');
    expect(runRefusal(new HubError(409, 'RATE_LIMITED', '30 reads today'))).toBe('RATE_LIMITED');
    expect(runRefusal(new HubError(409, 'BAD_INPUT', 'x'))).toBeNull();
  });
});
