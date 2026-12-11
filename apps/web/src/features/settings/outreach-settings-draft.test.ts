import { OutreachSettings } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { ACCOUNT_ID, ACCOUNT_LIST } from '@/test/fixtures/accounts';

import { outreachSettingsDraftOf, parseOutreachSettings, sameOutreachSettingsDraft } from './outreach-settings-draft';

const GONE = '0193a000-0000-7000-8000-0000000000c9';
const ACCOUNTS = ACCOUNT_LIST.items;

const settings = OutreachSettings.parse({
  activeHours: [8, 22],
  autoPost: { enabled: false, threshold: 0.85, accounts: [ACCOUNT_ID.xOps, GONE] },
  tosAcceptedBy: null,
  tosAcceptedAt: null,
  updatedAt: null,
});

describe('outreach settings draft', () => {
  it('picks the saved accounts by platform and drops accounts that no longer exist', () => {
    expect(outreachSettingsDraftOf(settings, ACCOUNTS)).toEqual({ start: 8, end: 22, autoPost: false, threshold: '85', accounts: { x: ACCOUNT_ID.xOps }, acceptTos: false });
  });

  it('refuses to turn auto-post on before the risk is accepted', () => {
    const draft = { ...outreachSettingsDraftOf(settings, ACCOUNTS), autoPost: true };
    expect(parseOutreachSettings(draft, false)).toEqual({ ok: false, errors: { autoPost: { code: 'tosRequired' } } });
  });

  it('sends acceptTos once with the first enabling, and not after the risk was accepted', () => {
    const draft = { ...outreachSettingsDraftOf(settings, ACCOUNTS), autoPost: true, acceptTos: true, accounts: { facebook: ACCOUNT_ID.facebookSales, x: ACCOUNT_ID.xOps } };
    expect(parseOutreachSettings(draft, false)).toEqual({
      ok: true,
      value: { activeHours: [8, 22], autoPost: { enabled: true, threshold: 0.85, accounts: [ACCOUNT_ID.facebookSales, ACCOUNT_ID.xOps] }, acceptTos: true },
    });
    const later = parseOutreachSettings({ ...draft, acceptTos: false }, true);
    expect(later.ok && 'acceptTos' in later.value).toBe(false);
  });

  it('flags equal hours and a threshold outside 0–100 percent', () => {
    const draft = { ...outreachSettingsDraftOf(settings, ACCOUNTS), start: 9, end: 9, threshold: '120' };
    expect(parseOutreachSettings(draft, true)).toEqual({ ok: false, errors: { activeHours: { code: 'sameHours' }, threshold: { code: 'thresholdRange' } } });
  });
});

describe('sameOutreachSettingsDraft', () => {
  it('counts an account set to none as unpicked, and sees any other edit', () => {
    const draft = outreachSettingsDraftOf(settings, ACCOUNTS);
    expect(sameOutreachSettingsDraft(draft, { ...draft, accounts: { ...draft.accounts, facebook: '' } })).toBe(true);
    expect(sameOutreachSettingsDraft(draft, { ...draft, end: 23 })).toBe(false);
    expect(sameOutreachSettingsDraft(draft, { ...draft, accounts: {} })).toBe(false);
  });
});
