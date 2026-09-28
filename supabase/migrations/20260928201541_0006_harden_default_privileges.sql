-- =============================================================================
-- 0006 — Harden default privileges
--
-- Supabase's defaults grant anon/authenticated full access to every new table,
-- sequence and function that `postgres` creates in `public`, and Postgres
-- itself grants EXECUTE to PUBLIC on every new function. A future migration
-- that forgets its REVOKE would therefore expose the object via the Data API.
--
-- After this migration, new objects created by `postgres` (migrations, SQL
-- editor, MCP) start closed: only postgres and service_role have access, and
-- every grant to anon/authenticated must be explicit — as 0001–0005 already do.
--
-- Existing objects and their grants are NOT changed. Objects created by
-- Supabase-managed roles (supabase_admin, supabase_auth_admin, ...) are not
-- affected, so Auth, Storage and Realtime keep working.
-- =============================================================================

-- Tables, sequences and functions in `public`: stop auto-granting to the API roles.
-- (service_role keeps its default grants for trusted backend jobs.)
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;

-- EXECUTE to PUBLIC is a global built-in default: it can only be revoked
-- globally (a per-schema REVOKE cannot remove it). This closes new functions in
-- every schema created by postgres, including `private`.
alter default privileges for role postgres
  revoke execute on functions from public;

-- ...except in `extensions`, where postgres owns installed extensions
-- (pgcrypto, uuid-ossp, future pgvector...). Their functions and operators must
-- stay callable by every role, exactly as before this migration.
alter default privileges for role postgres in schema extensions
  grant execute on functions to public;
