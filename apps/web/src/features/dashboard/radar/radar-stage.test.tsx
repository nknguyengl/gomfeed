import { HOT_SCORE } from '@gomfeed/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { type Listening, NO_FILTER, type RadarFilter, radarBlips, radarLeads, radarSectors, dayLeadsHref } from '@/data/radar-view';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { FIXTURE_NOW, ME } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';

import { RadarStage } from './radar-stage';

const LEADS_HREF = dayLeadsHref('acme');

const DAY = radarLeads({ items: LEADS, nextCursor: null }, FIXTURE_NOW);
const SECTORS = radarSectors(SOURCE_LIST.items, DAY.leads);
const LIVE: Listening = { state: 'live', reason: null, sources: 3, channels: 2 };

function renderStage({ filter = NO_FILTER, listening = LIVE, leads = DAY.leads, onOpen = vi.fn(), litId = null as string | null } = {}) {
  renderWithApp(
    <RadarStage leads={leads} sectors={SECTORS} filter={filter} now={FIXTURE_NOW} me={ME} listening={listening} litId={litId} onLight={vi.fn()} onOpen={onOpen} leadsHref={LEADS_HREF} />,
  );
  return screen.getByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' });
}

const blipMarks = (stage: HTMLElement) => Array.from(stage.querySelectorAll<HTMLElement>('.radar-blip'));
const blipButtons = (stage: HTMLElement) => Array.from(stage.querySelectorAll<HTMLButtonElement>('button.radar-blip'));

describe('RadarStage', () => {
  it('draws one blip per lead of the day, and opens the lead on a click', () => {
    const onOpen = vi.fn();
    const stage = renderStage({ onOpen });
    const buttons = blipButtons(stage);
    const drawn = radarBlips(DAY.leads, SECTORS, FIXTURE_NOW);
    expect(blipMarks(stage)).toHaveLength(drawn.length);
    expect(buttons).toHaveLength(drawn.filter((blip) => blip.leads.length === 1).length);
    fireEvent.click(buttons[0]!);
    expect(onOpen).toHaveBeenCalledWith(buttons[0]!.dataset.blip);
  });

  it('names each blip: who, where, how long ago, how hot and who holds it', () => {
    const stage = renderStage();
    const hot = DAY.leads.find((lead) => lead.score >= HOT_SCORE);
    if (!hot) throw new Error('a hot lead in the fixtures');
    const button = stage.querySelector<HTMLButtonElement>(`[data-leads~="${hot.id}"]`)!;
    expect(button.hasAttribute('data-hot')).toBe(true);
    expect(button.getAttribute('aria-label')).toContain('khách nóng');
    const taken = blipButtons(stage).find((b) => b.dataset.holder === 'taken');
    if (taken) expect(taken.getAttribute('aria-label')).toContain('đã có người nhận');
  });

  it('draws leads caught together as one counted link to the lead list', () => {
    const base = DAY.leads[0]!;
    const burst = Array.from({ length: 5 }, (_, i) => ({ ...base, id: `00000000-0000-4000-8000-00000000000${i}` as typeof base.id }));
    const stage = renderStage({ leads: burst });
    const marks = blipMarks(stage);
    expect(marks).toHaveLength(1);
    expect(marks[0]!.tagName).toBe('A');
    expect(marks[0]!.getAttribute('href')).toBe(`/w/acme/leads?channel=${base.item.channel}&since=24h`);
    expect(marks[0]!.textContent).toBe('5');
    expect(marks[0]!.getAttribute('aria-label')).toContain('5 khách');
    expect(marks[0]!.dataset.leads!.split(' ')).toHaveLength(5);
  });

  it('fades the blips outside the filter and takes them out of the tab order', () => {
    const channel = DAY.leads[0]!.item.channel;
    const filter: RadarFilter = { channel, hotOnly: false };
    const stage = renderStage({ filter });
    for (const mark of blipMarks(stage)) {
      const lead = DAY.leads.find((l) => l.id === mark.dataset.blip)!;
      const shown = lead.item.channel === channel;
      expect(mark.hasAttribute('data-dim')).toBe(!shown);
      if (!shown) expect(mark.tabIndex).toBe(-1);
    }
    const stops = blipMarks(stage).filter((b) => b.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.hasAttribute('data-dim')).toBe(false);
  });

  it('is one tab stop, walked with the arrow keys, Home and End', () => {
    const stage = renderStage();
    const buttons = blipMarks(stage);
    expect(buttons.length).toBeGreaterThan(2);
    expect(buttons.filter((b) => b.tabIndex === 0)).toEqual([buttons[0]]);
    buttons[0]!.focus();
    fireEvent.keyDown(buttons[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons[1]!.tabIndex).toBe(0);
    expect(buttons[0]!.tabIndex).toBe(-1);
    fireEvent.keyDown(buttons[1]!, { key: 'End' });
    expect(document.activeElement).toBe(buttons.at(-1));
    fireEvent.keyDown(buttons.at(-1)!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(buttons.at(-1));
    fireEvent.keyDown(buttons.at(-1)!, { key: 'Home' });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('says why it does not listen', () => {
    for (const [listening, text] of [
      [{ ...LIVE, state: 'offline' }, 'kết nối lại'],
      [{ ...LIVE, state: 'idle', reason: 'noAgent' }, 'agent'],
      [{ ...LIVE, state: 'idle', reason: 'noSource' }, 'nguồn'],
    ] as const) {
      const stage = renderStage({ listening });
      expect(stage.getAttribute('data-state')).toBe(listening.state);
      expect(within(stage).getByRole('status').textContent).toContain(text);
      stage.parentElement!.remove();
    }
  });

  it('says so when the day has no lead yet', () => {
    const stage = renderStage({ leads: [] });
    expect(blipButtons(stage)).toHaveLength(0);
    expect(within(stage).getByRole('status').textContent).toBe('Khách mới sẽ hiện ở tâm radar.');
  });

  it('shows the lit lead in a card beside its blip, and a counted blip as its count', () => {
    const drawn = radarBlips(DAY.leads, SECTORS, FIXTURE_NOW);
    const lead = drawn.find((blip) => blip.leads.length === 1)!.leads[0]!;
    const stage = renderStage({ litId: lead.id });
    expect(stage.querySelector('.radar-tip')?.textContent).toContain(lead.item.author ?? 'Ẩn danh');
    stage.parentElement!.remove();
    const group = drawn.find((blip) => blip.leads.length > 1)!;
    const grouped = renderStage({ litId: group.leads[0]!.id });
    expect(grouped.querySelector('.radar-tip')?.textContent).toContain(`${group.leads.length} khách ở gần nhau`);
  });

  it('greys the channels nothing listens on, names them once and sends a member who may to switch them on', () => {
    const sectors = radarSectors(
      [
        { channel: 'facebook', enabled: true },
        { channel: 'threads', enabled: false },
        { channel: 'reddit', enabled: false },
      ],
      [],
    );
    const stage = (quietHref: string | null) => (
      <RadarStage leads={[]} sectors={sectors} filter={NO_FILTER} now={FIXTURE_NOW} me={ME} listening={LIVE} litId={null} onLight={vi.fn()} onOpen={vi.fn()} leadsHref={LEADS_HREF} quietHref={quietHref} dust={[{ key: 'a', channel: 'facebook', x: 60, y: 40 }]} />
    );
    const { unmount } = renderWithApp(stage('/w/ws/sources?enabled=off'));
    const face = screen.getByRole('group', { name: 'Radar khách tiềm năng 24 giờ qua' });
    expect(face.querySelectorAll('.sector[data-quiet]')).toHaveLength(2);
    expect(face.querySelectorAll('circle.dust')).toHaveLength(1);
    // The face names the listening channel; the quiet ones share one label.
    expect(Array.from(face.querySelectorAll('text.ch')).map((label) => label.textContent)).toEqual(['Facebook']);
    const link = within(face).getByRole('link', { name: '2 kênh chưa bật' });
    expect(link.getAttribute('href')).toBe('/w/ws/sources?enabled=off');
    expect(link.getAttribute('title')).toBe('Threads, Reddit');
    unmount();
    renderWithApp(stage(null));
    expect(screen.queryByRole('link', { name: '2 kênh chưa bật' })).toBeNull();
    expect(screen.getByText('2 kênh chưa bật')).toBeTruthy();
  });
});
