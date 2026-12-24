-- Pre-tenant lookups. Applied by `hub migrate` after the drizzle migrations, in one transaction,
-- as hub_owner; re-applied whenever this file changes (so use CREATE OR REPLACE, and DROP first
-- when a signature or return type changes).
--
-- Rules for every function in schema `lookup`:
--   * SECURITY DEFINER, owned by hub_lookup (BYPASSRLS), created under SET LOCAL ROLE hub_lookup;
--   * SET search_path = pg_catalog, public and fully qualified table names;
--   * RETURNS TABLE with only the columns the caller needs; hub_lookup gets SELECT on exactly
--     those columns (plus the key it filters on), never the whole table;
--   * REVOKE ALL FROM PUBLIC, then GRANT EXECUTE to hub_app only;
--   * a workspace marked deleted (organization.deleted_at) is gone: no function lists it or lets
--     anything act in it until the purge removes it or a system admin restores it.

-- Column grants are issued by the table owner (hub_owner), before switching role.
GRANT SELECT (workspace_id, timezone, cutover_done) ON public.workspace_settings TO hub_lookup;
GRANT SELECT (id, organization_id, user_id, role) ON public.member TO hub_lookup;
GRANT SELECT (id, workspace_id, member_id, user_id, scopes, secret_hash, expires_at, last_used_at, revoked_at) ON public.api_keys TO hub_lookup;
GRANT UPDATE (revoked_at) ON public.api_keys TO hub_lookup;
GRANT SELECT (id, deleted_at) ON public.organization TO hub_lookup;
GRANT SELECT (id, workspace_id, owner_user_id, secret_hash, pending_secret_hash, revoked_at) ON public.agents TO hub_lookup;
GRANT INSERT (workspace_id, owner_user_id, hostname, os, version, secret_hash) ON public.agents TO hub_lookup;
GRANT INSERT (workspace_id, agent_id, name) ON public.agent_profiles TO hub_lookup;
GRANT SELECT (id, workspace_id, hash, owner_user_id, expires_at, used_at) ON public.enrollment_tokens TO hub_lookup;
GRANT UPDATE (used_at, agent_id) ON public.enrollment_tokens TO hub_lookup;
GRANT SELECT (id, workspace_id, owner_user_id, code_hash, challenge, expires_at, used_at) ON public.agent_cli_authorizations TO hub_lookup;
GRANT UPDATE (used_at) ON public.agent_cli_authorizations TO hub_lookup;
GRANT SELECT (workspace_id, industry_id) ON public.lead_settings TO hub_lookup;
GRANT SELECT (workspace_id) ON public.telegram_bots TO hub_lookup;
GRANT SELECT (workspace_id) ON public.discord_bots TO hub_lookup;
GRANT SELECT (workspace_id) ON public.zalo_bots TO hub_lookup;
GRANT SELECT (workspace_id, next_check_at) ON public.reply_watches TO hub_lookup;
GRANT SELECT (workspace_id, posted_at) ON public.posted_comments TO hub_lookup;
GRANT SELECT (workspace_id) ON public.reply_notifications TO hub_lookup;
GRANT SELECT (industry_id, channel, action, params, enabled) ON public.industry_sources TO hub_lookup;
GRANT SELECT (id, status, priority) ON public.industries TO hub_lookup;
GRANT SELECT (id, channel, action, params, fail_count, empty_count, last_fetched, last_error_code) ON public.pool_feeds TO hub_lookup;
GRANT SELECT (id, channel, native_id, url, author, text, posted_at, raw, first_seen_at, text_rev) ON public.pool_items TO hub_lookup;
GRANT SELECT (pool_item_id, feed_id) ON public.pool_item_feeds TO hub_lookup;
GRANT SELECT (pool_item_id, industry_id, text_rev, topics, industry_match, model, rev) ON public.pool_item_labels TO hub_lookup;
GRANT SELECT (created_by) ON public.industry_sources TO hub_lookup;
GRANT SELECT (channel, group_key, title) ON public.group_candidates TO hub_lookup;
GRANT INSERT (industry_id, channel, action, params, note, enabled, created_by) ON public.industry_sources TO hub_lookup;
GRANT UPDATE (enabled, note) ON public.industry_sources TO hub_lookup;
GRANT SELECT (id, workspace_id, url) ON public.items TO hub_lookup;
GRANT SELECT (workspace_id, item_id, source_id, first_seen_at) ON public.item_sources TO hub_lookup;
GRANT SELECT (id, workspace_id, channel, action, params, backend) ON public.sources TO hub_lookup;
GRANT SELECT (workspace_id, channel, action, params) ON public.pool_feed_optouts TO hub_lookup;
GRANT SELECT (workspace_id, item_id, pool_feed_id) ON public.item_pool_feeds TO hub_lookup;
GRANT SELECT (id, workspace_id, item_id, detected_at) ON public.leads TO hub_lookup;

SET LOCAL ROLE hub_lookup;

-- Pattern sample: the workspace timezone without a tenant context.
CREATE OR REPLACE FUNCTION lookup.workspace_timezone(p_workspace_id uuid)
RETURNS TABLE (timezone text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT ws.timezone FROM public.workspace_settings ws WHERE ws.workspace_id = p_workspace_id
$$;
REVOKE ALL ON FUNCTION lookup.workspace_timezone(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.workspace_timezone(uuid) TO hub_app;

-- Agent bearer check before the tenant is known: the workspace, both secret hashes, and whether
-- the agent may still act (not revoked, its owner still a member, its workspace not deleted). The
-- caller verifies the hash. An agent of a deleted workspace is told to wait, not that it is
-- revoked: a restore lets it in again. DROP first: the return type gained `workspace_deleted`.
DROP FUNCTION IF EXISTS lookup.agent_auth(uuid);
CREATE FUNCTION lookup.agent_auth(p_agent_id uuid)
RETURNS TABLE (workspace_id uuid, secret_hash text, pending_secret_hash text, revoked boolean, owner_is_member boolean, workspace_deleted boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.workspace_id,
         a.secret_hash,
         a.pending_secret_hash,
         a.revoked_at IS NOT NULL,
         EXISTS (SELECT 1 FROM public.member m WHERE m.organization_id = a.workspace_id AND m.user_id = a.owner_user_id),
         o.deleted_at IS NOT NULL
  FROM public.agents a
  JOIN public.organization o ON o.id = a.workspace_id
  WHERE a.id = p_agent_id
$$;
REVOKE ALL ON FUNCTION lookup.agent_auth(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.agent_auth(uuid) TO hub_app;

-- API key check before the tenant is known: the key's hash with its member as they are now. No row
-- for a key that may not act: revoked, expired, its member gone, its workspace deleted. The caller
-- compares the hash. `stale`: `last_used_at` is over a minute old and due for an update.
CREATE OR REPLACE FUNCTION lookup.api_key_auth(p_key_id uuid)
RETURNS TABLE (workspace_id uuid, member_id uuid, user_id uuid, role text, scopes text[], secret_hash text, stale boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT k.workspace_id,
         m.id,
         m.user_id,
         m.role,
         k.scopes,
         k.secret_hash,
         k.last_used_at IS NULL OR k.last_used_at < now() - interval '1 minute'
  FROM public.api_keys k
  JOIN public.member m ON m.id = k.member_id AND m.organization_id = k.workspace_id AND m.user_id = k.user_id
  JOIN public.organization o ON o.id = k.workspace_id
  WHERE k.id = p_key_id
    AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND o.deleted_at IS NULL
$$;
REVOKE ALL ON FUNCTION lookup.api_key_auth(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.api_key_auth(uuid) TO hub_app;

-- Revokes every key of a user in every workspace, deleted ones included (a restore must not bring
-- a key back): what a password reset does to the user's sessions. Answers the keys it revoked.
CREATE OR REPLACE FUNCTION lookup.revoke_user_api_keys(p_user_id uuid)
RETURNS TABLE (workspace_id uuid, key_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.api_keys k
     SET revoked_at = now()
   WHERE k.user_id = p_user_id
     AND k.revoked_at IS NULL
  RETURNING k.workspace_id, k.id
$$;
REVOKE ALL ON FUNCTION lookup.revoke_user_api_keys(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.revoke_user_api_keys(uuid) TO hub_app;

-- Redeems a one-time enrollment token: marks it used and creates the agent with its profiles, in
-- the caller's transaction. No row when the token is unknown, used, expired, or its owner left
-- the workspace, or its workspace is deleted. The row lock of the UPDATE makes two concurrent redemptions yield one agent.
CREATE OR REPLACE FUNCTION lookup.redeem_enrollment(
  p_token_hash text,
  p_hostname text,
  p_os text,
  p_version text,
  p_profiles text[],
  p_secret_hash text
)
RETURNS TABLE (workspace_id uuid, agent_id uuid, enrollment_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_token record;
  v_agent_id uuid;
BEGIN
  UPDATE public.enrollment_tokens t
     SET used_at = now()
   WHERE t.hash = p_token_hash
     AND t.used_at IS NULL
     AND t.expires_at > now()
     AND EXISTS (SELECT 1 FROM public.member m WHERE m.organization_id = t.workspace_id AND m.user_id = t.owner_user_id)
     AND EXISTS (SELECT 1 FROM public.organization o WHERE o.id = t.workspace_id AND o.deleted_at IS NULL)
  RETURNING t.id, t.workspace_id, t.owner_user_id INTO v_token;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.agents (workspace_id, owner_user_id, hostname, os, version, secret_hash)
  VALUES (v_token.workspace_id, v_token.owner_user_id, p_hostname, p_os, p_version, p_secret_hash)
  RETURNING id INTO v_agent_id;

  INSERT INTO public.agent_profiles (workspace_id, agent_id, name)
  SELECT DISTINCT v_token.workspace_id, v_agent_id, profile FROM unnest(p_profiles) AS profile;

  UPDATE public.enrollment_tokens t SET agent_id = v_agent_id WHERE t.id = v_token.id;

  RETURN QUERY SELECT v_token.workspace_id, v_agent_id, v_token.id;
END
$$;
REVOKE ALL ON FUNCTION lookup.redeem_enrollment(text, text, text, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.redeem_enrollment(text, text, text, text, text[], text) TO hub_app;

-- `gomfeed login`: claims a browser-login code by its SHA-256. The first attempt marks it used,
-- whatever the verifier turns out to be (the caller checks the PKCE challenge it returns), so a
-- stolen code is tried once. Only while unexpired, its owner still a member and its workspace live.
CREATE OR REPLACE FUNCTION lookup.claim_cli_authorization(p_code_hash text)
RETURNS TABLE (id uuid, workspace_id uuid, owner_user_id uuid, challenge text)
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.agent_cli_authorizations a
     SET used_at = now()
   WHERE a.code_hash = p_code_hash
     AND a.used_at IS NULL
     AND a.expires_at > now()
     AND EXISTS (SELECT 1 FROM public.member m WHERE m.organization_id = a.workspace_id AND m.user_id = a.owner_user_id)
     AND EXISTS (SELECT 1 FROM public.organization o WHERE o.id = a.workspace_id AND o.deleted_at IS NULL)
  RETURNING a.id, a.workspace_id, a.owner_user_id, a.challenge
$$;
REVOKE ALL ON FUNCTION lookup.claim_cli_authorization(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.claim_cli_authorization(text) TO hub_app;

-- Workspaces whose collection runs in the hub (cutover done): the collect scheduler opens a
-- tenant transaction for each of them and for no other.
CREATE OR REPLACE FUNCTION lookup.collecting_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT ws.workspace_id
  FROM public.workspace_settings ws
  JOIN public.organization o ON o.id = ws.workspace_id AND o.deleted_at IS NULL
  WHERE ws.cutover_done
  ORDER BY ws.workspace_id
$$;
REVOKE ALL ON FUNCTION lookup.collecting_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.collecting_workspaces() TO hub_app;

-- Workspaces the classifier visits (and lead maintenance, which calls no model): those collecting
-- in the hub, and any whose admin saved lead settings (their items may come from run-now or an
-- import before the cutover).
CREATE OR REPLACE FUNCTION lookup.classify_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT w.workspace_id
  FROM (
    SELECT ws.workspace_id FROM public.workspace_settings ws WHERE ws.cutover_done
    UNION
    SELECT ls.workspace_id FROM public.lead_settings ls
  ) w
  JOIN public.organization o ON o.id = w.workspace_id AND o.deleted_at IS NULL
  ORDER BY 1
$$;
REVOKE ALL ON FUNCTION lookup.classify_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.classify_workspaces() TO hub_app;

-- Workspaces the lead pipeline visits: those with an industry, which the lead prompts describe
-- leads through.
CREATE OR REPLACE FUNCTION lookup.lead_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT ls.workspace_id
  FROM public.lead_settings ls
  JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
  WHERE ls.industry_id IS NOT NULL
  ORDER BY 1
$$;
REVOKE ALL ON FUNCTION lookup.lead_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.lead_workspaces() TO hub_app;

-- Workspaces with a Telegram bot: the hub holding the bot lock runs a bot for each of them. Ids
-- only; the token and the bot's state are read in the workspace's tenant transaction.
CREATE OR REPLACE FUNCTION lookup.telegram_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT tb.workspace_id
  FROM public.telegram_bots tb
  JOIN public.organization o ON o.id = tb.workspace_id AND o.deleted_at IS NULL
  ORDER BY tb.workspace_id
$$;
REVOKE ALL ON FUNCTION lookup.telegram_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.telegram_workspaces() TO hub_app;

-- Workspaces with a Discord bot: the hub holding the Discord bot lock runs a gateway for each of
-- them. Ids only; the token and the bot's state are read in the workspace's tenant transaction.
CREATE OR REPLACE FUNCTION lookup.discord_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT db.workspace_id
  FROM public.discord_bots db
  JOIN public.organization o ON o.id = db.workspace_id AND o.deleted_at IS NULL
  ORDER BY db.workspace_id
$$;
REVOKE ALL ON FUNCTION lookup.discord_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.discord_workspaces() TO hub_app;

-- Workspaces with a Zalo bot: the hub holding the Zalo bot lock polls a bot for each of them. Ids
-- only; the token and the bot's state are read in the workspace's tenant transaction.
CREATE OR REPLACE FUNCTION lookup.zalo_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT zb.workspace_id
  FROM public.zalo_bots zb
  JOIN public.organization o ON o.id = zb.workspace_id AND o.deleted_at IS NULL
  ORDER BY zb.workspace_id
$$;
REVOKE ALL ON FUNCTION lookup.zalo_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.zalo_workspaces() TO hub_app;

-- Workspaces the reply tracker looks at: a check still scheduled, a comment posted recently
-- enough to be seeded (checks end 72 hours after posting), or chat notices to prune. Ids only.
CREATE OR REPLACE FUNCTION lookup.tracking_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT w.workspace_id
  FROM (
    SELECT rw.workspace_id FROM public.reply_watches rw WHERE rw.next_check_at IS NOT NULL
    UNION
    SELECT pc.workspace_id FROM public.posted_comments pc WHERE pc.posted_at > now() - interval '73 hours'
    UNION
    -- Chat notices left to prune, also in a workspace whose watches are all through.
    SELECT rn.workspace_id FROM public.reply_notifications rn
  ) w
  JOIN public.organization o ON o.id = w.workspace_id AND o.deleted_at IS NULL
  ORDER BY 1
$$;
REVOKE ALL ON FUNCTION lookup.tracking_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.tracking_workspaces() TO hub_app;

-- The enabled catalog sources of one industry, for the back office and the industry suggestion's
-- counts. The catalog itself is closed to workspaces: this answers one industry at a time and no
-- ids, notes or disabled rows.
DROP FUNCTION IF EXISTS lookup.industry_sources(uuid);
CREATE FUNCTION lookup.industry_sources(p_industry_id uuid)
RETURNS TABLE (channel text, action text, params jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.channel, s.action, s.params
  FROM public.industry_sources s
  WHERE s.industry_id = p_industry_id AND s.enabled
  ORDER BY s.channel, s.action, s.params::text
$$;
REVOKE ALL ON FUNCTION lookup.industry_sources(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.industry_sources(uuid) TO hub_app;

-- The industry pool. Pool rows are not tenant data, but which industry a workspace may read is:
-- every function below takes it from the caller's own lead_settings (or, for the pool collector
-- and classifier, answers only inside a pool frame), never from an argument, and echoes only
-- catalog keys the industry assigns to its workspaces anyway. The caller's industry counts only
-- when its workspace is not deleted and the industry is approved.
--
-- An industry is live when it is approved, at least one workspace that is not deleted has picked
-- it, and its catalog has an enabled source. A priority industry (set by the operator) is read and
-- labelled as if live before any workspace picks it, so the first one is seeded from the pool.

-- What the pool collector and classifier work on: the enabled catalog keys of every live or
-- priority industry. A feed is the key.
-- Answers only inside a pool frame (`withPool`: app.pool on, no workspace), so tenant code cannot
-- list the catalog through it.
DROP FUNCTION IF EXISTS lookup.pool_catalog();
CREATE FUNCTION lookup.pool_catalog()
RETURNS TABLE (industry_id uuid, channel text, action text, params jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.industry_id, s.channel, s.action, s.params
  FROM public.industry_sources s
  JOIN public.industries i ON i.id = s.industry_id AND i.status = 'approved'
  WHERE s.enabled
    AND current_setting('app.pool', true) = 'on'
    AND nullif(current_setting('app.workspace_id', true), '') IS NULL
    AND (i.priority OR EXISTS (
      SELECT 1 FROM public.lead_settings ls
      JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
      WHERE ls.industry_id = s.industry_id
    ))
  ORDER BY s.industry_id, s.channel, s.action, s.params::text
$$;
REVOKE ALL ON FUNCTION lookup.pool_catalog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.pool_catalog() TO hub_app;

-- The live and priority industries (see above), inside a pool frame only.
CREATE OR REPLACE FUNCTION lookup.pool_industries()
RETURNS TABLE (industry_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT c.industry_id FROM lookup.pool_catalog() c ORDER BY 1
$$;
REVOKE ALL ON FUNCTION lookup.pool_industries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.pool_industries() TO hub_app;

-- Functions a release replaced; their callers are gone.
DROP FUNCTION IF EXISTS lookup.pool_feed_rows(text, text, jsonb, bigint, integer);
DROP FUNCTION IF EXISTS lookup.pool_feed_state(text, text, jsonb);
DROP FUNCTION IF EXISTS lookup.pool_feed_heads();
DROP FUNCTION IF EXISTS lookup.pool_seed();
DROP FUNCTION IF EXISTS lookup.industry_group_sources(uuid);
DROP FUNCTION IF EXISTS lookup.pool_seed_page(boolean);
DROP FUNCTION IF EXISTS lookup.pool_summary();
DROP FUNCTION IF EXISTS lookup.item_members_only(uuid);

-- Delivery to the caller's workspace from its industry's pool. A pool feed serves the workspace
-- when it is an enabled catalog source of the workspace's approved industry and the workspace has
-- not opted out of it. The pool's labels follow one rev order (`pool_rev_seq`, drawn under the
-- pool rev lock, so revs become visible in order).

-- The highest label rev of the caller's industry, whatever the feed or opt-out: where a
-- caught-up cursor stands. 0 while the industry has no label (or the workspace no industry).
CREATE OR REPLACE FUNCTION lookup.pool_head_rev()
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(max(l.rev), 0)
  FROM public.lead_settings ls
  JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
  JOIN public.industries i ON i.id = ls.industry_id AND i.status = 'approved'
  JOIN public.pool_item_labels l ON l.industry_id = ls.industry_id AND l.rev IS NOT NULL
  WHERE ls.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
$$;
REVOKE ALL ON FUNCTION lookup.pool_head_rev() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.pool_head_rev() TO hub_app;

-- The next page of the caller's delivery: labels after p_after_rev in rev order, of a post's
-- current text, whose post a feed serving the workspace read; each with the ids of those feeds,
-- never their keys. Every row carries head_rev (pool_head_rev() under the same snapshot); with no
-- label to serve one row comes back with only head_rev set. A page shorter than p_limit means the
-- cursor may move to head_rev. p_limit is capped at 50.
CREATE OR REPLACE FUNCTION lookup.pool_delivery(p_after_rev bigint, p_limit integer)
RETURNS TABLE (
  channel text, native_id text, url text, author text, text text, posted_at timestamptz, raw jsonb,
  topics jsonb, industry_match boolean, model text, rev bigint, pool_feed_ids uuid[], head_rev bigint
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH ws AS (SELECT ls.workspace_id, ls.industry_id
    FROM public.lead_settings ls
    JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
    JOIN public.industries i ON i.id = ls.industry_id AND i.status = 'approved'
    WHERE ls.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid),
  feeds AS (
    SELECT DISTINCT f.id
    FROM ws
    JOIN public.industry_sources s ON s.industry_id = ws.industry_id AND s.enabled
    JOIN public.pool_feeds f ON f.channel = s.channel AND f.action = s.action AND f.params = s.params
    WHERE NOT EXISTS (
      SELECT 1 FROM public.pool_feed_optouts x
      WHERE x.workspace_id = ws.workspace_id AND x.channel = f.channel AND x.action = f.action AND x.params = f.params)
  ),
  head AS (
    SELECT coalesce(max(l.rev), 0) AS rev
    FROM ws JOIN public.pool_item_labels l ON l.industry_id = ws.industry_id AND l.rev IS NOT NULL
  ),
  page AS (
    SELECT i.channel, i.native_id, i.url, i.author, i.text, i.posted_at, i.raw,
           l.topics, l.industry_match, l.model, l.rev,
           array(SELECT pf.feed_id FROM public.pool_item_feeds pf JOIN feeds ON feeds.id = pf.feed_id
                 WHERE pf.pool_item_id = i.id ORDER BY pf.feed_id) AS pool_feed_ids
    FROM ws
    JOIN public.pool_item_labels l ON l.industry_id = ws.industry_id AND l.rev > p_after_rev
    JOIN public.pool_items i ON i.id = l.pool_item_id AND i.text_rev = l.text_rev
    WHERE EXISTS (SELECT 1 FROM public.pool_item_feeds pf JOIN feeds ON feeds.id = pf.feed_id WHERE pf.pool_item_id = i.id)
    ORDER BY l.rev
    LIMIT least(greatest(coalesce(p_limit, 0), 0), 50)
  )
  SELECT page.channel, page.native_id, page.url, page.author, page.text, page.posted_at, page.raw,
         page.topics, page.industry_match, page.model, page.rev, page.pool_feed_ids, head.rev
  FROM head LEFT JOIN page ON true
  ORDER BY page.rev NULLS FIRST
$$;
REVOKE ALL ON FUNCTION lookup.pool_delivery(bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.pool_delivery(bigint, integer) TO hub_app;

-- What a workspace is seeded with when it picks its industry: the 30 newest posts of the last 7
-- days the pool labelled as matching the industry (labels of the current text only), that a feed
-- serving the workspace read, each with the ids of those feeds.
CREATE OR REPLACE FUNCTION lookup.pool_seed_page()
RETURNS TABLE (
  channel text, native_id text, url text, author text, text text, posted_at timestamptz, raw jsonb,
  topics jsonb, industry_match boolean, model text, rev bigint, pool_feed_ids uuid[]
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH ws AS (SELECT ls.workspace_id, ls.industry_id
    FROM public.lead_settings ls
    JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
    JOIN public.industries i ON i.id = ls.industry_id AND i.status = 'approved'
    WHERE ls.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid),
  feeds AS (
    SELECT DISTINCT f.id
    FROM ws
    JOIN public.industry_sources s ON s.industry_id = ws.industry_id AND s.enabled
    JOIN public.pool_feeds f ON f.channel = s.channel AND f.action = s.action AND f.params = s.params
    WHERE NOT EXISTS (
      SELECT 1 FROM public.pool_feed_optouts x
      WHERE x.workspace_id = ws.workspace_id AND x.channel = f.channel AND x.action = f.action AND x.params = f.params)
  ),
  matching AS (
    SELECT i.channel, i.native_id, i.url, i.author, i.text, i.posted_at, i.raw, i.first_seen_at,
           l.topics, l.industry_match, l.model, l.rev,
           array_agg(feeds.id ORDER BY feeds.id) AS pool_feed_ids
    FROM ws
    JOIN public.pool_item_labels l ON l.industry_id = ws.industry_id AND l.industry_match AND l.rev IS NOT NULL
    JOIN public.pool_items i ON i.id = l.pool_item_id AND i.text_rev = l.text_rev
    JOIN public.pool_item_feeds pf ON pf.pool_item_id = i.id
    JOIN feeds ON feeds.id = pf.feed_id
    WHERE coalesce(i.posted_at, i.first_seen_at) > now() - interval '7 days'
    GROUP BY i.id, l.pool_item_id, l.industry_id
  )
  SELECT m.channel, m.native_id, m.url, m.author, m.text, m.posted_at, m.raw,
         m.topics, m.industry_match, m.model, m.rev, m.pool_feed_ids
  FROM matching m
  ORDER BY coalesce(m.posted_at, m.first_seen_at) DESC, m.rev DESC
  LIMIT 30
$$;
REVOKE ALL ON FUNCTION lookup.pool_seed_page() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.pool_seed_page() TO hub_app;

-- What the system reads for the caller's workspace, by kind and nothing more (no key, name or
-- link): the enabled catalog sources of its approved industry it has not opted out of. `sources`
-- counts them, `ready` those the pool has read successfully at least once.
CREATE FUNCTION lookup.pool_summary()
RETURNS TABLE (channel text, action text, sources integer, ready integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH ws AS (SELECT ls.workspace_id, ls.industry_id
    FROM public.lead_settings ls
    JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
    JOIN public.industries i ON i.id = ls.industry_id AND i.status = 'approved'
    WHERE ls.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid),
  listed AS (
    SELECT s.channel, s.action,
           EXISTS (
             SELECT 1 FROM public.pool_feeds f
             WHERE f.channel = s.channel AND f.action = s.action AND f.params = s.params
               AND ((f.last_fetched IS NOT NULL AND f.last_error_code IS NULL)
                    OR EXISTS (SELECT 1 FROM public.pool_item_feeds pf WHERE pf.feed_id = f.id))) AS ready
    FROM ws
    JOIN public.industry_sources s ON s.industry_id = ws.industry_id AND s.enabled
    WHERE NOT EXISTS (
      SELECT 1 FROM public.pool_feed_optouts x
      WHERE x.workspace_id = ws.workspace_id AND x.channel = s.channel AND x.action = s.action AND x.params = s.params)
  )
  SELECT channel, action, count(*)::integer, count(*) FILTER (WHERE ready)::integer
  FROM listed
  GROUP BY channel, action
  ORDER BY channel, action
$$;
REVOKE ALL ON FUNCTION lookup.pool_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.pool_summary() TO hub_app;

-- Facebook group discovery. The hub finds public groups for live industries and keeps the ones
-- it admitted in the industry catalog, marked `created_by = 'discovery'`. Discovery writes only
-- through the two functions below, inside a pool frame, and never touches a row an operator added.
-- The pool-frame check is the one of pool_catalog().

-- Adds the group to the industry's catalog as an enabled discovery row, or switches a disabled
-- discovery row back on. True when the catalog changed; false when the industry is not approved,
-- the group is already listed and enabled, or an operator's row lists it (enabled or not).
CREATE OR REPLACE FUNCTION lookup.admit_group_source(p_industry_id uuid, p_group text, p_note text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_params jsonb := jsonb_build_object('group', p_group);
  v_created_by text;
  v_enabled boolean;
BEGIN
  IF NOT (current_setting('app.pool', true) = 'on' AND nullif(current_setting('app.workspace_id', true), '') IS NULL) THEN
    RAISE EXCEPTION 'admit_group_source runs in a pool frame only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_group IS NULL OR p_group !~ '^[a-z0-9._-]{2,100}$' THEN
    RAISE EXCEPTION 'not a group key: %', p_group USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.industries i WHERE i.id = p_industry_id AND i.status = 'approved') THEN
    RETURN false;
  END IF;
  SELECT s.created_by, s.enabled INTO v_created_by, v_enabled
  FROM public.industry_sources s
  WHERE s.industry_id = p_industry_id AND s.channel = 'facebook' AND s.action = 'group' AND s.params = v_params
  FOR UPDATE;
  IF FOUND THEN
    IF v_created_by <> 'discovery' OR v_enabled THEN
      RETURN false;
    END IF;
    UPDATE public.industry_sources s SET enabled = true, note = p_note
    WHERE s.industry_id = p_industry_id AND s.channel = 'facebook' AND s.action = 'group' AND s.params = v_params;
    RETURN true;
  END IF;
  INSERT INTO public.industry_sources (industry_id, channel, action, params, note, enabled, created_by)
  VALUES (p_industry_id, 'facebook', 'group', v_params, p_note, true, 'discovery')
  ON CONFLICT (industry_id, channel, action, params) DO NOTHING;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION lookup.admit_group_source(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.admit_group_source(uuid, text, text) TO hub_app;

-- Switches off an enabled discovery row of the industry. True when it did; an operator's row is
-- never changed.
CREATE OR REPLACE FUNCTION lookup.retire_group_source(p_industry_id uuid, p_group text, p_note text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT (current_setting('app.pool', true) = 'on' AND nullif(current_setting('app.workspace_id', true), '') IS NULL) THEN
    RAISE EXCEPTION 'retire_group_source runs in a pool frame only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.industry_sources s SET enabled = false, note = p_note
  WHERE s.industry_id = p_industry_id AND s.channel = 'facebook' AND s.action = 'group'
    AND s.params = jsonb_build_object('group', p_group) AND s.created_by = 'discovery' AND s.enabled;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION lookup.retire_group_source(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.retire_group_source(uuid, text, text) TO hub_app;

-- The names discovery read for the Facebook groups asked for (keys lower-cased), for the hub to
-- label a workspace's source of a group with. The candidates themselves are closed to workspaces:
-- this answers the keys given and the public name only, cut to the length of a source label.
CREATE OR REPLACE FUNCTION lookup.group_titles(p_keys text[])
RETURNS TABLE (group_key text, title text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT c.group_key, left(btrim(c.title), 100)
  FROM public.group_candidates c
  WHERE c.channel = 'facebook' AND c.group_key = ANY (p_keys) AND btrim(c.title) <> ''
$$;
REVOKE ALL ON FUNCTION lookup.group_titles(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.group_titles(text[]) TO hub_app;

-- Every Facebook group row of every industry's catalog, enabled or not, whoever added it: for
-- discovery to skip groups already listed, count its own enabled rows against the capacity, and
-- find the rows due for review. Keys only, lower-cased. Pool frame only.
CREATE OR REPLACE FUNCTION lookup.catalog_groups()
RETURNS TABLE (industry_id uuid, group_key text, created_by text, enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.industry_id, lower(s.params->>'group'), s.created_by, s.enabled
  FROM public.industry_sources s
  WHERE s.channel = 'facebook' AND s.action = 'group' AND s.params ? 'group'
    AND current_setting('app.pool', true) = 'on'
    AND nullif(current_setting('app.workspace_id', true), '') IS NULL
  ORDER BY 1, 2
$$;
REVOKE ALL ON FUNCTION lookup.catalog_groups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.catalog_groups() TO hub_app;

-- The approved industries at least one workspace that is not deleted has picked, whether or not
-- their catalog has a source yet (pool_industries() leaves those out). Pool frame only.
CREATE OR REPLACE FUNCTION lookup.live_industries()
RETURNS TABLE (industry_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT i.id
  FROM public.industries i
  WHERE i.status = 'approved'
    AND current_setting('app.pool', true) = 'on'
    AND nullif(current_setting('app.workspace_id', true), '') IS NULL
    AND EXISTS (
      SELECT 1 FROM public.lead_settings ls
      JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
      WHERE ls.industry_id = i.id
    )
  ORDER BY i.id
$$;
REVOKE ALL ON FUNCTION lookup.live_industries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.live_industries() TO hub_app;

-- What group discovery searches and scores for: the live industries and the approved priority
-- ones, whether or not a workspace has picked them yet (`live` says which). Pool frame only.
CREATE OR REPLACE FUNCTION lookup.discovery_industries()
RETURNS TABLE (industry_id uuid, live boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT i.id, EXISTS (
      SELECT 1 FROM public.lead_settings ls
      JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
      WHERE ls.industry_id = i.id
    )
  FROM public.industries i
  WHERE i.status = 'approved'
    AND current_setting('app.pool', true) = 'on'
    AND nullif(current_setting('app.workspace_id', true), '') IS NULL
    AND (i.priority OR EXISTS (
      SELECT 1 FROM public.lead_settings ls
      JOIN public.organization o ON o.id = ls.workspace_id AND o.deleted_at IS NULL
      WHERE ls.industry_id = i.id
    ))
  ORDER BY i.id
$$;
REVOKE ALL ON FUNCTION lookup.discovery_industries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.discovery_industries() TO hub_app;

-- The keys of Facebook groups whose posts reached a workspace through a signed-in (account) read
-- after p_since, parsed from the post links, lower-cased and de-duplicated. The key only: no
-- workspace, item, author or text crosses over. Pool frame only.
CREATE OR REPLACE FUNCTION lookup.feed_seen_groups(p_since timestamptz)
RETURNS TABLE (group_key text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT k.group_key
  FROM public.item_sources isrc
  JOIN public.sources s
    ON s.id = isrc.source_id AND s.workspace_id = isrc.workspace_id AND s.channel = 'facebook' AND s.backend = 'account'
  JOIN public.items i ON i.id = isrc.item_id AND i.workspace_id = isrc.workspace_id
  JOIN public.organization o ON o.id = isrc.workspace_id AND o.deleted_at IS NULL
  CROSS JOIN LATERAL (
    SELECT lower(substring(i.url FROM 'facebook\.com/groups/([A-Za-z0-9._-]{2,100})(?:[/?#]|$)')) AS group_key
  ) k
  WHERE isrc.first_seen_at > p_since
    AND k.group_key IS NOT NULL
    AND current_setting('app.pool', true) = 'on'
    AND nullif(current_setting('app.workspace_id', true), '') IS NULL
  ORDER BY 1
$$;
REVOKE ALL ON FUNCTION lookup.feed_seen_groups(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.feed_seen_groups(timestamptz) TO hub_app;

-- How many leads workspaces of the industry got since p_since from posts the pool's feed of the
-- group served them: one number, for the weekly review of a discovered group. Pool frame only.
CREATE OR REPLACE FUNCTION lookup.group_feed_leads(p_industry_id uuid, p_group text, p_since timestamptz)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(DISTINCT l.id)::integer
  FROM public.leads l
  JOIN public.lead_settings ls ON ls.workspace_id = l.workspace_id AND ls.industry_id = p_industry_id
  JOIN public.organization o ON o.id = l.workspace_id AND o.deleted_at IS NULL
  JOIN public.item_pool_feeds ipf ON ipf.item_id = l.item_id AND ipf.workspace_id = l.workspace_id
  JOIN public.pool_feeds f
    ON f.id = ipf.pool_feed_id AND f.channel = 'facebook' AND f.action = 'group'
   AND f.params = jsonb_build_object('group', p_group)
  WHERE l.detected_at > p_since
    AND current_setting('app.pool', true) = 'on'
    AND nullif(current_setting('app.workspace_id', true), '') IS NULL
$$;
REVOKE ALL ON FUNCTION lookup.group_feed_leads(uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup.group_feed_leads(uuid, text, timestamptz) TO hub_app;

RESET ROLE;
