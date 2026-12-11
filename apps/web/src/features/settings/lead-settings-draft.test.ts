import { DEFAULT_LEAD_SETTINGS, DEFAULT_SERVICE_PROFILE, LeadSettings } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { leadSettingsDraftOf, parseLeadSettings, sameLeadSettingsDraft, splitList } from './lead-settings-draft';

const SOURCE = '0193a000-0000-7000-8000-000000000a01';
const GONE_SOURCE = '0193a000-0000-7000-8000-000000000a09';
const MEMBER = '0193a000-0000-7000-8000-0000000000d2';

const saved = LeadSettings.parse({
  ...DEFAULT_LEAD_SETTINGS,
  industryId: '0193a000-0000-7000-8000-000000000e01',
  keywords: ['làm app', 'thiết kế web'],
  excludeKeywords: ['tuyển dev'],
  serviceProfile: DEFAULT_SERVICE_PROFILE,
  assignmentRules: [{ sourceId: SOURCE, memberId: MEMBER }],
  industry: null,
  siteUrl: null,
  updatedAt: null,
});

describe('parseLeadSettings', () => {
  it('round-trips the saved settings', () => {
    expect(parseLeadSettings(leadSettingsDraftOf(saved), new Set([SOURCE]))).toEqual({
      ok: true,
      value: {
        industryId: '0193a000-0000-7000-8000-000000000e01',
        keywords: ['làm app', 'thiết kế web'],
        excludeKeywords: ['tuyển dev'],
        minScore: 0.6,
        staleAfterHours: 72,
        language: 'vi',
        serviceProfile: DEFAULT_SERVICE_PROFILE,
        assignmentRules: [{ sourceId: SOURCE, memberId: MEMBER }],
      },
    });
  });

  it('trims the tags, drops repeats, pool rules and rules of deleted sources', () => {
    const draft = { ...leadSettingsDraftOf(saved), keywords: ['app', ' web', '', 'web '], minScore: '75', rules: { [SOURCE]: '', [GONE_SOURCE]: MEMBER } };
    const parsed = parseLeadSettings(draft, new Set([SOURCE]));
    if (!parsed.ok) throw new Error('expected a valid draft');
    expect(parsed.value.keywords).toEqual(['app', 'web']);
    expect(parsed.value.minScore).toBe(0.75);
    expect(parsed.value.assignmentRules).toEqual([]);
  });

  it('refuses a score outside 0–100 percent and a bad number of hours', () => {
    const draft = { ...leadSettingsDraftOf(saved), minScore: '120', staleAfterHours: '1.5' };
    expect(parseLeadSettings(draft, new Set())).toEqual({
      ok: false,
      errors: { minScore: { code: 'scoreRange' }, staleAfterHours: { code: 'hoursRange' } },
    });
  });

  it('saves the served area with the service profile, and refuses one too long', () => {
    const parsed = parseLeadSettings({ ...leadSettingsDraftOf(saved), area: ' Úc, Singapore ' }, new Set());
    expect(parsed).toMatchObject({ ok: true, value: { serviceProfile: { area: 'Úc, Singapore' } } });
    expect(parseLeadSettings({ ...leadSettingsDraftOf(saved), area: 'x'.repeat(121) }, new Set())).toMatchObject({ ok: false, errors: { area: { code: 'schema' } } });
  });

  it('always sends the exclude keywords, trimmed and without repeats, even when none are left', () => {
    const draft = { ...leadSettingsDraftOf(saved), excludeKeywords: [' bên em nhận', 'bên em nhận ', 'tuyển dev'] };
    expect(parseLeadSettings(draft, new Set())).toMatchObject({ ok: true, value: { excludeKeywords: ['bên em nhận', 'tuyển dev'] } });
    expect(parseLeadSettings({ ...draft, excludeKeywords: [] }, new Set())).toMatchObject({ ok: true, value: { excludeKeywords: [] } });
  });

  it('points at the exclude keyword the hub schema refuses', () => {
    const short = parseLeadSettings({ ...leadSettingsDraftOf(saved), excludeKeywords: ['tuyển dev', 'x', 'y'] }, new Set());
    expect(short).toMatchObject({ ok: false, errors: { excludeKeywords: { code: 'entry', entry: 'keyword', index: 1 } } });
    expect(short.ok ? null : short.errors.keywords).toBeUndefined();
  });

  it('keeps a workspace without an industry valid', () => {
    expect(parseLeadSettings({ ...leadSettingsDraftOf(saved), industryId: null }, new Set([SOURCE]))).toMatchObject({ ok: true, value: { industryId: null } });
  });

  it('points at the keyword or the field the hub schema refuses', () => {
    const short = parseLeadSettings({ ...leadSettingsDraftOf(saved), keywords: ['ok', 'x'] }, new Set());
    expect(short).toMatchObject({ ok: false, errors: { keywords: { code: 'entry', entry: 'keyword', index: 1 } } });
    const noTone = parseLeadSettings({ ...leadSettingsDraftOf(saved), services: [' '], tone: '' }, new Set());
    // No services is fine: the industry profile says what the workspace sells.
    expect(noTone).toEqual({ ok: false, errors: { tone: { code: 'schema', message: expect.any(String) } } });
  });
});

describe('splitList', () => {
  it('trims, drops blanks and repeats, keeps order', () => {
    expect(splitList(' a \n\nb\na')).toEqual(['a', 'b']);
  });
});

describe('sameLeadSettingsDraft', () => {
  it('ignores a rule set back to the pool, and sees any other edit', () => {
    const draft = leadSettingsDraftOf(saved);
    expect(sameLeadSettingsDraft(draft, { ...draft, rules: { ...draft.rules, [GONE_SOURCE]: '' } })).toBe(true);
    expect(sameLeadSettingsDraft(draft, { ...draft, industryId: null })).toBe(false);
    expect(sameLeadSettingsDraft(draft, { ...draft, minScore: '90' })).toBe(false);
    expect(sameLeadSettingsDraft(draft, { ...draft, excludeKeywords: [...draft.excludeKeywords, 'bên em nhận'] })).toBe(false);
    expect(sameLeadSettingsDraft(draft, { ...draft, excludeKeywords: [] })).toBe(false);
    expect(sameLeadSettingsDraft(draft, { ...draft, rules: { [SOURCE]: '' } })).toBe(false);
  });
});
