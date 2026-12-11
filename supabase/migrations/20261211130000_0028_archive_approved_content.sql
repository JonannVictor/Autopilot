-- 0028 — Align archive transitions with the publishing model from 0019.
-- Published content carries status 'approved'/'scheduled'; the publication row
-- is the record of what went out. The server action checks that publication.
create or replace function private.enforce_content_archive_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if new.status = 'archived' and old.status not in ('approved', 'scheduled', 'published') then
    raise exception 'Only approved content can be archived'
      using errcode = '23514';
  end if;

  if old.status = 'archived' and new.status <> 'approved' then
    raise exception 'Archived content can only be restored to approved'
      using errcode = '23514';
  end if;

  return new;
end;
$$;
