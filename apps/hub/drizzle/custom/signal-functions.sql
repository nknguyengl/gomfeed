-- The signal log's only writer. Applied by `hub migrate` after the drizzle migrations, in one
-- transaction, as hub_owner; re-applied whenever this file changes (CREATE OR REPLACE; DROP first
-- when the signature changes). Same rules as lookup-functions.sql: owned by hub_lookup
-- (BYPASSRLS), SET search_path, EXECUTE only for the roles that emit.

-- Column grant by the table owner (hub_owner), before switching role. The identity column fills
-- `id`; RETURNING reads only what NOTIFY carries.
GRANT INSERT (at, kind, severity, workspace_id, industry_id, channel, payload) ON public.signal_events TO hub_lookup;
GRANT SELECT (id, at) ON public.signal_events TO hub_lookup;

SET LOCAL ROLE hub_lookup;

GRANT USAGE ON SCHEMA signals TO hub_app, hub_system;

-- Writes one signal and NOTIFYs `hub_signals` with the whole signal (payload fields, kind,
-- severity, id, at) in the caller's transaction: a rolled-back job leaves no row and sends
-- nothing. The caller has checked the signal against the contract; the payload is capped so the
-- NOTIFY stays under Postgres' 8000-byte limit.
CREATE OR REPLACE FUNCTION signals.emit(
  p_kind text,
  p_severity text,
  p_workspace_id uuid,
  p_industry_id uuid,
  p_channel text,
  p_payload jsonb
) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id bigint;
  v_at timestamptz;
BEGIN
  IF octet_length(p_payload::text) > 6000 THEN
    RAISE EXCEPTION 'signal payload too large (% bytes)', octet_length(p_payload::text) USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.signal_events (kind, severity, workspace_id, industry_id, channel, payload)
  VALUES (p_kind, p_severity, p_workspace_id, p_industry_id, p_channel, p_payload)
  RETURNING id, at INTO v_id, v_at;
  PERFORM pg_notify(
    'hub_signals',
    (p_payload || jsonb_build_object(
      'kind', p_kind,
      'severity', p_severity,
      'id', v_id,
      'at', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ))::text
  );
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION signals.emit(text, text, uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signals.emit(text, text, uuid, uuid, text, jsonb) TO hub_app, hub_system;

RESET ROLE;
