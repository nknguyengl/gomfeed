import { describe, expect, it } from 'vitest';

import { canClaim, holderOf } from './lead-holder';

describe('holderOf', () => {
  it("tells the member their own leads from everyone else's", () => {
    expect(holderOf({ assignee: 'm-1' as never }, 'm-1')).toBe('me');
    expect(holderOf({ assignee: 'm-2' as never }, 'm-1')).toBe('other');
    expect(holderOf({ assignee: null }, 'm-1')).toBe('none');
  });

  it('never reads a lead as mine when the member is unknown', () => {
    expect(holderOf({ assignee: null }, null)).toBe('none');
    expect(holderOf({ assignee: 'm-2' as never }, null)).toBe('other');
  });
});

describe('canClaim', () => {
  it('lets an open lead nobody holds be claimed', () => {
    expect(canClaim({ status: 'drafted', assignee: null })).toBe(true);
    expect(canClaim({ status: 'drafted', assignee: 'm-1' as never })).toBe(false);
    expect(canClaim({ status: 'posted', assignee: null })).toBe(false);
  });
});
