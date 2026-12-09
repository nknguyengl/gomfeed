import { Inject, Injectable } from '@nestjs/common';
import type { OpsNotifier } from '../../../platform/ops-notifier.ts';
import { OPS_NOTIFIER } from '../../../platform/nest/tokens.ts';
import { scoreText } from '../domain/group-rules.ts';
import type { Admission } from './group-store.ts';

/** Admission notices are sent at most this often; admissions in between share one message. */
export const ADMISSION_NOTICE_MINUTES = 10;

/** Informational ops notices of discovery. Admissions are batched; nothing waits for a reply. */
@Injectable()
export class GroupNotices {
  private pending: { admission: Admission; industry: string }[] = [];
  private lastSent = Number.NEGATIVE_INFINITY;

  constructor(@Inject(OPS_NOTIFIER) private readonly ops: OpsNotifier) {}

  admitted(admissions: readonly Admission[], industryName: (id: string) => string): void {
    for (const admission of admissions) this.pending.push({ admission, industry: industryName(admission.industryId) });
    this.flush();
  }

  /** Sends the batched admissions when the last message is ADMISSION_NOTICE_MINUTES old. */
  flush(now = Date.now()): void {
    if (this.pending.length === 0 || now - this.lastSent < ADMISSION_NOTICE_MINUTES * 60_000) return;
    const lines = this.pending.map(({ admission: a, industry }) => {
      const replaced = a.replaced ? `, thay nhóm ${a.replaced}` : '';
      return `- ${industry}: ${a.title ?? a.key} https://www.facebook.com/groups/${a.key} (${scoreText(a.buyerPosts, a.sampleSize)}${replaced})`;
    });
    this.pending = [];
    this.lastSent = now;
    this.ops.notify([`Nhóm Facebook tự thêm vào catalog (${lines.length}):`, ...lines].join('\n'));
  }

  send(text: string): void {
    this.ops.notify(text);
  }
}
