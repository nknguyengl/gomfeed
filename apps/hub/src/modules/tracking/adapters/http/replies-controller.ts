import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { MarkRepliesSeen, ReplyQuery, type MarkRepliesSeenResult, type ReplyPage, type UnseenReplies } from '@gomfeed/contracts';
import type { Request } from 'express';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { ReplyStore } from '../../app/reply-store.ts';

type TenantRequest = Request & HubRequestFields;

const memberIdOf = (req: TenantRequest): string => {
  const memberId = req.tenant?.memberId;
  if (!memberId) throw new Error('reply route reached without a signed-in member');
  return memberId;
};

/** `/api/w/:ws/replies*`: replies under the workspace's comments, how many nobody saw yet, and marking them seen. */
@Controller('api/w/:ws/replies')
@TenantScoped()
export class RepliesController {
  constructor(private readonly replies: ReplyStore) {}

  @Get()
  @Can('lead:read')
  list(@Query({ schema: ReplyQuery }) query: ReplyQuery): Promise<ReplyPage> {
    return this.replies.list(query);
  }

  @Get('unseen-count')
  @Can('lead:read')
  async unseenCount(): Promise<UnseenReplies> {
    return { count: await this.replies.unseenCount() };
  }

  @Post('seen')
  @Can('lead:read')
  @HttpCode(200)
  async markSeen(@Req() req: TenantRequest, @Body({ schema: MarkRepliesSeen }) body: MarkRepliesSeen): Promise<MarkRepliesSeenResult> {
    return { updated: await this.replies.markSeen(body, memberIdOf(req)) };
  }
}
