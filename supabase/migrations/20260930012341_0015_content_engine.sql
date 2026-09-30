-- =============================================================================
-- 0015 — Content Engine: content_items fields and rules
--
-- The Content Engine (lib/content) turns the active strategy into planned
-- content_items. What changes here:
--  1. New fields: objective (closed set), concept, script (reel script /
--     story frames), service_id (tenant-safe composite FK to services) and
--     planned_date (the day the piece is planned for; scheduled_at stays the
--     publishing time of the future scheduler).
--  2. Size CHECKs (the app limits in lib/content/constants.ts are equal or
--     stricter).
--  3. Lifecycle for user writes (auth.uid() present):
--     * every new content item starts as `draft` — AI or manual;
--     * users never publish: entering `published` and writing published_at
--       belong to the backend publisher (service role), which does not exist
--       yet. Approval rules of 0007/0008 are unchanged.
-- content_items has no rows yet: nothing to migrate.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Fields
-- -----------------------------------------------------------------------------
-- Target for the tenant-safe composite foreign key below.
alter table public.services
  add constraint services_id_organization_id_key unique (id, organization_id);

alter table public.content_items
  add column objective    text,
  add column concept      text,
  add column script       text,
  add column service_id   uuid,
  add column planned_date date,
  add constraint content_items_objective_check
    check (objective in ('reach', 'engagement', 'authority', 'conversion', 'relationship')),
  add constraint content_items_service_fk foreign key (service_id, organization_id)
    references public.services (id, organization_id)
    on delete set null (service_id);

create index content_items_service_idx
  on public.content_items (service_id, organization_id)
  where service_id is not null;
create index content_items_org_planned_idx
  on public.content_items (organization_id, planned_date)
  where planned_date is not null;

grant update (objective, concept, script, service_id, planned_date) on public.content_items to authenticated;

-- -----------------------------------------------------------------------------
-- 2. Size limits
-- -----------------------------------------------------------------------------
alter table public.content_items
  add constraint content_items_title_length check (char_length(btrim(title)) between 1 and 200),
  add constraint content_items_topic_length check (char_length(topic) <= 200),
  add constraint content_items_pillar_length check (char_length(pillar) <= 60),
  add constraint content_items_concept_length check (char_length(concept) <= 1000),
  add constraint content_items_caption_length check (char_length(caption) <= 2200),
  add constraint content_items_script_length check (char_length(script) <= 4000),
  add constraint content_items_cta_length check (char_length(cta) <= 300),
  add constraint content_items_visual_brief_length check (char_length(visual_brief) <= 1000),
  add constraint content_items_content_hash_format check (content_hash ~ '^[0-9a-f]{16,128}$'),
  add constraint content_items_generation_meta_size check (octet_length(generation_meta::text) <= 8192);

-- -----------------------------------------------------------------------------
-- 3. Lifecycle
-- -----------------------------------------------------------------------------
create or replace function private.enforce_content_lifecycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Backend writes without a user (service role: the future publisher) are trusted.
  if (select auth.uid()) is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.published_at is not null then
      raise exception 'New content starts as a draft' using errcode = '23514';
    end if;
    return new;
  end if;

  if (new.status = 'published' and old.status <> 'published')
     or new.published_at is distinct from old.published_at then
    raise exception 'Content is published by the publisher, not by users' using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_content_lifecycle() from public;

create trigger content_items_enforce_lifecycle
  before insert or update on public.content_items
  for each row execute function private.enforce_content_lifecycle();

-- Defense in depth: clients cannot even attempt to write the publishing time.
revoke update (published_at) on public.content_items from authenticated;
