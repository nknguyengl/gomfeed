import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { LEADS } from '@/test/fixtures/leads';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';
import { channelName } from '@/lib/source-display';
import { renderWithApp } from '@/test/render';

import VI from '../../../messages/vi.json';
import { LeadList } from './lead-list';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('LeadList', () => {
  it('names each card by the score, author and status it shows', async () => {
    const lead = LEADS.find((l) => l.score !== null && l.item.author !== null);
    if (!lead?.item.author || lead.score === null) throw new Error('no scored lead with an author in the fixtures');
    const onSelect = vi.fn();
    renderWithApp(<LeadList leads={[lead]} now={FIXTURE_NOW} selectedId={null} isMine={() => false} onSelect={onSelect} />);

    const score = VI.states.score.value.replace('{value}', String(Math.round(lead.score * 100)));
    const status = VI.states.leadStatus[lead.status];
    const name = new RegExp(`^${escape(score)} ${escape(lead.item.author)} ${escape(status)} ${escape(channelName(lead.item.channel, 'Diễn đàn'))}\\b`);
    const card = within(screen.getByRole('list', { name: VI.leads.list })).getByRole('button', { name });

    await userEvent.setup().click(card);
    expect(onSelect).toHaveBeenCalledWith(lead);
  });

  it('names an unscored card by the words a screen reader hears for no score', () => {
    const lead = { ...LEADS[0]!, score: null, item: { ...LEADS[0]!.item, author: null } };
    renderWithApp(<LeadList leads={[lead]} now={FIXTURE_NOW} selectedId={lead.id} isMine={() => true} onSelect={() => {}} />);

    const card = screen.getByRole('button', { name: new RegExp(`^${escape(VI.states.score.none)} ${escape(VI.common.anonymous)} `) });
    expect(card.getAttribute('aria-current')).toBe('true');
    expect(card.getAttribute('aria-label')).toBeNull();
    expect(within(card).getByText(VI.leads.claimedByYou)).toBeTruthy();
  });
});
