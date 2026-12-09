import { SIGNAL_HOT_SCORE, type SignalRecent, type SignalSnapshot, SignalStreamMessage } from '@gomfeed/contracts';

/** How many recent signals and ops notices the room keeps, as the snapshot does. */
export const RECENT_KEPT = 20;
export const OPS_KEPT = 10;
/** Streamed signals kept while a snapshot loads, to apply on top of it. */
export const BUFFER_KEPT = 500;
/** Ids of streamed signals the room remembers having counted. */
export const APPLIED_KEPT = 1000;

/** The room's numbers: a snapshot with every streamed signal above its `lastEventId` added. */
export interface SignalRoom extends SignalSnapshot {
  /** A signal named something the room cannot count without the hub (an agent it does not list). */
  reload: boolean;
  /**
   * Ids counted since the snapshot, oldest first. Ids are taken before their transaction commits,
   * so a signal may arrive after one with a higher id: the room skips what it counted, not what
   * is lower than the last id it saw.
   */
  applied: readonly number[];
}

export function fromSnapshot(snapshot: SignalSnapshot): SignalRoom {
  return { ...snapshot, reload: false, applied: [] };
}

/** The signal stream's messages; anything else is skipped and the stream stays open. */
export function parseSignalMessage(payload: unknown): SignalStreamMessage | null {
  const parsed = SignalStreamMessage.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

type LlmKey = keyof SignalSnapshot['llm'];

const addLlm = (room: SignalRoom, task: LlmKey, calls: number, errors: number): SignalRoom['llm'] => ({
  ...room.llm,
  [task]: { calls: room.llm[task].calls + calls, errors: room.llm[task].errors + errors },
});

const BY_LEVEL = { bad: 0, warn: 1 } as const;

function sortAlerts(alerts: SignalRoom['alerts']): SignalRoom['alerts'] {
  return [...alerts].sort(
    (a, b) => BY_LEVEL[a.severity] - BY_LEVEL[b.severity] || b.openedAt.localeCompare(a.openedAt) || a.key.localeCompare(b.key),
  );
}

/** The channel a `reads:<channel>` alert is about, if that is what it is. */
const readAlertChannel = (key: string): string | null => (key.startsWith('reads:') && key !== 'reads:silent' ? key.slice('reads:'.length) : null);

function applyAlert(room: SignalRoom, event: Extract<SignalRecent, { kind: 'alert' }>): SignalRoom {
  const rest = room.alerts.filter((a) => a.key !== event.key);
  const was = room.alerts.find((a) => a.key === event.key);
  const alerts =
    event.state === 'opened'
      ? sortAlerts([...rest, { key: event.key, severity: event.level, facts: event.facts, openedAt: was?.openedAt ?? event.at }])
      : rest;
  const channel = readAlertChannel(event.key);
  const channels = channel
    ? room.channels.map((c) => (c.channel === channel ? { ...c, state: event.state === 'opened' ? event.level : ('ok' as const) } : c))
    : room.channels;
  return { ...room, alerts, channels };
}

function applyAgent(room: SignalRoom, event: Extract<SignalRecent, { kind: 'agent' }>): SignalRoom {
  const known = room.agents.list.find((a) => a.id === event.agentId);
  if (!known) return { ...room, reload: true };
  const online = event.status === 'online';
  const delta = (online ? 1 : 0) - (known.online ? 1 : 0);
  if (event.status === 'revoked') {
    return {
      ...room,
      agents: {
        online: room.agents.online - (known.online ? 1 : 0),
        total: Math.max(0, room.agents.total - 1),
        list: room.agents.list.filter((a) => a.id !== event.agentId),
      },
    };
  }
  return {
    ...room,
    agents: {
      ...room.agents,
      online: room.agents.online + delta,
      list: room.agents.list.map((a) => (a.id === event.agentId ? { ...a, online, lastSeenAt: event.at } : a)),
    },
  };
}

function applyDetect(room: SignalRoom, event: Extract<SignalRecent, { kind: 'detect' }>): SignalRoom {
  const { leadsByIndustry } = room;
  let top = leadsByIndustry.top;
  let reload = room.reload;
  if (event.leads > 0 && event.industryId) {
    const known = top.some((i) => i.industryId === event.industryId);
    if (known) {
      top = top
        .map((i) => (i.industryId === event.industryId ? { ...i, leads: i.leads + event.leads } : i))
        .sort((a, b) => b.leads - a.leads || a.nameEn.localeCompare(b.nameEn));
    } else {
      // Its name is the hub's to tell, and it may now rank among the top.
      reload = true;
    }
  }
  return {
    ...room,
    reload,
    steps: { ...room.steps, considered: room.steps.considered + event.posts },
    outs: { ...room.outs, leads: room.outs.leads + event.leads },
    leadsByIndustry: { total: leadsByIndustry.total + event.leads, top },
    llm: addLlm(room, 'detect', event.llmCalls, event.llmErrors),
  };
}

function count(room: SignalRoom, event: SignalRecent): SignalRoom {
  switch (event.kind) {
    case 'read': {
      const failed = event.ok ? 0 : 1;
      const has = room.channels.some((c) => c.channel === event.channel);
      const channels = has
        ? room.channels.map((c) => (c.channel === event.channel ? { ...c, reads: c.reads + 1, failed: c.failed + failed } : c))
        : [...room.channels, { channel: event.channel, reads: 1, failed, state: 'ok' as const }];
      return {
        ...room,
        channels,
        steps: { ...room.steps, reads: room.steps.reads + 1, newPosts: room.steps.newPosts + event.new },
      };
    }
    case 'classify':
      return {
        ...room,
        steps: { ...room.steps, classified: room.steps.classified + event.posts },
        llm: addLlm(room, 'classify', event.llmCalls, event.llmErrors),
      };
    case 'detect':
      return applyDetect(room, event);
    case 'lead':
      return event.score >= SIGNAL_HOT_SCORE ? { ...room, outs: { ...room.outs, hotLeads: room.outs.hotLeads + 1 } } : room;
    case 'notice':
      return { ...room, outs: { ...room.outs, notified: room.outs.notified + 1 } };
    case 'llm':
      return { ...room, llm: addLlm(room, event.task, event.calls, event.errors) };
    case 'agent':
      return applyAgent(room, event);
    case 'ops':
      return { ...room, opsNotices: [{ id: event.id, at: event.at, text: event.text }, ...room.opsNotices].slice(0, OPS_KEPT) };
    case 'alert':
      return applyAlert(room, event);
  }
}

/**
 * Adds one streamed signal to the room. A signal the snapshot already counted (`id` not above its
 * `lastEventId`) or the room already added is skipped. Counts follow the hub's snapshot: leads
 * come from `detect`, hot leads from `lead`, and a channel's state from its read alert.
 */
export function applySignal(room: SignalRoom, event: SignalRecent): SignalRoom {
  if (event.id <= room.lastEventId || room.applied.includes(event.id)) return room;
  const next = count(room, event);
  const recent = event.kind === 'alert' ? next.recent : [event, ...next.recent].sort((a, b) => b.id - a.id).slice(0, RECENT_KEPT);
  return { ...next, recent, applied: [...room.applied, event.id].slice(-APPLIED_KEPT) };
}

/** The room and the signals streamed lately, re-applied when a new snapshot arrives. */
export interface RoomState {
  room: SignalRoom | null;
  buffer: SignalRecent[];
}

export type RoomAction = { type: 'snapshot'; snapshot: SignalSnapshot } | { type: 'signal'; event: SignalRecent };

export const INITIAL_ROOM: RoomState = { room: null, buffer: [] };

export function roomReducer(state: RoomState, action: RoomAction): RoomState {
  if (action.type === 'signal') {
    const buffer = [...state.buffer, action.event].slice(-BUFFER_KEPT);
    return { room: state.room && applySignal(state.room, action.event), buffer };
  }
  const room = state.buffer.reduce(applySignal, fromSnapshot(action.snapshot));
  // What the snapshot counted need not be kept any more.
  return { room, buffer: state.buffer.filter((e) => e.id > action.snapshot.lastEventId) };
}
