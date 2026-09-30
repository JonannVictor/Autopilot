-- =============================================================================
-- 0017 — Approved content cannot be deleted
--
-- 0007 lets owners/admins delete any content item, and deleting one cascades
-- to its history (content_item_versions, 0016). From now on, for user writes
-- (auth.uid() present), content in an approved state (approved, scheduled,
-- published) cannot be deleted: the delete fails with a controlled error
-- (errcode 23514, message below) and the row and its history stay. To remove
-- it, an owner/admin first reopens it for review (approved → draft, 0016),
-- which is recorded in the history.
--
-- Drafts (and review/rejected content) are still deleted as before.
-- Not affected:
--  * cascades (pg_trigger_depth() > 1): deleting an organization still
--    removes everything it owns;
--  * backend writes without a user (service role).
-- Members never reach this check for approved content: RLS (0007) hides it
-- from their deletes.
-- =============================================================================

create or replace function private.prevent_approved_content_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or pg_trigger_depth() > 1 then
    return old;
  end if;

  if old.status in ('approved', 'scheduled', 'published') then
    raise exception 'Approved content cannot be deleted: reopen it for review first'
      using errcode = '23514',
            hint = 'content_approved_not_deletable';
  end if;

  return old;
end;
$$;

revoke all on function private.prevent_approved_content_delete() from public;

create trigger content_items_prevent_approved_delete
  before delete on public.content_items
  for each row execute function private.prevent_approved_content_delete();
