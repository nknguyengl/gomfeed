import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { CreateLinkCode, LinkCode, MemberLinkChannel, type MemberLinkList } from '@gomfeed/contracts';
import type { Request } from 'express';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../../platform/rate-limiter.ts';
import { MemberLinks } from '../../app/member-links.ts';

type TenantRequest = Request & HubRequestFields;

const memberOf = (req: TenantRequest): { memberId: string; userId: string } => {
  const { memberId, userId } = req.tenant ?? {};
  if (!memberId || !userId) throw new Error('member route reached without a signed-in member');
  return { memberId, userId };
};

/** Link codes a member may ask for per minute. */
const CODES_PER_MINUTE = 10;

/**
 * `/api/w/:ws/me/links`: the calling member's chats on bot channels. A code from `POST codes` is
 * sent to the workspace's bot, which makes the link; the member can drop it here.
 */
@Controller('api/w/:ws/me/links')
@TenantScoped()
export class MemberLinksController {
  private readonly codeLimit = new RateLimiter(CODES_PER_MINUTE);

  constructor(private readonly links: MemberLinks) {}

  @Get()
  @Can('workspace:read')
  async list(@Req() req: TenantRequest): Promise<MemberLinkList> {
    const { memberId } = memberOf(req);
    const telegram = await this.links.channelInfo('telegram');
    const discord = await this.links.channelInfo('discord');
    const zalo = await this.links.channelInfo('zalo');
    return {
      items: await this.links.list(memberId),
      telegram: { available: telegram !== null, botUsername: telegram?.botUsername ?? null },
      discord: { available: discord !== null && !discord.unavailable, botUsername: discord?.botUsername ?? null, guildName: discord?.guildName ?? null },
      zalo: { available: zalo !== null && !zalo.unavailable, botName: zalo?.botUsername ?? null },
    };
  }

  @Post('codes')
  @Can('draft:approve')
  @HttpCode(201)
  async createCode(@Req() req: TenantRequest, @Body({ schema: CreateLinkCode }) body: CreateLinkCode): Promise<LinkCode> {
    const { memberId } = memberOf(req);
    if (!this.codeLimit.take(`${req.tenant!.workspaceId}:${memberId}`)) {
      throw new HubHttpError(429, 'RATE_LIMITED', 'Too many link codes, retry in a minute');
    }
    const code = await this.links.createCode(memberId, body.channel);
    return LinkCode.parse({ channel: body.channel, code: code.code, expiresAt: code.expiresAt.toISOString(), deepLink: code.deepLink });
  }

  @Delete(':channel')
  @Can('workspace:read')
  @HttpCode(204)
  async unlink(@Req() req: TenantRequest, @Param('channel') channel: string): Promise<void> {
    const parsed = MemberLinkChannel.safeParse(channel);
    if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Unknown channel');
    const { memberId, userId } = memberOf(req);
    await this.links.unlink(memberId, parsed.data, userId, 'web');
  }
}
