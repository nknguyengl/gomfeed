import { describe, expect, it } from 'vitest';
import { draftOf, draftReporter, type SuggestProgress } from '../../src/modules/leads/app/suggest-progress.ts';

describe('draftOf', () => {
  it('is null before the business card starts', () => {
    expect(draftOf(undefined)).toBeNull();
    expect(draftOf({})).toBeNull();
    expect(draftOf({ company: 'x' })).toBeNull();
  });

  it('keeps the card fields written so far, cut to the contract, and drops blank list entries', () => {
    expect(draftOf({ company: { name: ` ${'n'.repeat(200)}`, services: ['Gội đầu', '', 3, ' '] } })).toEqual({
      type: 'draft',
      stage: 'company',
      company: { name: 'n'.repeat(120), services: ['Gội đầu'] },
    });
  });

  it('names the stage from the fields after the card', () => {
    expect(draftOf({ company: {}, matchId: null })?.stage).toBe('industry');
    expect(draftOf({ company: {}, proposal: {} })?.stage).toBe('industry');
    expect(draftOf({ company: {}, reason: 'x', sources: [] })?.stage).toBe('sources');
  });
});

describe('draftReporter', () => {
  it('reports a changed draft, no more often than asked', () => {
    const heard: SuggestProgress[] = [];
    let clock = 0;
    const onText = draftReporter((e) => heard.push(e), 100, () => clock);
    onText('{"company":{"name":"La');
    onText('m');
    clock = 50;
    onText(' Spa"');
    clock = 150;
    onText(',"summary":"Spa');
    clock = 300;
    onText(''); // nothing new
    expect(heard).toEqual([
      { type: 'draft', stage: 'company', company: { name: 'La' } },
      { type: 'draft', stage: 'company', company: { name: 'Lam Spa', summary: 'Spa' } },
    ]);
  });

  it('never throws, whatever the report does with a draft', () => {
    const onText = draftReporter(() => {
      throw new Error('closed');
    }, 0);
    expect(() => onText('{"company":{"name":"x"}}')).not.toThrow();
  });
});
