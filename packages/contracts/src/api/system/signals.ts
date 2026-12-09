import { z } from 'zod';
import { AgentId, IndustryId, WorkspaceId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { ErrorCode } from '../../errors.ts';
import { LlmTask } from '../llm.ts';
import { HOT_SCORE } from '../leads.ts';
import { Channel } from '../sources.ts';

/**
 * Postgres channel of the hub's signal log (`pg_notify` from `signals.emit`, inside the transaction
 * that did the work). Only the system back office listens; workspace streams never see it.
 */
export const HUB_SIGNALS_CHANNEL = 'hub_signals';

/** A lead scored at least this high counts as hot on the signal room. */
export const SIGNAL_HOT_SCORE = HOT_SCORE;

/** Signals older than this are pruned daily. */
export const SIGNAL_RETENTION_DAYS = 7;

export const SIGNAL_SEVERITIES = ['info', 'ok', 'warn', 'bad'] as const;
export const SignalSeverity = z.enum(SIGNAL_SEVERITIES);
export type SignalSeverity = z.infer<typeof SignalSeverity>;

export const SignalScope = z.enum(['pool', 'workspace']);
export type SignalScope = z.infer<typeof SignalScope>;

const Count = z.number().int().min(0);

/** Label of a pool feed (action and parameter values set by an admin in the catalog). */
export const SIGNAL_LABEL_MAX = 120;
/** Text of an ops notice kept in the log. */
export const SIGNAL_OPS_TEXT_MAX = 1000;

/*
 * Signals carry counts, error codes, channels and ids only: never post text, authors or emails. The
 * log goes through NOTIFY and is kept for days, so it stays outside personal data.
 */

type Scoped = { scope?: unknown; workspaceId?: unknown; industryId?: unknown; label?: unknown };
const readNamesItsScope = (s: Scoped): boolean =>
  s.scope === 'pool' ? s.workspaceId === undefined : s.workspaceId !== undefined && s.label === undefined;
const batchNamesItsScope = (s: Scoped): boolean =>
  s.scope === 'pool' ? s.industryId !== undefined && s.workspaceId === undefined : s.workspaceId !== undefined;

/** Fields of each kind; `signalKinds(extra)` turns them into object schemas with `extra` added. */
function signalKinds<E extends z.ZodRawShape>(extra: E) {
  /** A read finished (either outcome): of the industry pool, or of a workspace's source. */
  const read = z
    .strictObject({
      ...extra,
      kind: z.literal('read'),
      scope: SignalScope,
      channel: Channel,
      ok: z.boolean(),
      new: Count,
      errorCode: ErrorCode.optional(),
      label: z.string().max(SIGNAL_LABEL_MAX).optional(),
      workspaceId: WorkspaceId.optional(),
    })
    .refine(readNamesItsScope, { message: 'a pool read names no workspace; a workspace read names its workspace and has no label' });
  /** A batch of posts was classified, for the pool (one industry) or for a workspace. */
  const classify = z
    .strictObject({
      ...extra,
      kind: z.literal('classify'),
      scope: SignalScope,
      posts: Count,
      matched: Count,
      llmCalls: Count,
      llmErrors: Count,
      industryId: IndustryId.optional(),
      workspaceId: WorkspaceId.optional(),
    })
    .refine(batchNamesItsScope, { message: 'a pool batch names its industry; a workspace batch names its workspace' });
  /** A workspace's posts were screened for leads (`leads`: leads created). */
  const detect = z.strictObject({
    ...extra,
    kind: z.literal('detect'),
    workspaceId: WorkspaceId,
    industryId: IndustryId.optional(),
    posts: Count,
    leads: Count,
    llmCalls: Count,
    llmErrors: Count,
  });
  /** A lead got its score. */
  const lead = z.strictObject({
    ...extra,
    kind: z.literal('lead'),
    workspaceId: WorkspaceId,
    industryId: IndustryId.optional(),
    score: z.number().min(0).max(1),
  });
  /** A lead notice was delivered to a workspace's chat. */
  const notice = z.strictObject({ ...extra, kind: z.literal('notice'), workspaceId: WorkspaceId, via: z.enum(['telegram', 'discord', 'zalo']) });
  /** An agent came online, went offline or was revoked. */
  const agent = z.strictObject({
    ...extra,
    kind: z.literal('agent'),
    workspaceId: WorkspaceId,
    agentId: AgentId,
    status: z.enum(['online', 'offline', 'revoked']),
  });
  /** Model calls of a task whose own signal carries no call counts (score, draft, suggest_industry). */
  const llm = z.strictObject({
    ...extra,
    kind: z.literal('llm'),
    task: SignalLlmTask,
    calls: Count,
    errors: Count,
    workspaceId: WorkspaceId.optional(),
  });
  /** A notice the hub sent to the operators' Telegram (kept even when no Telegram is configured). */
  const ops = z.strictObject({ ...extra, kind: z.literal('ops'), text: z.string().min(1).max(SIGNAL_OPS_TEXT_MAX) });
  /** A threshold alert opened (or changed level) or cleared. */
  const alert = z.strictObject({
    ...extra,
    kind: z.literal('alert'),
    key: z.string().min(1).max(120),
    state: z.enum(['opened', 'cleared']),
    level: SignalAlertLevel,
    facts: SignalAlertFacts,
  });
  return [read, classify, detect, lead, notice, agent, llm, ops, alert] as const;
}

/** Facts of a threshold alert: numbers and short names (channel, task, agent, hostname, workspace). */
export const SignalAlertFacts = z.record(z.string().max(40), z.union([z.number(), z.string().max(SIGNAL_LABEL_MAX)]));
export type SignalAlertFacts = z.infer<typeof SignalAlertFacts>;

/**
 * The TikTok reader's cookie no longer logs in: the last TikTok read that reached the reader asked
 * for setup. Open until a TikTok read succeeds.
 */
export const TIKTOK_COOKIE_ALERT_KEY = 'tiktok:cookie';
/**
 * TikTok gave nothing for `TIKTOK_SILENT_HOURS`, whatever the reason, while a TikTok feed older than
 * that is read. Open until a TikTok read succeeds.
 */
export const TIKTOK_SILENT_ALERT_KEY = 'tiktok:silent';
export const TIKTOK_SILENT_HOURS = 36;

/** Facts of `tiktok:cookie`: minutes since the read that asked for setup. */
export type TiktokCookieAlertFacts = { minutes: number };
/** Facts of `tiktok:silent`: the TikTok feeds read, and hours since the last good read (absent: none kept). */
export type TiktokSilentAlertFacts = { feeds: number; hours?: number };

export const SignalAlertLevel = z.enum(['warn', 'bad']);
export type SignalAlertLevel = z.infer<typeof SignalAlertLevel>;

/** Tasks an `llm` signal counts; classify and detect carry their counts on their own signals. */
export const SignalLlmTask = LlmTask.exclude(['classify', 'detect']);
export type SignalLlmTask = z.infer<typeof SignalLlmTask>;

/** What a caller of `signal()` gives: the kind and its fields; the log adds id, time and severity. */
export const SignalInput = z.discriminatedUnion('kind', signalKinds({}));
export type SignalInput = z.infer<typeof SignalInput>;
export type SignalKind = SignalInput['kind'];

/** One row of the signal log as NOTIFY and the snapshot carry it. */
export const SignalEvent = z.discriminatedUnion(
  'kind',
  signalKinds({ id: z.number().int().positive(), at: Timestamp, severity: SignalSeverity }),
);
export type SignalEvent = z.infer<typeof SignalEvent>;

/** Hours the snapshot counts over. */
export const SIGNAL_WINDOW_HOURS = 24;
/** Days of the workspace and group series. */
export const SIGNAL_SERIES_DAYS = 12;

const LlmCount = z.strictObject({ calls: Count, errors: Count });
const State = z.enum(['ok', 'warn', 'bad']);

/** A signal of the snapshot's recent list, with the name of its workspace when it has one. */
export const SignalRecent = z.discriminatedUnion(
  'kind',
  signalKinds({ id: z.number().int().positive(), at: Timestamp, severity: SignalSeverity, workspaceName: z.string().optional() }),
);
export type SignalRecent = z.infer<typeof SignalRecent>;

/** What the signal stream sends: a signal as `SignalRecent`, or `resync` after the hub lost its LISTEN connection. */
export const SignalStreamMessage = z.discriminatedUnion('kind', [...SignalRecent.options, z.strictObject({ kind: z.literal('resync') })]);
export type SignalStreamMessage = z.infer<typeof SignalStreamMessage>;

/** `GET /api/system/signals`: the whole signal room in one read; the stream adds to it from `lastEventId`. */
export const SignalSnapshot = z.strictObject({
  at: Timestamp,
  /** Id of the newest signal counted; the screen adds only streamed signals above it. */
  lastEventId: z.number().int().min(0),
  windowHours: z.number().int().positive(),
  /** Channels with reads in the window; `state` is the read alert level of the last hour. */
  channels: z.array(z.strictObject({ channel: Channel, reads: Count, failed: Count, state: State })),
  steps: z.strictObject({ reads: Count, newPosts: Count, classified: Count, considered: Count }),
  outs: z.strictObject({ leads: Count, hotLeads: Count, notified: Count }),
  llm: z.strictObject({ classify: LlmCount, detect: LlmCount, score: LlmCount, draft: LlmCount, suggest_industry: LlmCount }),
  /** Newest signals first, alerts left out. */
  recent: z.array(SignalRecent),
  agents: z.strictObject({
    online: Count,
    total: Count,
    /** Agents in trouble (offline) first. */
    list: z.array(
      z.strictObject({
        id: AgentId,
        hostname: z.string(),
        workspaceName: z.string(),
        online: z.boolean(),
        lastSeenAt: Timestamp.nullable(),
        runningJobs: Count,
      }),
    ),
  }),
  failingSources: z.array(
    z.strictObject({
      scope: SignalScope,
      channel: Channel,
      /** Pool feeds only. */
      label: z.string().optional(),
      /** Workspace sources only. */
      workspaceName: z.string().optional(),
      failCount: Count,
      lastErrorCode: z.string().nullable(),
    }),
  ),
  workspaces: z.strictObject({ total: Count, signupsToday: Count, series: z.array(Count) }),
  groups: z.strictObject({ admitted: Count, capacity: Count, candidates: Count, probed: Count, retired: Count, series: z.array(Count) }),
  leadsByIndustry: z.strictObject({
    total: Count,
    top: z.array(z.strictObject({ industryId: IndustryId, nameVi: z.string(), nameEn: z.string(), leads: Count })),
  }),
  /** Open threshold alerts, `bad` first, then newest first. */
  alerts: z.array(z.strictObject({ key: z.string(), severity: SignalAlertLevel, facts: SignalAlertFacts, openedAt: Timestamp })),
  /** Newest ops notices of the retention window. */
  opsNotices: z.array(z.strictObject({ id: z.number().int().positive(), at: Timestamp, text: z.string() })),
});
export type SignalSnapshot = z.infer<typeof SignalSnapshot>;
