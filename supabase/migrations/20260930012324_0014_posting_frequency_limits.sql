-- =============================================================================
-- 0014 — organization_settings.posting_frequency: shape and limits
--
-- /settings now edits the weekly frequency, and the Content Engine plans its
-- slots from it. The app validates every save (lib/settings/validation.ts);
-- this CHECK is the database-side bound for direct Data API writes:
--  * exactly the keys posts, stories, reels, each a JSON integer;
--  * posts 0–7, stories 0–14, reels 0–7 per week, at least 1 in total.
-- Keep in sync with lib/settings/constants.ts (app limits are equal).
-- Writes stay owner/admin only (policies of migration 0004).
-- =============================================================================

create or replace function private.is_valid_posting_frequency(value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(value) <> 'object'
      or not (value ?& array['posts', 'stories', 'reels'])
      or (value - array['posts', 'stories', 'reels']) <> '{}'::jsonb
      or jsonb_typeof(value -> 'posts') <> 'number'
      or jsonb_typeof(value -> 'stories') <> 'number'
      or jsonb_typeof(value -> 'reels') <> 'number'
      or (value ->> 'posts') !~ '^[0-9]{1,3}$'
      or (value ->> 'stories') !~ '^[0-9]{1,3}$'
      or (value ->> 'reels') !~ '^[0-9]{1,3}$'
    then false
    else (value ->> 'posts')::int between 0 and 7
     and (value ->> 'stories')::int between 0 and 14
     and (value ->> 'reels')::int between 0 and 7
     and (value ->> 'posts')::int + (value ->> 'stories')::int + (value ->> 'reels')::int >= 1
  end;
$$;

-- Evaluated for API writes too: the API roles must be able to execute it.
revoke all on function private.is_valid_posting_frequency(jsonb) from public;
grant execute on function private.is_valid_posting_frequency(jsonb) to authenticated, service_role;

-- Rows written before this rule go back to the defaults when out of shape.
update public.organization_settings
   set posting_frequency = '{"posts": 3, "stories": 4, "reels": 1}'::jsonb
 where not private.is_valid_posting_frequency(posting_frequency);

alter table public.organization_settings
  add constraint organization_settings_posting_frequency_valid
    check (private.is_valid_posting_frequency(posting_frequency));
