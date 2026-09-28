-- =============================================================================
-- 0007 — Content approval authorization
--
-- Working states ('draft', 'review') belong to every member. Every other state
-- ('approved', 'scheduled', 'published', 'rejected') is an owner/admin decision:
--   * members create, edit and delete content only while it is draft/review;
--   * only owners/admins approve, reject, schedule or publish, and only they
--     can touch content that has left the working states;
--   * approved_by / approved_at are never client-supplied: a trigger stamps
--     them with auth.uid() / now() at the moment of approval;
--   * content can only be scheduled or published after it was approved.
--
-- Server-side writes without an end user (service role, integrations — no
-- auth.uid()) are trusted and pass through unchanged, e.g. a future publisher.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- approved_by / approved_at integrity
-- -----------------------------------------------------------------------------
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

  if new.status in ('approved', 'scheduled', 'published') then
    if tg_op = 'UPDATE'
       and old.status in ('approved', 'scheduled', 'published')
       and old.approved_at is not null
    then
      -- Still the same approval (e.g. approved -> scheduled -> published).
      new.approved_by := old.approved_by;
      new.approved_at := old.approved_at;
    elsif new.status = 'approved' then
      -- A new approval, attributed to whoever is actually approving.
      new.approved_by := v_user_id;
      new.approved_at := now();
    else
      raise exception 'Content must be approved before it is scheduled or published'
        using errcode = '23514';
    end if;
  else
    -- Back in a working state or rejected: any previous approval no longer holds.
    new.approved_by := null;
    new.approved_at := null;
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_content_approval() from public;

create trigger content_items_enforce_approval
  before insert or update on public.content_items
  for each row execute function private.enforce_content_approval();

-- Defense in depth: clients cannot even attempt to write the approval columns.
revoke update (approved_by, approved_at) on public.content_items from authenticated;

-- -----------------------------------------------------------------------------
-- RLS: members only in working states, owners/admins everywhere
-- -----------------------------------------------------------------------------
drop policy "Members can create content" on public.content_items;
drop policy "Members can update content" on public.content_items;
drop policy "Members can delete content" on public.content_items;

create policy "Members can create working content, owners and admins any"
  on public.content_items for insert
  to authenticated
  with check (
    private.is_org_member(organization_id)
    and (created_by is null or created_by = (select auth.uid()))
    and (
      status in ('draft', 'review')
      or private.has_org_role(organization_id, array['owner', 'admin'])
    )
  );

create policy "Members can update working content, owners and admins any"
  on public.content_items for update
  to authenticated
  using (
    private.is_org_member(organization_id)
    and (
      status in ('draft', 'review')
      or private.has_org_role(organization_id, array['owner', 'admin'])
    )
  )
  with check (
    private.is_org_member(organization_id)
    and (
      status in ('draft', 'review')
      or private.has_org_role(organization_id, array['owner', 'admin'])
    )
  );

create policy "Members can delete working content, owners and admins any"
  on public.content_items for delete
  to authenticated
  using (
    private.is_org_member(organization_id)
    and (
      status in ('draft', 'review')
      or private.has_org_role(organization_id, array['owner', 'admin'])
    )
  );
