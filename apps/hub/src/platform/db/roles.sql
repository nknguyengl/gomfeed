-- Database role bootstrap. Run once per database by a superuser, outside drizzle-kit and before
-- `hub migrate`. Idempotent: safe to re-run. Login passwords are not set here; the bootstrap
-- runner sets them afterwards (e.g. `ALTER ROLE hub_app PASSWORD :'app_password'` in psql).
--
--   hub_owner   runs migrations and owns the tables (RLS still applies to it: FORCE).
--   hub_app     long-running hub; no BYPASSRLS, sees only the workspace set by withTenant.
--   hub_system  BYPASSRLS; only for withSystem (system admin, data migrations).
--   hub_lookup  NOLOGIN BYPASSRLS; owns schema `lookup` and its SECURITY DEFINER functions.
--   hub_backup  NOLOGIN BYPASSRLS read-only; `hub migrate` runs pg_dump with --role=hub_backup,
--               because the owner itself sees 0 rows under FORCE RLS.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hub_owner') THEN
    CREATE ROLE hub_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hub_app') THEN
    CREATE ROLE hub_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hub_system') THEN
    CREATE ROLE hub_system LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hub_lookup') THEN
    CREATE ROLE hub_lookup NOLOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hub_backup') THEN
    CREATE ROLE hub_backup NOLOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  -- The drizzle migrator creates schema `drizzle` for its bookkeeping table.
  EXECUTE format('GRANT CREATE ON DATABASE %I TO hub_owner', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO hub_owner, hub_app, hub_system', current_database());
END
$$;

-- Since PG 15 PUBLIC has no CREATE on `public`; make it explicit for older clusters too.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO hub_owner;
GRANT USAGE ON SCHEMA public TO hub_app, hub_system, hub_lookup;

-- Tables created by hub_owner get plain DML for the runtime roles; RLS decides which rows.
ALTER DEFAULT PRIVILEGES FOR ROLE hub_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hub_app, hub_system;
ALTER DEFAULT PRIVILEGES FOR ROLE hub_owner IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO hub_app, hub_system;
-- Functions are EXECUTE-able by PUBLIC by default; every function must opt in explicitly.
ALTER DEFAULT PRIVILEGES FOR ROLE hub_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE hub_lookup REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Pre-tenant lookups: schema owned by hub_lookup. hub_app may only call functions in it.
-- hub_owner can SET ROLE hub_lookup to (re)create them during `hub migrate`, but does not inherit
-- its privileges, so nobody but hub_lookup holds CREATE on the schema.
CREATE SCHEMA IF NOT EXISTS lookup AUTHORIZATION hub_lookup;
REVOKE ALL ON SCHEMA lookup FROM PUBLIC;
GRANT USAGE ON SCHEMA lookup TO hub_app;
GRANT hub_lookup TO hub_owner WITH INHERIT FALSE, SET TRUE;

-- Backups: hub_owner switches to hub_backup only for pg_dump (--role).
GRANT pg_read_all_data TO hub_backup;
GRANT hub_backup TO hub_owner WITH INHERIT FALSE, SET TRUE;

-- pg-boss migrates its own tables into a schema owned by hub_app (constructed with
-- createSchema: false, so hub_app needs no CREATE on the database). No tenant data goes here.
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION hub_app;
