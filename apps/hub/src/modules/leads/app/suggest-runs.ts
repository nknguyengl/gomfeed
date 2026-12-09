import { Injectable } from '@nestjs/common';
import type { IndustryProfile, SourceSuggestion, SuggestEvent } from '@gomfeed/contracts';
import type { SuggestProgress } from './suggest-progress.ts';

/** The event that ends a suggestion. */
export type SuggestEnd = Extract<SuggestEvent, { type: 'done' | 'error' }>;

/** How long a finished suggestion stays readable, for a member whose connection dropped before its end. */
export const SUGGEST_RUN_KEEP_MS = 30 * 60_000;

/**
 * Whose suggestion it is: a workspace's (`ws:<id>`), or a signed-in user's before they have a
 * workspace (`user:<id>`, the first-run wizard, whose workspace is created on save).
 */
export type SuggestOwner = { workspaceId: string } | { userId: string };

/** The key of `owner`'s remembered suggestion. */
export function ownerKey(owner: SuggestOwner): string {
  return 'workspaceId' in owner ? `ws:${owner.workspaceId}` : `user:${owner.userId}`;
}

/** The key of one user's run: per member in a workspace, or theirs alone before they have one. */
function runKey(owner: SuggestOwner, userId: string): string {
  return 'workspaceId' in owner ? `ws:${owner.workspaceId}:${userId}` : `user:${userId}`;
}

/** One suggestion as it runs: every event so far, and who follows the next ones. */
export class SuggestRun {
  readonly events: SuggestEvent[] = [];
  private readonly listeners = new Set<(event: SuggestEvent) => void>();

  get ended(): boolean {
    const last = this.events.at(-1);
    return last?.type === 'done' || last?.type === 'error';
  }

  push(event: SuggestEvent): void {
    if (this.ended) return;
    this.events.push(event);
    for (const listener of this.listeners) listener(event);
  }

  /** Hands `listener` every event so far, then each new one; returns how to stop following. */
  follow(listener: (event: SuggestEvent) => void): () => void {
    for (const event of this.events) listener(event);
    if (this.ended) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * The suggestions of this process by member and workspace, kept a while after they end, so a
 * member whose connection dropped (a proxy, a phone network) reads the rest instead of losing a
 * minute of model time. In memory: a restart forgets them, and the member asks again.
 */
@Injectable()
export class SuggestRuns {
  private readonly runs = new Map<string, SuggestRun>();

  /** How long an ended run stays readable; tests shorten it. */
  keepMs = SUGGEST_RUN_KEEP_MS;

  /**
   * Starts `work` and records what it reports; `work` must not throw (it answers its end as an
   * event). Null while the member's previous run is still going: they follow that one instead.
   */
  start(owner: SuggestOwner, userId: string, work: (report: (event: SuggestProgress) => void) => Promise<SuggestEnd>): SuggestRun | null {
    const key = runKey(owner, userId);
    if (this.runs.get(key)?.ended === false) return null;
    const run = new SuggestRun();
    this.runs.set(key, run);
    void work((event) => run.push(event)).then((end) => {
      run.push(end);
      setTimeout(() => {
        if (this.runs.get(key) === run) this.runs.delete(key);
      }, this.keepMs).unref();
    });
    return run;
  }

  private readonly latest = new Map<string, { sources: readonly SourceSuggestion[]; proposal: IndustryProfile | null; at: number }>();

  /**
   * Keeps what `owner`'s latest suggestion named, for the save of its industry that follows: the
   * sources to assign, and the drafted profile, the only one the workspace may add to the catalog.
   */
  rememberSuggestion(owner: SuggestOwner, suggestion: { sources: readonly SourceSuggestion[]; proposal: IndustryProfile | null }, now = Date.now()): void {
    this.latest.set(ownerKey(owner), { ...suggestion, at: now });
  }

  private recent(owner: SuggestOwner, now: number) {
    const key = ownerKey(owner);
    const kept = this.latest.get(key);
    if (!kept) return null;
    if (now - kept.at > this.keepMs) {
      this.latest.delete(key);
      return null;
    }
    return kept;
  }

  /**
   * A workspace `userId` just created takes the suggestion they asked for before it existed (the
   * first-run wizard creates the workspace on save), so its save follows that one. Only a new
   * workspace takes it, and only once: the user's other workspaces never see it.
   */
  adoptUserSuggestion(userId: string, workspaceId: string, now = Date.now()): void {
    const kept = this.recent({ userId }, now);
    if (!kept) return;
    this.latest.delete(ownerKey({ userId }));
    this.latest.set(ownerKey({ workspaceId }), kept);
  }

  /** The profile the user's latest suggestion before a workspace drafted, while a new workspace may still take it. */
  userProposal(userId: string, now = Date.now()): IndustryProfile | null {
    return this.recent({ userId }, now)?.proposal ?? null;
  }

  /** The sources the workspace's latest suggestion named, while it is recent; none after a restart. */
  suggestedSources(workspaceId: string, now = Date.now()): readonly SourceSuggestion[] | null {
    return this.recent({ workspaceId }, now)?.sources ?? null;
  }

  /** The profile the workspace's latest suggestion drafted; none after a restart or a match. */
  suggestedProposal(workspaceId: string, now = Date.now()): IndustryProfile | null {
    return this.recent({ workspaceId }, now)?.proposal ?? null;
  }

  /** The user's running or recently ended suggestion of `owner`. */
  find(owner: SuggestOwner, userId: string): SuggestRun | undefined {
    return this.runs.get(runKey(owner, userId));
  }
}
