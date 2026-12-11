-- =============================================================================
-- 0027 — Reversible archive flag for published content
--
-- Archiving only changes content_items.status. The publication row, media
-- identifiers, timestamps and approved content snapshot remain untouched.
-- Only owners/admins can perform the transition (RLS 0007); this migration
-- preserves the original approval metadata while archived.
-- =============================================================================

alter table public.content_items
  drop constraint content_items_status_check,
  add constraint content_items_status_check
    check (status in ('draft', 'review', 'approved', 'scheduled', 'published', 'archived', 'rejected'));

-- The existing lifecycle rule normally reserves published for the publisher.
-- Restoring an archived row is the sole user-side exception: its publication
-- already exists and published_at is deliberately left unchanged.
create or replace function private.enforce_content_lifecycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.published_at is not null then
      raise exception 'New content starts as a draft' using errcode = '23514';
    end if;
    return new;
  end if;

  if (new.status = 'published' and old.status not in ('published', 'archived'))
     or new.published_at is distinct from old.published_at then
    raise exception 'Content is published by the publisher, not by users' using errcode = '23514';
  end if;

  return new;
end;
$$;

create or replace function private.enforce_content_approval()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    return new;
  end if;

  if new.status in ('approved', 'scheduled', 'published', 'archived') then
    if tg_op = 'UPDATE'
       and old.status in ('approved', 'scheduled', 'published', 'archived')
       and old.approved_at is not null
    then
      -- Preserve the original approval through publish → archive → restore.
      new.approved_by := old.approved_by;
      new.approved_at := old.approved_at;
    elsif new.status = 'approved' then
      new.approved_by := v_user_id;
      new.approved_at := now();
    else
      raise exception 'Content must be approved before it is scheduled or published'
        using errcode = '23514';
    end if;
  else
    new.approved_by := null;
    new.approved_at := null;
  end if;

  return new;
end;
$$;

-- Archived is a reversible organization-list state, not a new review state.
-- The only user transitions into/out of it are published → archived → published.
create or replace function private.enforce_content_archive_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if new.status = 'archived' and old.status <> 'published' then
    raise exception 'Only published content can be archived'
      using errcode = '23514';
  end if;

  if old.status = 'archived' and new.status <> 'published' then
    raise exception 'Archived content can only be restored to published'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_content_archive_transition() from public;

create trigger content_items_enforce_archive_transition
  before update of status on public.content_items
  for each row execute function private.enforce_content_archive_transition();

-- Keep archived rows frozen exactly like other approved/published content.
create or replace function private.enforce_content_frozen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or pg_trigger_depth() > 1 then
    return new;
  end if;

  if old.status in ('approved', 'scheduled', 'published', 'archived') and (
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

-- Archiving must not become a loophole for deleting a published record.
create or replace function private.prevent_approved_content_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or pg_trigger_depth() > 1 then
    return old;
  end if;

  if old.status in ('approved', 'scheduled', 'published', 'archived') then
    raise exception 'Approved content cannot be deleted: reopen it for review first'
      using errcode = '23514',
            hint = 'content_approved_not_deletable';
  end if;

  return old;
end;
$$;

-- An archived published item is still final: it can only be restored to
-- published, never moved back to draft/review.
create or replace function private.prevent_published_content_reopen()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status in ('approved', 'scheduled', 'published', 'archived')
     and new.status not in ('approved', 'scheduled', 'published', 'archived')
     and exists (
       select 1 from public.publications p
        where p.content_id = old.id and p.status = 'published'
     ) then
    raise exception 'Published content cannot be reopened for review'
      using errcode = '23514', hint = 'content_published_not_reopenable';
  end if;
  return new;
end;
$$;

