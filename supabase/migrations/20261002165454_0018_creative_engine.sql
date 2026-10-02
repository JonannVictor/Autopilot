-- =============================================================================
-- 0018 — Creative Engine: content_creatives + private Storage bucket "creatives"
--
-- A piece of content (content_items) can have several creatives (images), one
-- row per version (v1, v2, v3…). Versions are never destroyed by the app: a
-- regeneration adds a version; one of them is the current one; the current
-- one can be approved. The rows disappear only with their content (cascade).
--
-- Who writes what:
--  * the backend (service role, server-side only) creates a version
--    ("generating"), completes it ("ready", with the Storage paths, provider,
--    model, cost…) or fails it ("failed", with an error code). Users never
--    insert or delete rows and never write those columns (no grant);
--  * users (authenticated) may only change `is_current` (choose the version)
--    and `status` between ready ↔ approved, under RLS + the trigger below:
--      - approving and reopening are owner/admin decisions, like content
--        approval (0007); approved_by/approved_at are stamped by the trigger;
--      - every member may choose the current version, but only an owner/admin
--        may replace an APPROVED current version;
--      - choosing a version demotes the previous current one (and clears its
--        approval) in the same statement.
--
-- Storage: bucket "creatives" (private). Paths are
--   {organization_id}/{content_id}/v{version}-{creative_id}.jpg        (final)
--   {organization_id}/{content_id}/v{version}-{creative_id}-base.jpg   (image without text/logo)
--   {organization_id}/{content_id}/v{version}-{creative_id}-preview.jpg (small preview)
-- Only the backend writes objects. Members read the objects whose first path
-- segment is their organization (signed URLs created as the user).
--
-- Content approval (content_items, 0007/0016) is unchanged: text approval and
-- creative approval are separate; "ready to publish" needs both (app rule,
-- lib/creative/readiness.ts).
-- =============================================================================

create table public.content_creatives (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  content_id         uuid not null,
  version            integer not null check (version > 0),
  status             text not null default 'generating'
                     check (status in ('generating', 'ready', 'failed', 'approved')),
  is_current         boolean not null default false,
  -- Output preset (lib/creative/presets.ts): feed post 4:5, story 9:16, reel cover 9:16.
  preset             text not null check (preset in ('feed_portrait', 'story', 'reel_cover')),
  width              integer check (width between 256 and 4096),
  height             integer check (height between 256 and 4096),
  mime_type          text check (mime_type = 'image/jpeg'),
  storage_path       text,
  base_storage_path  text,
  byte_size          integer check (byte_size > 0 and byte_size <= 10485760),
  provider           text check (char_length(provider) between 1 and 40),
  model              text check (char_length(model) between 1 and 120),
  quality            text check (quality in ('low', 'medium', 'high', 'xhigh', 'max', 'auto')),
  -- Final image prompt, built by code from the validated brief (never typed by a user).
  prompt             text check (char_length(prompt) <= 8000),
  brief              jsonb check (brief is null or (jsonb_typeof(brief) = 'object' and octet_length(brief::text) <= 16384)),
  brief_version      smallint check (brief_version > 0),
  -- USD: image + brief (each call is also in ai_generations).
  cost_usd           numeric(12, 6) check (cost_usd >= 0),
  duration_ms        integer check (duration_ms >= 0),
  -- Short code only (never a provider payload or a stack trace).
  error_code         text check (error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  -- Neutral fallbacks used for this version (e.g. no brand colors, logo not loaded).
  fallbacks          text[] not null default '{}' check (cardinality(fallbacks) <= 20),
  -- Fingerprint of the content text the creative was composed with: a different
  -- fingerprint today means the text on the image is out of date.
  source_fingerprint text check (source_fingerprint ~ '^[0-9a-f]{16,128}$'),
  approved_by        uuid references public.profiles (id) on delete set null,
  approved_at        timestamptz,
  created_by         uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  completed_at       timestamptz,

  unique (content_id, version),
  unique (id, organization_id),
  foreign key (content_id, organization_id)
    references public.content_items (id, organization_id)
    on delete cascade,

  -- A usable version has its file and its origin.
  constraint content_creatives_ready_shape check (
    status not in ('ready', 'approved') or (
      storage_path is not null and base_storage_path is not null and width is not null and height is not null
      and mime_type is not null and byte_size is not null and provider is not null and model is not null
      and completed_at is not null
    )
  ),
  constraint content_creatives_failed_shape check (status <> 'failed' or error_code is not null),
  constraint content_creatives_approval_shape check ((status = 'approved') = (approved_at is not null)),
  -- Only the current version can be approved; only a usable version can be current.
  constraint content_creatives_approved_is_current check (status <> 'approved' or is_current),
  constraint content_creatives_current_is_usable check (not is_current or status in ('ready', 'approved')),
  -- Files live under the organization and content of the row (tenant-safe paths).
  constraint content_creatives_storage_path check (
    storage_path is null or storage_path =
      organization_id::text || '/' || content_id::text || '/v' || version::text || '-' || id::text || '.jpg'
  ),
  constraint content_creatives_base_storage_path check (
    base_storage_path is null or base_storage_path =
      organization_id::text || '/' || content_id::text || '/v' || version::text || '-' || id::text || '-base.jpg'
  )
);

comment on table public.content_creatives is
  'Creative (image) versions of a content item. Written by the backend (service_role); users only choose the current version and approve/reopen it (owner/admin).';

-- At most one current version and one generation in progress per content.
create unique index content_creatives_one_current_idx
  on public.content_creatives (content_id) where is_current;
create unique index content_creatives_one_generating_idx
  on public.content_creatives (content_id) where status = 'generating';
-- Listing an organization's creatives (and the RLS filter).
create index content_creatives_org_created_idx
  on public.content_creatives (organization_id, created_at desc);
-- FK indexes (profile deletion sets them to null). (content_id, organization_id)
-- lookups are served by unique (content_id, version).
create index content_creatives_created_by_idx on public.content_creatives (created_by);
create index content_creatives_approved_by_idx on public.content_creatives (approved_by);

create trigger content_creatives_set_updated_at
  before update on public.content_creatives
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- Review rules for user writes (auth.uid() present). Backend writes (service
-- role) and the nested demotion below (pg_trigger_depth() > 1) are trusted.
-- SECURITY DEFINER only so the demotion of the previous current version is
-- not blocked by RLS/column grants: every decision is checked here first.
-- -----------------------------------------------------------------------------
create or replace function private.enforce_creative_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id   uuid := (select auth.uid());
  v_manager   boolean;
  v_previous  public.content_creatives%rowtype;
begin
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  if v_user_id is not null then
    v_manager := private.has_org_role(old.organization_id, array['owner', 'admin']);

    -- Status: only ready <-> approved, only by owners/admins.
    if new.status is distinct from old.status then
      if not v_manager then
        raise exception 'Only owners and admins can approve or reopen a creative'
          using errcode = '42501';
      end if;
      if old.status = 'ready' and new.status = 'approved' then
        new.approved_by := v_user_id;
        new.approved_at := now();
      elsif old.status = 'approved' and new.status = 'ready' then
        new.approved_by := null;
        new.approved_at := null;
      else
        raise exception 'Invalid creative status change'
          using errcode = '23514', hint = 'creative_invalid_status_change';
      end if;
    elsif new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at then
      raise exception 'The approval is stamped by the database' using errcode = '42501';
    end if;

    -- Current version: chosen, never just unset (choose another one instead).
    if old.is_current and not new.is_current then
      raise exception 'Choose another version to replace the current one'
        using errcode = '23514', hint = 'creative_unset_current';
    end if;
  end if;

  -- Choosing this version demotes the previous current one (user or backend).
  if new.is_current and not old.is_current then
    if new.status not in ('ready', 'approved') then
      raise exception 'Only a finished creative can be the current version'
        using errcode = '23514', hint = 'creative_not_ready';
    end if;

    select * into v_previous
      from public.content_creatives
     where content_id = new.content_id and is_current and id <> new.id
     for update;

    if found then
      if v_previous.status = 'approved' and v_user_id is not null and not v_manager then
        raise exception 'Only owners and admins can replace an approved creative'
          using errcode = '42501', hint = 'creative_current_approved';
      end if;
      update public.content_creatives
         set is_current = false,
             status = case when status = 'approved' then 'ready' else status end,
             approved_by = case when status = 'approved' then null else approved_by end,
             approved_at = case when status = 'approved' then null else approved_at end
       where id = v_previous.id;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_creative_review() from public;

create trigger content_creatives_enforce_review
  before update on public.content_creatives
  for each row execute function private.enforce_creative_review();

-- -----------------------------------------------------------------------------
-- Privileges: read for members; users update only is_current/status; every
-- other write belongs to the backend (service_role).
-- -----------------------------------------------------------------------------
revoke all on public.content_creatives from anon, authenticated;
grant all on public.content_creatives to service_role;
grant select on public.content_creatives to authenticated;
grant update (is_current, status) on public.content_creatives to authenticated;

alter table public.content_creatives enable row level security;

create policy "Members can view creatives"
  on public.content_creatives for select
  to authenticated
  using (private.is_org_member(organization_id));

-- Fine-grained rules (who approves, which transitions) are in the trigger above.
create policy "Members can review creatives"
  on public.content_creatives for update
  to authenticated
  using (private.is_org_member(organization_id))
  with check (private.is_org_member(organization_id));

-- No insert/delete policies: versions are created by the backend and removed
-- only with their content (cascade).

-- -----------------------------------------------------------------------------
-- Storage: private bucket, read by members of the organization in the path
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('creatives', 'creatives', false, 10485760, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Organization of a Storage object path ("{organization_id}/…"), or null when
-- the first segment is not a uuid (never a cast error inside a policy).
create or replace function private.storage_object_organization(object_name text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when split_part(object_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then split_part(object_name, '/', 1)::uuid
  end;
$$;

revoke all on function private.storage_object_organization(text) from public;
grant execute on function private.storage_object_organization(text) to authenticated, service_role;

create policy "Members can read their organization's creatives"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'creatives'
    and private.is_org_member(private.storage_object_organization(name))
  );

-- No insert/update/delete policies on "creatives" for users: only the backend
-- (service role) writes and removes creative files.
