import { Controller, Get, Param, Query } from '@nestjs/common';
import { ItemActivityQuery, ItemChangesQuery, ItemQuery, type ItemActivity, type ItemChanges, type ItemMatchCount, type ItemPage, type ItemVersionList } from '@gomfeed/contracts';
import { z } from 'zod';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { ItemStore } from '../../app/item-store.ts';

const Uuid = z.uuid();
const idOf = (value: string): string => {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Id is not valid');
  return parsed.data;
};

/** `/api/w/:ws/items*`: collected posts, newest first or as a changes feed, how many match the industry, how many were read hour by hour, and their earlier texts. */
@Controller('api/w/:ws/items')
@TenantScoped()
export class ItemsController {
  constructor(private readonly items: ItemStore) {}

  @Get()
  @Can('workspace:read')
  list(@Query({ schema: ItemQuery }) query: ItemQuery): Promise<ItemPage> {
    return this.items.list(query);
  }

  @Get('changes')
  @Can('workspace:read')
  changes(@Query({ schema: ItemChangesQuery }) query: ItemChangesQuery): Promise<ItemChanges> {
    return this.items.changes(query);
  }

  @Get('matches')
  @Can('workspace:read')
  matches(): Promise<ItemMatchCount> {
    return this.items.matchCount();
  }

  @Get('activity')
  @Can('workspace:read')
  activity(@Query({ schema: ItemActivityQuery }) query: ItemActivityQuery): Promise<ItemActivity> {
    return this.items.activity(new Date(query.since));
  }

  @Get(':id/versions')
  @Can('workspace:read')
  versions(@Param('id') id: string): Promise<ItemVersionList> {
    return this.items.versions(idOf(id));
  }
}
