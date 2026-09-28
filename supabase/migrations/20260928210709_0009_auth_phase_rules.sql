-- =============================================================================
-- 0009 — Auth phase rules
--
-- 1. create_organization() gains p_city (onboarding asks for it) and enforces
--    the initial limit: a user may own at most one organization. The check is
--    serialized per user with an advisory lock so two concurrent calls cannot
--    both pass it. The limit will move to plans/billing later.
-- 2. A user who is the sole owner of an organization cannot be deleted from
--    auth.users: ownership must be transferred or the organization deleted
--    first, so no organization is ever left without an owner.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. create_organization(p_name, p_slug, p_segment, p_city, p_description)
-- -----------------------------------------------------------------------------
drop function public.create_organization(text, text, text, text);

create function public.create_organization(
  p_name        text,
  p_slug        text,
  p_segment     text default null,
  p_city        text default null,
  p_description text default null
)
returns public.organizations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_org     public.organizations;
begin
  if v_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  -- One creation at a time per user, so the limit check below is race-free.
  perform pg_advisory_xact_lock(hashtextextended('create_organization:' || v_user_id::text, 0));

  if exists (
    select 1
    from public.organization_members m
    where m.user_id = v_user_id
      and m.role = 'owner'
  ) then
    raise exception 'organization_limit_reached'
      using errcode = 'P0001',
            detail = 'A user can own only one organization for now.';
  end if;

  -- Users created before the profile trigger existed still get a profile.
  insert into public.profiles (id) values (v_user_id)
  on conflict (id) do nothing;

  insert into public.organizations (name, slug, segment, city, description, created_by)
  values (
    btrim(p_name),
    lower(btrim(p_slug)),
    nullif(btrim(p_segment), ''),
    nullif(btrim(p_city), ''),
    nullif(btrim(p_description), ''),
    v_user_id
  )
  returning * into v_org;

  insert into public.organization_members (organization_id, user_id, role)
  values (v_org.id, v_user_id, 'owner');

  insert into public.brand_profiles (organization_id) values (v_org.id);
  insert into public.organization_settings (organization_id) values (v_org.id);

  return v_org;
end;
$$;

revoke all on function public.create_organization(text, text, text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text, text, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Sole owners cannot be deleted
-- -----------------------------------------------------------------------------
create or replace function private.prevent_sole_owner_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_orgs text;
begin
  select string_agg(o.name, ', ' order by o.name)
    into v_orgs
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id
  where m.user_id = old.id
    and m.role = 'owner'
    and not exists (
      select 1
      from public.organization_members other
      where other.organization_id = m.organization_id
        and other.role = 'owner'
        and other.user_id <> old.id
    );

  if v_orgs is not null then
    raise exception 'sole_owner_cannot_be_deleted'
      using errcode = 'P0001',
            detail = 'Transfer ownership or delete these organizations first: ' || v_orgs;
  end if;

  return old;
end;
$$;

revoke all on function private.prevent_sole_owner_deletion() from public;

create trigger before_auth_user_deleted_protect_sole_owner
  before delete on auth.users
  for each row execute function private.prevent_sole_owner_deletion();
