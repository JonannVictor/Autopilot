-- =============================================================================
-- 0005 — public.create_organization(): tenant bootstrap
--
-- Organizations cannot be inserted directly by clients (no INSERT grant/policy):
-- a brand-new org has no members yet, so no RLS policy could authorize it.
-- This function creates, atomically, the organization, the caller's `owner`
-- membership, an empty brand profile and default settings.
--
-- SECURITY DEFINER is required to write the first membership. It is safe
-- because it only ever acts on behalf of auth.uid() and is not executable by anon.
-- =============================================================================

create or replace function public.create_organization(
  p_name        text,
  p_slug        text,
  p_segment     text default null,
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

  -- Users created before the profile trigger existed still get a profile.
  insert into public.profiles (id) values (v_user_id)
  on conflict (id) do nothing;

  insert into public.organizations (name, slug, segment, description, created_by)
  values (btrim(p_name), lower(btrim(p_slug)), p_segment, p_description, v_user_id)
  returning * into v_org;

  insert into public.organization_members (organization_id, user_id, role)
  values (v_org.id, v_user_id, 'owner');

  insert into public.brand_profiles (organization_id) values (v_org.id);
  insert into public.organization_settings (organization_id) values (v_org.id);

  return v_org;
end;
$$;

revoke all on function public.create_organization(text, text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text, text) to authenticated, service_role;
