-- =============================================================================
-- 0008 — enforce_content_approval: only entering an approved state needs one
--
-- 0007 required approved_at on every UPDATE of a row already approved/
-- scheduled/published. Rows written by trusted server code (service role) may
-- legitimately lack it, so any later update by a user — including the
-- automatic `strategy_id = null` when a strategy is deleted — would fail.
--
-- Moving between approved states now always carries the existing approval.
-- End users still can only enter those states through an approval stamped by
-- this trigger (members are also blocked by RLS).
-- =============================================================================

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
    if tg_op = 'UPDATE' and old.status in ('approved', 'scheduled', 'published') then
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
