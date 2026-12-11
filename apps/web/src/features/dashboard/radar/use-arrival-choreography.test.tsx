import { HOT_SCORE } from '@gomfeed/contracts';
import { act, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_FILTER, type RadarFilter, type RadarLead, radarLeads, radarSectors, dayLeadsHref } from '@/data/radar-view';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { FIXTURE_NOW, fixtureId, ID_PREFIX, ME } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';
import { channelName } from '@/lib/source-display';

import { RadarDock } from './radar-dock';
import { RadarStage } from './radar-stage';
import { useArrivalChoreography } from './use-arrival-choreography';

const LEADS_HREF = dayLeadsHref('acme');

const DAY = radarLeads({ items: LEADS, nextCursor: null }, FIXTURE_NOW).leads;
const SECTORS = radarSectors(SOURCE_LIST.items, DAY);
const LIVE = { state: 'live', reason: null, sources: 3, channels: 2 } as const;
const BASE = DAY[0]!;
const NEW: RadarLead = {
  ...BASE,
  id: fixtureId(ID_PREFIX.lead, 9001) as RadarLead['id'],
  score: HOT_SCORE,
  assignee: null,
  detectedAt: new Date(FIXTURE_NOW - 10_000).toISOString(),
  item: { ...BASE.item, author: 'Chị Vy' },
};

function Scene({ leads, filter = NO_FILTER }: { leads: readonly RadarLead[]; filter?: RadarFilter }) {
  const scene = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const entering = useArrivalChoreography({ scene, live, leads, now: FIXTURE_NOW, me: ME, filter });
  const shown = leads.slice(0, 4);
  return (
    <div ref={scene}>
      <p ref={live} data-testid="live" aria-live="polite" />
      <RadarStage leads={leads} sectors={SECTORS} filter={filter} now={FIXTURE_NOW} me={ME} listening={LIVE} litId={null} onLight={vi.fn()} onOpen={vi.fn()} leadsHref={LEADS_HREF} />
      <RadarDock ws="ws" leads={shown} anyToday sources={SOURCE_LIST.items} now={FIXTURE_NOW} me={ME} litId={null} onLight={vi.fn()} onOpen={vi.fn()} entering={entering} />
    </div>
  );
}

const animate = vi.fn(function (this: Element) {
  return { onfinish: null, cancel: vi.fn(), currentTime: 0 } as unknown as Animation;
});
const animated = (selector: string) => animate.mock.contexts.filter((el) => (el as Element).matches(selector)).length;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  animate.mockClear();
  Element.prototype.animate = animate as unknown as Element['animate'];
});
afterEach(() => {
  // @ts-expect-error jsdom has no animate of its own.
  delete Element.prototype.animate;
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe('useArrivalChoreography', () => {
  it('plays nothing on the first read, which only sets what was there', () => {
    renderWithApp(<Scene leads={DAY} />);
    expect(animate).not.toHaveBeenCalled();
    expect(screen.getByTestId('live').textContent).toBe('');
  });

  it('catches a new lead on its blip, flies a spark and raises its card, and says so', () => {
    // jsdom lays nothing out; the dock sits on screen.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 40, y: 400, width: 240, height: 180 }));
    const view = renderWithApp(<Scene leads={DAY} />);
    view.rerender(<Scene leads={[NEW, ...DAY]} />);
    expect(animated(`.radar-blip[data-leads~="${NEW.id}"]`)).toBeGreaterThan(0);
    expect(animated(`[data-slot="radar-dock"] > [data-lead="${NEW.id}"]`)).toBeGreaterThan(0);
    expect(animated('.radar-ping')).toBe(2);
    expect(animated('.radar-flyer')).toBe(1);
    expect(screen.getByTestId('live').textContent).toBe(`Khách mới: Chị Vy trên ${channelName(NEW.item.channel, 'Diễn đàn')}, khách nóng.`);
  });

  it('lets a lead outside the filter land without motion', () => {
    const filter: RadarFilter = { channel: NEW.item.channel, hotOnly: false };
    const other = { ...NEW, item: { ...NEW.item, channel: NEW.item.channel === 'facebook' ? 'threads' : 'facebook' } } as RadarLead;
    const view = renderWithApp(<Scene leads={DAY} filter={filter} />);
    view.rerender(<Scene leads={[other, ...DAY]} filter={filter} />);
    expect(animated('.radar-flyer')).toBe(0);
    expect(animated('.radar-ping')).toBe(0);
    expect(screen.getByTestId('live').textContent).toContain('Chị Vy');
  });

  it('moves nothing for a visitor who asked for less motion, and still speaks', () => {
    window.matchMedia = ((query: string) => ({ ...originalMatchMedia(query), matches: query.includes('reduce') })) as typeof window.matchMedia;
    const view = renderWithApp(<Scene leads={DAY} />);
    view.rerender(<Scene leads={[NEW, ...DAY]} />);
    expect(animate).not.toHaveBeenCalled();
    expect(screen.getByTestId('live').textContent).toContain('Khách mới: Chị Vy');
  });

  it('leaves no spark or ring behind once the radar is gone', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 40, y: 400, width: 240, height: 180 }));
    const view = renderWithApp(<Scene leads={DAY} />);
    view.rerender(<Scene leads={[NEW, ...DAY]} />);
    expect(document.querySelectorAll('.radar-flyer, .radar-ping').length).toBeGreaterThan(0);
    act(() => view.unmount());
    expect(document.querySelectorAll('.radar-flyer, .radar-ping')).toHaveLength(0);
  });

  it('bounces the blip of a lead the member just claimed and says it is theirs', () => {
    const open = { ...NEW, detectedAt: BASE.detectedAt };
    const view = renderWithApp(<Scene leads={[open, ...DAY]} />);
    view.rerender(<Scene leads={[{ ...open, assignee: ME }, ...DAY]} />);
    expect(animated(`.radar-blip[data-leads~="${NEW.id}"] .dot`)).toBe(1);
    expect(screen.getByTestId('live').textContent).toBe('Đã nhận xử lý Chị Vy. Khách nằm trong danh sách bạn đang xử lý.');
  });
});
