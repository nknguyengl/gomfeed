import { describe, expect, it } from 'vitest';

import { ACCOUNT_LIST } from '@/test/fixtures/accounts';

import { assignmentOf, buildAccountPatch, type EditDraft } from './account-form';
import { readLimitsDraftOf } from './read-limits';

const account = ACCOUNT_LIST.items[0];
if (!account?.assignment || !account.label) throw new Error('an assigned, labelled account');
const unchanged = (): EditDraft => ({ label: account.label ?? '', assignment: assignmentOf(account), limits: readLimitsDraftOf(account.readLimits) });

describe('buildAccountPatch', () => {
  it('has nothing to send when nothing changed', () => {
    expect(buildAccountPatch(account, unchanged())).toEqual({ ok: true, patch: null });
  });

  it('clears a label emptied to spaces and unassigns', () => {
    expect(buildAccountPatch(account, { ...unchanged(), label: '   ', assignment: null })).toEqual({ ok: true, patch: { label: null, assignment: null } });
  });

  it('sends a new profile on the same agent', () => {
    const assigned = assignmentOf(account);
    if (!assigned) throw new Error('an assigned account');
    const assignment = { ...assigned, profile: 'x-ops' };
    expect(buildAccountPatch(account, { ...unchanged(), assignment })).toEqual({ ok: true, patch: { assignment } });
  });

  it('refuses a label past the hub limit and limits it would refuse', () => {
    const draft = { ...unchanged(), label: 'a'.repeat(101), limits: { ...unchanged().limits, dailyRunCap: '2.5' } };
    expect(buildAccountPatch(account, draft)).toEqual({ ok: false, errors: { label: 'tooLong', dailyRunCap: 'wholeNumber' } });
  });
});
