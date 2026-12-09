import type { SignalRecent } from '@gomfeed/contracts';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SIGNAL_SNAPSHOT } from '@/test/fixtures/signals';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';
import { renderWithApp } from '@/test/render';

import { SignalRoomScreen } from './signal-room-screen';
import { SIGNALS_STREAM_URL } from './use-signal-room';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((m: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }
  send(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

const at = (id: number) => new Date(FIXTURE_NOW + id * 1000).toISOString();
const openAlert = (id: number): SignalRecent => ({
  id,
  at: at(id),
  severity: 'warn',
  kind: 'alert',
  key: 'llm:draft',
  state: 'opened',
  level: 'warn',
  facts: { task: 'draft', calls: 12, errors: 2, rate: 0.17 },
});
const clearAlert = (id: number): SignalRecent => ({ ...(openAlert(id) as Extract<SignalRecent, { kind: 'alert' }>), severity: 'ok', state: 'cleared' });
const threadsRead = (id: number): SignalRecent => ({
  id,
  at: at(id),
  severity: 'ok',
  kind: 'read',
  scope: 'pool',
  channel: 'threads',
  ok: true,
  new: 4,
  label: 'keyword · spa',
});

const matchMedia = window.matchMedia;
function stubReducedMotion(reduce: boolean) {
  window.matchMedia = (query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

/** The room on screen with its snapshot read and its stream open. */
async function mountRoom() {
  renderWithApp(<SignalRoomScreen />);
  await screen.findByText('mac-studio-02');
  const stream = FakeEventSource.all.find((s) => s.url === SIGNALS_STREAM_URL)!;
  act(() => stream.open());
  return stream;
}

const alertCount = () => screen.getByTestId('signal-alert-count').textContent;
const stepValue = (label: string) => screen.getByText(label).previousElementSibling!.querySelector('[data-value]')!.getAttribute('data-value');

describe('SignalRoomScreen', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource);
    // jsdom draws no SVG; a path that answers with fixed points is enough for a particle to fly.
    Object.assign(SVGElement.prototype, { getTotalLength: () => 100, getPointAtLength: () => ({ x: 50, y: 50 }) });
    stubReducedMotion(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeEventSource.all = [];
    window.matchMedia = matchMedia;
    const proto = SVGElement.prototype as unknown as Record<string, unknown>;
    delete proto.getTotalLength;
    delete proto.getPointAtLength;
  });

  it('shows every panel from the snapshot', async () => {
    await mountRoom();
    expect(screen.getByRole('heading', { level: 1, name: 'Tín hiệu hệ thống' })).toBeTruthy();
    for (const name of ['Cảnh báo', 'Thông báo vận hành', 'Nguồn lỗi nhiều nhất', 'Agent', 'LLM', 'Workspace', 'Tìm group', 'Lead theo ngành']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    }
    expect(alertCount()).toContain('1 cảnh báo đang mở');
    expect(screen.getAllByText('Hub restarted').length).toBeGreaterThan(0);
    expect(screen.getByText('Spa · thẩm mỹ')).toBeTruthy();
    expect(screen.getAllByText('NEED_SETUP').length).toBeGreaterThan(0);
    expect(stepValue('Lượt đọc')).toBe(String(SIGNAL_SNAPSHOT.steps.reads));
  });

  it('counts an alert up when it opens and down when it clears', async () => {
    const stream = await mountRoom();
    act(() => stream.send(openAlert(101)));
    expect(alertCount()).toContain('2 cảnh báo đang mở');
    expect(within(screen.getByRole('region', { name: 'Cảnh báo' })).getByText(/Soạn trả lời/)).toBeTruthy();
    act(() => stream.send(clearAlert(102)));
    expect(alertCount()).toContain('1 cảnh báo đang mở');
  });

  it('flies a particle along its channel for a streamed read', async () => {
    const stream = await mountRoom();
    act(() => stream.send(threadsRead(101)));
    expect(screen.getByTestId('signal-particles').querySelectorAll('.sr-point')).toHaveLength(1);
  });

  it('flies no particle with reduced motion, yet still counts the read', async () => {
    stubReducedMotion(true);
    const stream = await mountRoom();
    act(() => stream.send(threadsRead(101)));
    expect(screen.getByTestId('signal-particles').querySelectorAll('.sr-point')).toHaveLength(0);
    expect(stepValue('Lượt đọc')).toBe(String(SIGNAL_SNAPSHOT.steps.reads + 1));
  });

  it('holds the numbers while paused and catches up on resume', async () => {
    const user = userEvent.setup();
    const stream = await mountRoom();
    await user.click(screen.getByRole('button', { name: 'Tạm dừng' }));
    expect(screen.getByRole('button', { name: 'Tiếp tục' }).getAttribute('aria-pressed')).toBe('true');
    act(() => stream.send(threadsRead(101)));
    expect(stepValue('Lượt đọc')).toBe(String(SIGNAL_SNAPSHOT.steps.reads));
    expect(screen.getByTestId('signal-particles').querySelectorAll('.sr-point')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    expect(stepValue('Lượt đọc')).toBe(String(SIGNAL_SNAPSHOT.steps.reads + 1));
  });
});
