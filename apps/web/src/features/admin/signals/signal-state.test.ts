import { SignalRecent } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_WORKSPACE_ID } from '@/test/workspace';
import {
  SIGNAL_AGENT_OFFLINE,
  SIGNAL_AGENT_ONLINE,
  SIGNAL_CHAIN,
  SIGNAL_SNAPSHOT,
  SIGNAL_SNAPSHOT_AFTER,
} from '@/test/fixtures/signals';

import { APPLIED_KEPT, applySignal, BUFFER_KEPT, fromSnapshot, INITIAL_ROOM, parseSignalMessage, RECENT_KEPT, roomReducer } from './signal-state';

const signal = (input: unknown) => SignalRecent.parse(input);
const at = SIGNAL_SNAPSHOT.at;
const workspaceId = TEST_WORKSPACE_ID;

describe('applySignal', () => {
  it('turns the snapshot plus the signals after it into the snapshot the hub answers next', () => {
    const room = SIGNAL_CHAIN.reduce(applySignal, fromSnapshot(SIGNAL_SNAPSHOT));
    expect(room).toEqual({ ...fromSnapshot(SIGNAL_SNAPSHOT_AFTER), lastEventId: SIGNAL_SNAPSHOT.lastEventId, applied: SIGNAL_CHAIN.map((e) => e.id) });
  });

  it('skips a signal the snapshot already counted', () => {
    const room = fromSnapshot(SIGNAL_SNAPSHOT);
    const old = signal({ ...SIGNAL_CHAIN[0], id: SIGNAL_SNAPSHOT.lastEventId });
    expect(applySignal(room, old)).toBe(room);
    const once = applySignal(room, SIGNAL_CHAIN[0]!);
    expect(applySignal(once, SIGNAL_CHAIN[0]!)).toBe(once);
  });

  it('keeps the newest recent signals and never lists alerts among them', () => {
    let room = fromSnapshot(SIGNAL_SNAPSHOT);
    for (let id = 101; id <= 130; id++) room = applySignal(room, signal({ id, at, severity: 'info', kind: 'ops', text: `notice ${id}` }));
    expect(room.recent).toHaveLength(RECENT_KEPT);
    expect(room.recent[0]!.id).toBe(130);
    expect(room.opsNotices.map((n) => n.id)).toEqual([130, 129, 128, 127, 126, 125, 124, 123, 122, 121]);

    const opened = applySignal(room, signal({ id: 131, at, severity: 'warn', kind: 'alert', key: 'llm:draft', state: 'opened', level: 'warn', facts: {} }));
    expect(opened.recent).toBe(room.recent);
    expect(opened.applied.at(-1)).toBe(131);
  });

  it('counts a signal that arrives after one with a higher id, once', () => {
    const [first, second] = [SIGNAL_CHAIN[0]!, SIGNAL_CHAIN[1]!];
    let room = applySignal(fromSnapshot(SIGNAL_SNAPSHOT), second);
    room = applySignal(room, first);
    expect(room.steps.reads).toBe(applySignal(applySignal(fromSnapshot(SIGNAL_SNAPSHOT), first), second).steps.reads);
    expect(room.recent.slice(0, 2).map((e) => e.id)).toEqual([second.id, first.id]);
    expect(applySignal(room, first)).toBe(room);
  });

  it('remembers only the newest applied ids', () => {
    let room = fromSnapshot(SIGNAL_SNAPSHOT);
    const base = SIGNAL_SNAPSHOT.lastEventId;
    for (let id = base + 1; id <= base + APPLIED_KEPT + 5; id++) room = applySignal(room, signal({ id, at, severity: 'info', kind: 'ops', text: 'x' }));
    expect(room.applied).toHaveLength(APPLIED_KEPT);
    expect(room.applied[0]).toBe(base + 6);
  });

  it('opens, raises and clears an alert, keeping when it first opened and bad alerts first', () => {
    let room = fromSnapshot({ ...SIGNAL_SNAPSHOT, alerts: [] });
    room = applySignal(room, signal({ id: 101, at: '2026-11-28T02:00:00.000Z', severity: 'warn', kind: 'alert', key: 'reads:threads', state: 'opened', level: 'warn', facts: { channel: 'threads' } }));
    room = applySignal(room, signal({ id: 102, at: '2026-11-28T02:01:00.000Z', severity: 'bad', kind: 'alert', key: 'llm:score', state: 'opened', level: 'bad', facts: { task: 'score' } }));
    expect(room.alerts.map((a) => a.key)).toEqual(['llm:score', 'reads:threads']);
    expect(room.channels.find((c) => c.channel === 'threads')?.state).toBe('warn');

    room = applySignal(room, signal({ id: 103, at: '2026-11-28T02:05:00.000Z', severity: 'bad', kind: 'alert', key: 'reads:threads', state: 'opened', level: 'bad', facts: { channel: 'threads' } }));
    expect(room.alerts.find((a) => a.key === 'reads:threads')).toMatchObject({ severity: 'bad', openedAt: '2026-11-28T02:00:00.000Z' });
    expect(room.channels.find((c) => c.channel === 'threads')?.state).toBe('bad');

    room = applySignal(room, signal({ id: 104, at, severity: 'ok', kind: 'alert', key: 'reads:threads', state: 'cleared', level: 'bad', facts: {} }));
    expect(room.alerts.map((a) => a.key)).toEqual(['llm:score']);
    expect(room.channels.find((c) => c.channel === 'threads')?.state).toBe('ok');
  });

  it('moves agents between online and offline, drops a revoked one and reloads for one it does not list', () => {
    let room = fromSnapshot(SIGNAL_SNAPSHOT);
    room = applySignal(room, signal({ id: 101, at, severity: 'ok', kind: 'agent', workspaceId, agentId: SIGNAL_AGENT_OFFLINE, status: 'online' }));
    expect(room.agents.online).toBe(2);
    expect(room.agents.list.find((a) => a.id === SIGNAL_AGENT_OFFLINE)).toMatchObject({ online: true, lastSeenAt: at });

    room = applySignal(room, signal({ id: 102, at, severity: 'warn', kind: 'agent', workspaceId, agentId: SIGNAL_AGENT_ONLINE, status: 'revoked' }));
    expect(room.agents).toMatchObject({ online: 1, total: 1 });
    expect(room.agents.list.map((a) => a.id)).toEqual([SIGNAL_AGENT_OFFLINE]);
    expect(room.reload).toBe(false);

    room = applySignal(room, signal({ id: 103, at, severity: 'ok', kind: 'agent', workspaceId, agentId: SIGNAL_AGENT_ONLINE, status: 'online' }));
    expect(room.reload).toBe(true);
  });

  it('reloads when leads come from an industry the room cannot name', () => {
    const room = applySignal(
      fromSnapshot(SIGNAL_SNAPSHOT),
      signal({ id: 101, at, severity: 'ok', kind: 'detect', workspaceId, industryId: '1d000000-0000-4000-8000-0000000000ff', posts: 1, leads: 1, llmCalls: 1, llmErrors: 0 }),
    );
    expect(room.reload).toBe(true);
    expect(room.leadsByIndustry.total).toBe(SIGNAL_SNAPSHOT.leadsByIndustry.total + 1);
  });
});

describe('roomReducer', () => {
  it('applies signals streamed before the snapshot arrived, once each', () => {
    let state = INITIAL_ROOM;
    // 99 and 100 are in the snapshot already; 101 and 102 arrive while it loads.
    for (const event of [SIGNAL_SNAPSHOT.recent[1]!, SIGNAL_SNAPSHOT.recent[0]!, SIGNAL_CHAIN[0]!, SIGNAL_CHAIN[1]!]) {
      state = roomReducer(state, { type: 'signal', event });
    }
    expect(state.room).toBeNull();
    state = roomReducer(state, { type: 'snapshot', snapshot: SIGNAL_SNAPSHOT });
    expect(state.room?.applied).toEqual([101, 102]);
    expect(state.room?.steps.reads).toBe(SIGNAL_SNAPSHOT.steps.reads + 2);
    expect(state.buffer.map((e) => e.id)).toEqual([101, 102]);

    // A later snapshot that counted them both drops them from the buffer.
    state = roomReducer(state, { type: 'snapshot', snapshot: { ...SIGNAL_SNAPSHOT_AFTER, lastEventId: 102 } });
    expect(state.buffer).toEqual([]);
    expect(state.room?.applied).toEqual([]);
  });

  it('keeps only the newest streamed signals in the buffer', () => {
    let state = INITIAL_ROOM;
    for (let id = 1; id <= BUFFER_KEPT + 5; id++) state = roomReducer(state, { type: 'signal', event: signal({ id, at, severity: 'info', kind: 'ops', text: 'x' }) });
    expect(state.buffer).toHaveLength(BUFFER_KEPT);
    expect(state.buffer[0]!.id).toBe(6);
  });
});

describe('parseSignalMessage', () => {
  it('reads a signal and a resync, and skips anything else', () => {
    expect(parseSignalMessage(SIGNAL_CHAIN[0])).toEqual(SIGNAL_CHAIN[0]);
    expect(parseSignalMessage({ kind: 'resync' })).toEqual({ kind: 'resync' });
    expect(parseSignalMessage({ kind: 'nope' })).toBeNull();
    expect(parseSignalMessage('{not json')).toBeNull();
  });
});
