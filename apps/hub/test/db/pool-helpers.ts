import { randomUUID } from 'node:crypto';
import type { LeadSettings } from '@gomfeed/contracts';
import type pg from 'pg';
import { expect } from 'vitest';
import { createWorkspace, signUp, type SignedUp, type TestHub } from './hub-client.ts';

/** A read key of the catalog and the pool. */
export interface Key {
  channel: string;
  action: string;
  params: Record<string, string>;
}

export const groupKey = (group: string): Key => ({ channel: 'facebook', action: 'group', params: { group } });

/** An approved industry. */
export async function newIndustry(systemPool: pg.Pool, name: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
     values ($1, $1, 'People asking for the service.',
             '{"realClient":"Asks for themselves.","budgetOrDeadline":"A date or a budget.","serviceMatch":"The service.","detail":"Details."}',
             '{dịch vụ}', '{"services":["service"],"tone":"Lịch sự.","notes":""}', 'approved')
     returning id`,
    [name],
  );
  return rows[0]!.id;
}

/** An enabled catalog source of the industry. */
export async function addToCatalog(systemPool: pg.Pool, industryId: string, k: Key): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, $2, $3, $4, 'test') returning id`,
    [industryId, k.channel, k.action, k.params],
  );
  return rows[0]!.id;
}

/** A workspace whose lead settings screen for `industryId` (none: null). */
export async function newWorkspace(hub: TestHub, systemPool: pg.Pool, label: string, industryId: string | null): Promise<string> {
  const owner = await signUp(hub, label);
  const id = await createWorkspace(owner.browser, label);
  await systemPool.query(
    `insert into lead_settings (workspace_id, industry_id, keywords, min_score, stale_after_hours, service_profile)
     values ($1, $2, '{}', 0.5, 72, '{"services":[],"tone":"","notes":""}')
     on conflict (workspace_id) do update set industry_id = excluded.industry_id`,
    [id, industryId],
  );
  return id;
}

/** The pool feed of `group`. */
export async function newFeed(systemPool: pg.Pool, group: string): Promise<string> {
  const k = groupKey(group);
  const { rows } = await systemPool.query<{ id: string }>('insert into pool_feeds (channel, action, params) values ($1, $2, $3) returning id', [
    k.channel,
    k.action,
    k.params,
  ]);
  return rows[0]!.id;
}

export interface PoolPost {
  text: string;
  /** Days before now it was posted. */
  ageDays: number;
  /** The industry label's verdict; null: the pool gave up on the post. */
  match: boolean | null;
  nativeId?: string;
}

/** A pool post read by `feedId`, labelled for `industryId` at its current text; returns its native id. */
export async function poolPost(systemPool: pg.Pool, feedId: string, industryId: string, post: PoolPost): Promise<string> {
  const nativeId = post.nativeId ?? randomUUID();
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into pool_items (channel, native_id, url, text, posted_at)
     values ('facebook', $1, 'https://www.facebook.com/groups/g/posts/1/', $2, now() - $3::float8 * interval '1 day') returning id`,
    [nativeId, post.text, post.ageDays],
  );
  const id = rows[0]!.id;
  await systemPool.query('insert into pool_item_feeds (pool_item_id, feed_id) values ($1, $2)', [id, feedId]);
  await systemPool.query(
    `insert into pool_item_labels (pool_item_id, industry_id, text_rev, topics, industry_match, failures, rev, model)
     select id, $2, text_rev, case when $3::boolean is null then '[]'::jsonb else '["tech"]'::jsonb end, $3, 0, nextval('pool_rev_seq'), 'pool-model'
     from pool_items where id = $1`,
    [id, industryId, post.match],
  );
  return nativeId;
}

/** The highest label rev of the feed for the industry. */
export async function headRev(systemPool: pg.Pool, feedId: string, industryId: string): Promise<number> {
  const { rows } = await systemPool.query<{ head: string }>(
    `select max(l.rev) as head from pool_item_labels l join pool_item_feeds f on f.pool_item_id = l.pool_item_id
     where f.feed_id = $1 and l.industry_id = $2`,
    [feedId, industryId],
  );
  return Number(rows[0]!.head);
}

/** Saves the workspace's lead settings with `industryId`, as the settings form does. */
export async function pickIndustry(owner: SignedUp, workspaceId: string, industryId: string): Promise<void> {
  const current = await owner.browser.getJson<LeadSettings>(`/api/w/${workspaceId}/topics`);
  const { updatedAt: _u, industry: _i, ...input } = current;
  const res = await owner.browser.request(`/api/w/${workspaceId}/topics`, { method: 'PUT', json: { ...input, industryId } });
  expect(res.status, await res.clone().text()).toBe(200);
}
