import { Inject, Injectable } from '@nestjs/common';
import type { SignalStreamMessage } from '@gomfeed/contracts';
import { concatMap, type Observable } from 'rxjs';
import type { Logger } from '../../../platform/logger.ts';
import { NotifyHub, type SignalStreamItem } from '../../../platform/nest/notify-hub.ts';
import { LOGGER } from '../../../platform/nest/tokens.ts';
import { SYSTEM_SIGNALS } from '../adapters/http/identity-tokens.ts';
import type { SystemSignals } from '../system-signal-reads.ts';

/** Workspace names are kept this long: a rename shows on the stream within that time. */
export const NAME_TTL_MS = 10 * 60_000;
/** At most this many names are kept; the oldest go first. */
export const NAME_CACHE_MAX = 500;

/**
 * The signal room's live feed: every signal of the log as it commits, with the name of its
 * workspace (read once, then cached), and `resync` after the hub lost its LISTEN connection.
 */
@Injectable()
export class SignalFeed {
  private readonly names = new Map<string, { name: string; until: number }>();
  /** Lookups under way: every open stream waits on the same one instead of reading again. */
  private readonly asking = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly hub: NotifyHub,
    @Inject(SYSTEM_SIGNALS) private readonly signals: SystemSignals,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  stream(): Observable<SignalStreamMessage> {
    return this.hub.signals().pipe(concatMap((item) => this.named(item)));
  }

  private async named(item: SignalStreamItem): Promise<SignalStreamMessage> {
    if (item.kind === 'resync' || !('workspaceId' in item) || !item.workspaceId) return item;
    const name = await this.nameOf(item.workspaceId);
    return name === undefined ? item : { ...item, workspaceName: name };
  }

  private nameOf(workspaceId: string): Promise<string | undefined> {
    const cached = this.names.get(workspaceId);
    if (cached && cached.until > Date.now()) return Promise.resolve(cached.name);
    let asked = this.asking.get(workspaceId);
    if (!asked) {
      asked = this.lookUp(workspaceId).finally(() => this.asking.delete(workspaceId));
      this.asking.set(workspaceId, asked);
    }
    return asked;
  }

  private async lookUp(workspaceId: string): Promise<string | undefined> {
    const now = Date.now();
    try {
      const name = (await this.signals.workspaceNames([workspaceId])).get(workspaceId);
      if (name === undefined) return undefined;
      this.names.delete(workspaceId);
      this.names.set(workspaceId, { name, until: now + NAME_TTL_MS });
      // Map keeps insertion order: the first key is the oldest entry.
      while (this.names.size > NAME_CACHE_MAX) this.names.delete(this.names.keys().next().value!);
      return name;
    } catch (err) {
      // A signal without its name still goes out; the next one asks again.
      this.logger.warn({ err, workspaceId }, 'signal feed: could not read a workspace name');
      return undefined;
    }
  }
}
