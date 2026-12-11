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
as $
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
$;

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
