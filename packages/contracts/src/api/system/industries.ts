import { z } from 'zod';
import { IndustryId, WorkspaceId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { IndustryStatus } from '../industries.ts';
import { BooleanParam, pageOf, pageQuery, SearchText } from '../paging.ts';
import { Channel, SourceParams } from '../sources.ts';

export const SYSTEM_INDUSTRY_SORT_FIELDS = ['createdAt', 'nameVi'] as const;

/** Query of `GET /api/system/industries`: the catalog, newest first by default; `q` matches either name. */
export const SystemIndustryQuery = pageQuery(SYSTEM_INDUSTRY_SORT_FIELDS, { field: 'createdAt', dir: 'desc' }).extend({
  status: IndustryStatus.optional(),
  q: SearchText.optional(),
});
export type SystemIndustryQuery = z.infer<typeof SystemIndustryQuery>;

export const SystemIndustry = z.strictObject({
  id: IndustryId,
  nameEn: z.string(),
  nameVi: z.string(),
  status: IndustryStatus,
  /** The workspace that proposed it; null for one the operator added. */
  createdByWorkspaceId: WorkspaceId.nullable(),
  createdAt: Timestamp,
  reviewedAt: Timestamp.nullable(),
  reviewedBy: z.string().nullable(),
  /** Workspaces (not deleted) on it; the group finder searches an approved industry only when some are or it is priority. */
  workspaces: z.number().int().min(0),
  /** Kept warm before any workspace picks it: group discovery searches it and the pool reads its catalog. */
  priority: z.boolean(),
});
export type SystemIndustry = z.infer<typeof SystemIndustry>;

/** How well the hub reads an industry, for the catalog list: its catalog's sources and what the pool got from them. */
export const SystemIndustryCoverage = z.strictObject({
  /** Enabled catalog sources by `channel.action`, Facebook groups included. */
  sources: z.record(z.string(), z.number().int().min(0)),
  /** Enabled Facebook groups in its catalog. */
  groups: z.number().int().min(0),
  /** Posts its sources' pool feeds got in the last 7 days. */
  posts7d: z.number().int().min(0),
  /** Of the posts first seen in the last 7 days, those the pool labelled for it with a verdict (not those an outage released), and those it found buyers. */
  labelled7d: z.number().int().min(0),
  buyers7d: z.number().int().min(0),
  /** Its last group search; null when none ran. */
  lastSearchedAt: Timestamp.nullable(),
});
export type SystemIndustryCoverage = z.infer<typeof SystemIndustryCoverage>;

/** A row of the catalog list: the industry with its coverage. */
export const SystemIndustryListItem = SystemIndustry.extend({ coverage: SystemIndustryCoverage });
export type SystemIndustryListItem = z.infer<typeof SystemIndustryListItem>;

export const SystemIndustryPage = pageOf(SystemIndustryListItem);
export type SystemIndustryPage = z.infer<typeof SystemIndustryPage>;

/** `GET /api/system/industries/:id`: the row with the profile every workspace on it sends to the model, as stored. */
export const SystemIndustryDetail = SystemIndustry.extend({
  leadDefinition: z.string(),
  scoreCriteria: z.unknown(),
  defaultKeywords: z.array(z.string()),
  defaultExcludeKeywords: z.array(z.string()),
  defaultServiceProfile: z.unknown(),
});
export type SystemIndustryDetail = z.infer<typeof SystemIndustryDetail>;

export const SYSTEM_INDUSTRY_SOURCE_SORT_FIELDS = ['createdAt', 'channel'] as const;

/** Query of `GET /api/system/industries/:id/sources`: the industry's catalog of sources, oldest first by default. */
export const SystemIndustrySourceQuery = pageQuery(SYSTEM_INDUSTRY_SOURCE_SORT_FIELDS, { field: 'createdAt', dir: 'asc' }).extend({
  enabled: BooleanParam.optional(),
  channel: Channel.optional(),
});
export type SystemIndustrySourceQuery = z.infer<typeof SystemIndustrySourceQuery>;

export const SystemIndustrySource = z.strictObject({
  id: z.uuid(),
  industryId: IndustryId,
  channel: z.string(),
  action: z.string(),
  params: SourceParams,
  note: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: Timestamp,
  createdBy: z.string(),
});
export type SystemIndustrySource = z.infer<typeof SystemIndustrySource>;

export const SystemIndustrySourcePage = pageOf(SystemIndustrySource);
export type SystemIndustrySourcePage = z.infer<typeof SystemIndustrySourcePage>;
