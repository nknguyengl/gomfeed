import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { feedEvents, type Listening, radarLeads, dayLeadsHref } from '@/data/radar-view';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';

import { RadarFeed } from './radar-feed';

const LEADS_HREF = dayLeadsHref('acme');

const DAY = radarLeads({ items: LEADS, nextCursor: null }, FIXTURE_NOW).leads;
const EVENTS = feedEvents(DAY, SOURCE_LIST.items, FIXTURE_NOW);
const LIVE: Listening = { state: 'live', reason: null, sources: 14, channels: 3 };

describe('RadarFeed', () => {
  it('mixes caught leads and source reads, newest first, and says what it listens to', () => {
    renderWithApp(<RadarFeed events={EVENTS} listening={LIVE} onOpen={vi.fn()} leadsHref={LEADS_HREF} />);
    expect(screen.getByText('Đang nghe 14 nguồn trên 3 kênh')).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'Việc radar vừa làm, mới nhất trước' })).getAllByRole('listitem');
    expect(rows).toHaveLength(EVENTS.length);
    const times = rows.map((row) => Date.parse(row.querySelector('time')!.getAttribute('dateTime')!));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(EVENTS.some((event) => event.kind === 'lead')).toBe(true);
    expect(EVENTS.some((event) => event.kind === 'run')).toBe(true);
  });

  it('opens a caught lead from its row', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    renderWithApp(<RadarFeed events={EVENTS} listening={LIVE} onOpen={onOpen} leadsHref={LEADS_HREF} />);
    const first = EVENTS.find((event) => event.kind === 'lead');
    if (first?.kind !== 'lead') throw new Error('a lead in the feed');
    const list = within(screen.getByRole('list', { name: 'Việc radar vừa làm, mới nhất trước' }));
    await user.click(list.getAllByRole('button')[0]!);
    expect(onOpen).toHaveBeenCalledWith(first.lead.id);
  });

  it('sums the leads caught in one minute in a row that goes to the lead list', () => {
    const base = DAY[0]!;
    const burst = [1, 2, 3].map((i) => ({ ...base, id: `00000000-0000-4000-8000-00000000000${i}` as typeof base.id }));
    renderWithApp(<RadarFeed events={feedEvents(burst, [], FIXTURE_NOW)} listening={LIVE} onOpen={vi.fn()} leadsHref={LEADS_HREF} />);
    const row = screen.getByRole('link', { name: /Bắt được 3 khách/ });
    expect(row.getAttribute('href')).toBe(`/w/acme/leads?channel=${base.item.channel}&since=24h`);
  });

  it('says why it does not listen instead of what it listens to', () => {
    renderWithApp(<RadarFeed events={[]} listening={{ ...LIVE, state: 'idle', reason: 'noAgent' }} onOpen={vi.fn()} leadsHref={LEADS_HREF} />);
    expect(screen.getByText('Chưa có máy nào đang kết nối')).toBeTruthy();
    expect(screen.getByText('Chưa có việc gì trong 24 giờ qua.')).toBeTruthy();
  });
});
