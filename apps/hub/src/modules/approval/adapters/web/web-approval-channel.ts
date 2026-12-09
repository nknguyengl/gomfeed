import { Injectable } from '@nestjs/common';
import type { ApprovalChannel, LeadDecided } from '../../app/approval-channel.ts';

/**
 * The web app. Its tabs learn about a decision from the `lead.changed` event the lead write sends
 * in the same transaction (delivered on commit over `/api/w/:ws/events`), so there is nothing more
 * to send here.
 */
@Injectable()
export class WebApprovalChannel implements ApprovalChannel {
  readonly name = 'web';

  decided(_event: LeadDecided): Promise<void> {
    return Promise.resolve();
  }
}
