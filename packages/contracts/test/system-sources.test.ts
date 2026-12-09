import { describe, expect, it } from 'vitest';
import { AddIndustrySourceBody, SystemSourceSummary } from '../src/index.ts';

const reason = { reason: 'catalog review' };

describe('the system reads of a workspace', () => {
  it('sums them up by kind, with no name or parameter of a source', () => {
    const summary = {
      industry: { nameVi: 'Nội thất', nameEn: 'Interior design' },
      kinds: [{ channel: 'facebook', action: 'group', count: 4, ready: 3 }],
      lastDeliveredAt: '2026-12-07T10:00:00.000Z',
    };
    expect(SystemSourceSummary.parse(summary)).toEqual(summary);
    expect(SystemSourceSummary.safeParse({ ...summary, kinds: [{ ...summary.kinds[0], params: { group: 'x' } }] }).success).toBe(false);
    expect(SystemSourceSummary.safeParse({ ...summary, sources: [] }).success).toBe(false);
    expect(SystemSourceSummary.parse({ industry: null, kinds: [], lastDeliveredAt: null }).industry).toBeNull();
  });
});

describe('a new catalog source', () => {
  it('takes no tier and no backend: every workspace of the industry gets it, read without an account', () => {
    const spec = { channel: 'facebook', action: 'group', params: { group: 'x' }, ...reason };
    expect(AddIndustrySourceBody.parse(spec)).toEqual(spec);
    expect(AddIndustrySourceBody.safeParse({ ...spec, tier: 'paid' }).success).toBe(false);
    expect(AddIndustrySourceBody.safeParse({ ...spec, backend: 'account' }).success).toBe(false);
  });
});
