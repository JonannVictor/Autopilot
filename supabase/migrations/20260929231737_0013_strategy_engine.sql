-- =============================================================================
-- 0013 — Strategy Engine: rules for content_strategies
--
-- The Strategy Engine (lib/strategy) generates a strategy draft from the Brand
-- Context; owners/admins review it and activate it. Rules enforced here, so a
-- direct Data API call cannot bypass them:
--  1. Strategies are management decisions: only owners/admins write them
--     (members keep read access).
--  2. `version` is assigned by the database, serialized per organization.
--  3. Lifecycle for user writes: new strategies start as `draft`; only a draft
--     can be edited or activated; an active strategy can only be archived
--     (unchanged); archived strategies are final. Changing an active strategy
--     means generating/editing a new draft (a new version), so history stays.
--  4. public.activate_content_strategy(): archives the current active strategy
--     and activates the draft in one transaction.
--  5. Size CHECKs (the app limits in lib/strategy/limits.ts are equal or stricter).
-- The table has no rows yet: nothing to migrate.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Owners/admins write strategies
-- -----------------------------------------------------------------------------
drop policy "Members can create strategies" on public.content_strategies;
drop policy "Members can update strategies" on public.content_strategies;

create policy "Owners and admins can create strategies"
  on public.content_strategies for insert
  to authenticated
  with check (
    private.has_org_role(organization_id, array['owner', 'admin'])
    and (created_by is null or created_by = (select auth.uid()))
  );

create policy "Owners and admins can update strategies"
  on public.content_strategies for update
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']))
  with check (private.has_org_role(organization_id, array['owner', 'admin']));

-- -----------------------------------------------------------------------------
-- 2. Version assigned by the database
-- -----------------------------------------------------------------------------
-- SECURITY DEFINER: the next version must see every row of the organization.
-- It only reads the organization of the row being inserted (already checked by
-- the insert policy) and writes nothing else.
create or replace function private.assign_strategy_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Serializes concurrent inserts (and activations) of the same organization.
  perform pg_advisory_xact_lock(hashtextextended('content_strategies:' || new.organization_id::text, 0));
  select coalesce(max(s.version), 0) + 1
    into new.version
    from public.content_strategies s
   where s.organization_id = new.organization_id;
  return new;
end;
$$;

create trigger content_strategies_assign_version
  before insert on public.content_strategies
  for each row execute function private.assign_strategy_version();

-- -----------------------------------------------------------------------------
-- 3. Lifecycle
-- -----------------------------------------------------------------------------
create or replace function private.enforce_strategy_lifecycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Backend writes without a user (service role) are trusted.
  if (select auth.uid()) is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'New strategies start as drafts' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.organization_id <> old.organization_id or new.version <> old.version then
    raise exception 'Strategy organization and version cannot change' using errcode = '23514';
  end if;

  if old.status = 'archived' then
    raise exception 'Archived strategies cannot change' using errcode = '23514';
  end if;

  if old.status = 'active' then
    if new.status <> 'archived'
       or (new.objective, new.pillars, new.formats, new.frequency, new.strategy_context,
           new.period_start, new.period_end, new.generation_meta)
          is distinct from
          (old.objective, old.pillars, old.formats, old.frequency, old.strategy_context,
           old.period_start, old.period_end, old.generation_meta) then
      raise exception 'An active strategy can only be archived; edit a new draft instead' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger content_strategies_enforce_lifecycle
  before insert or update on public.content_strategies
  for each row execute function private.enforce_strategy_lifecycle();

-- -----------------------------------------------------------------------------
-- 4. Activation
-- -----------------------------------------------------------------------------
-- SECURITY INVOKER: runs as the caller, so RLS (owner/admin of the strategy's
-- organization) and the lifecycle trigger still apply.
create or replace function public.activate_content_strategy(p_strategy_id uuid)
returns public.content_strategies
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_strategy public.content_strategies;
begin
  if (select auth.uid()) is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  -- Invisible (other tenant) or not updatable (member): same answer, no leak.
  select * into v_strategy
    from public.content_strategies
   where id = p_strategy_id
     for update;
  if not found or not private.has_org_role(v_strategy.organization_id, array['owner', 'admin']) then
    raise exception 'Strategy not found' using errcode = 'P0002';
  end if;
  if v_strategy.status <> 'draft' then
    raise exception 'Only drafts can be activated' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('content_strategies:' || v_strategy.organization_id::text, 0));

  update public.content_strategies
     set status = 'archived'
   where organization_id = v_strategy.organization_id
     and status = 'active';

  update public.content_strategies
     set status = 'active'
   where id = v_strategy.id
  returning * into v_strategy;

  return v_strategy;
end;
$$;

revoke all on function public.activate_content_strategy(uuid) from public, anon;
grant execute on function public.activate_content_strategy(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Size limits
-- -----------------------------------------------------------------------------
alter table public.content_strategies
  add constraint content_strategies_objective_length check (char_length(objective) between 1 and 300),
  add constraint content_strategies_context_length check (char_length(strategy_context) <= 2000),
  add constraint content_strategies_pillars_size
    check (jsonb_array_length(pillars) <= 8 and octet_length(pillars::text) <= 16384),
  add constraint content_strategies_formats_size check (octet_length(formats::text) <= 4096),
  add constraint content_strategies_frequency_size check (octet_length(frequency::text) <= 512),
  add constraint content_strategies_generation_meta_size check (octet_length(generation_meta::text) <= 8192),
  add constraint content_strategies_period_length
    check (period_start is null or period_end is null or period_end - period_start <= 92);
