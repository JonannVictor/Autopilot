-- =============================================================================
-- 0016 — Content review: approved content is frozen, every change is recorded
--
-- The review flow (IA → draft → edit/regenerate → approval) needs two
-- guarantees the database can give on its own:
--  1. Approved content is not edited directly. For user writes (auth.uid()
--     present), a row in approved/scheduled/published keeps its content
--     columns; only its status may change (e.g. approved → draft, the
--     explicit "reopen for review", which also clears the approval — 0008).
--     Referential actions (a deleted service or strategy nulling its link)
--     run nested (pg_trigger_depth() > 1) and pass.
--  2. History: content_item_versions gets one row per meaningful change,
--     written ONLY by a trigger (security definer); users can read their
--     organization's history and cannot write it. Each row keeps the event
--     (generated, created, edited, regenerated, rescheduled, approved,
--     reopened), who did it, the fields that changed and a snapshot of the
--     content, so what the AI wrote and what people changed stays known.
-- content_items has no rows yet: nothing to backfill.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Snapshot of the content columns (what is reviewed and approved)
-- -----------------------------------------------------------------------------
create or replace function private.content_snapshot(c public.content_items)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'type', c.type,
    'pillar', c.pillar,
    'topic', c.topic,
    'objective', c.objective,
    'service_id', c.service_id,
    'concept', c.concept,
    'title', c.title,
    'caption', c.caption,
    'script', c.script,
    'cta', c.cta,
    'visual_brief', c.visual_brief,
    'planned_date', c.planned_date
  );
$$;

revoke all on function private.content_snapshot(public.content_items) from public;
-- Called by the (security invoker) frozen-content trigger below.
grant execute on function private.content_snapshot(public.content_items) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1. Approved content is frozen for users
-- -----------------------------------------------------------------------------
create or replace function private.enforce_content_frozen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Backend writes (service role) and referential actions are trusted.
  if (select auth.uid()) is null or pg_trigger_depth() > 1 then
    return new;
  end if;

  if old.status in ('approved', 'scheduled', 'published') and (
       private.content_snapshot(old) is distinct from private.content_snapshot(new)
       or old.platform is distinct from new.platform
       or old.strategy_id is distinct from new.strategy_id
       or old.content_hash is distinct from new.content_hash
       or old.generation_meta is distinct from new.generation_meta
     )
  then
    raise exception 'Approved content cannot be edited: reopen it for review first'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_content_frozen() from public;

create trigger content_items_enforce_frozen
  before update on public.content_items
  for each row execute function private.enforce_content_frozen();

-- -----------------------------------------------------------------------------
-- 2. History
-- -----------------------------------------------------------------------------
create table public.content_item_versions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  content_id      uuid not null,
  version         integer not null check (version > 0),
  event           text not null check (event in (
                    'generated', 'created', 'edited', 'regenerated', 'rescheduled', 'approved', 'reopened'
                  )),
  status          text not null,
  changed_fields  text[] not null default '{}',
  snapshot        jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (content_id, version),
  foreign key (content_id, organization_id)
    references public.content_items (id, organization_id)
    on delete cascade
);

create index content_item_versions_content_idx
  on public.content_item_versions (content_id, organization_id);
create index content_item_versions_org_created_idx
  on public.content_item_versions (organization_id, created_at desc);
create index content_item_versions_created_by_idx
  on public.content_item_versions (created_by);

revoke all on public.content_item_versions from anon, authenticated;
grant all on public.content_item_versions to service_role;
grant select on public.content_item_versions to authenticated;

alter table public.content_item_versions enable row level security;

create policy "Members can view content history"
  on public.content_item_versions for select
  to authenticated
  using (private.is_org_member(organization_id));

create or replace function private.record_content_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old     jsonb;
  v_new     jsonb := private.content_snapshot(new);
  v_changed text[] := '{}';
  v_events  text[] := '{}';
  v_event   text;
  v_version integer;
begin
  if tg_op = 'INSERT' then
    v_events := array[case when new.generation_meta ->> 'source' = 'ai' then 'generated' else 'created' end];
  else
    v_old := private.content_snapshot(old);
    select coalesce(array_agg(n.key order by n.key), '{}')
      into v_changed
      from jsonb_each(v_new) as n
     where n.value is distinct from v_old -> n.key;

    if cardinality(v_changed) > 0 then
      if new.generation_meta ->> 'regeneratedAt' is distinct from old.generation_meta ->> 'regeneratedAt' then
        v_events := v_events || 'regenerated'::text;
      elsif v_changed = array['planned_date'] then
        v_events := v_events || 'rescheduled'::text;
      else
        v_events := v_events || 'edited'::text;
      end if;
    end if;

    if new.status = 'approved' and old.status not in ('approved', 'scheduled', 'published') then
      v_events := v_events || 'approved'::text;
    elsif old.status in ('approved', 'scheduled', 'published') and new.status in ('draft', 'review') then
      v_events := v_events || 'reopened'::text;
    end if;
  end if;

  foreach v_event in array v_events loop
    -- The row being written is locked: versions of one content never race.
    select coalesce(max(version), 0) + 1
      into v_version
      from public.content_item_versions
     where content_id = new.id;

    insert into public.content_item_versions
      (organization_id, content_id, version, event, status, changed_fields, snapshot, created_by)
    values (
      new.organization_id, new.id, v_version, v_event, new.status,
      case when v_event in ('approved', 'reopened') then '{}' else v_changed end,
      v_new, (select auth.uid())
    );
  end loop;

  return null;
end;
$$;

revoke all on function private.record_content_version() from public;

create trigger content_items_record_version
  after insert or update on public.content_items
  for each row execute function private.record_content_version();
