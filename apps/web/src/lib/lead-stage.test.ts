import { LEAD_STATUSES } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { LEAD_STAGES, STAGE_STATUSES, stageOfStatus, statusesOfStage } from './lead-stage';

describe('lead stages', () => {
  it('put every lead status in exactly one group', () => {
    const grouped = Object.values(STAGE_STATUSES).flat();
    expect(grouped).toHaveLength(LEAD_STATUSES.length);
    expect(new Set(grouped)).toEqual(new Set(LEAD_STATUSES));
  });

  it('have a group for every stage but all', () => {
    expect(Object.keys(STAGE_STATUSES).sort()).toEqual(LEAD_STAGES.filter((s) => s !== 'all').sort());
  });

  it('read all as every status', () => {
    expect(statusesOfStage('all')).toEqual(LEAD_STATUSES);
    expect(statusesOfStage('pending')).toEqual(['pending_approval']);
  });

  it('find the group of a status', () => {
    expect(stageOfStatus('drafted')).toBe('review');
    expect(stageOfStatus('verified')).toBe('posted');
    expect(stageOfStatus('stale')).toBe('closed');
  });
});
