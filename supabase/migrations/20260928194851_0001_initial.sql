-- =============================================================================
-- 0001 — Core tenancy: organizations, profiles, organization_members
--
-- Tenant model:  auth.uid() → organization_members → organization_id
-- Every tenant-owned table carries organization_id and is protected by RLS
-- through the helpers in the `private` schema (not exposed by the Data API).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Private schema for helpers (never add it to the exposed API schemas)
-- -----------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- organizations — the tenant
-- -----------------------------------------------------------------------------
create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  slug        text not null unique
              check (char_length(slug) between 2 and 64 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  segment     text,
  city        text,
  description text,
  -- Billing is out of scope; plan is only writable by the service role.
  plan        text not null default 'free',
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index organizations_created_by_idx on public.organizations (created_by);

create trigger organizations_set_updated_at
  before update on public.organizations
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- profiles — 1:1 with auth.users
-- -----------------------------------------------------------------------------
create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  name       text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

-- Create a profile for every new auth user. user_metadata is only used for
-- display fields here, never for authorization.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name'),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- -----------------------------------------------------------------------------
-- organization_members — user ↔ organization with a role
-- -----------------------------------------------------------------------------
create table public.organization_members (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  role            text not null default 'member' check (role in ('owner', 'admin', 'member')),
  created_at      timestamptz not null default now(),
  unique (organization_id, user_id)
);

-- (organization_id, user_id) is covered by the unique constraint.
-- This one serves "which orgs does this user belong to" (RLS helpers).
create index organization_members_user_id_idx
  on public.organization_members (user_id, organization_id);

-- -----------------------------------------------------------------------------
-- RLS helpers. SECURITY DEFINER so they can read organization_members without
-- recursing into its own policies. Each one is bound to auth.uid(), lives in
-- the non-exposed `private` schema and is only executable by authenticated.
-- -----------------------------------------------------------------------------
create or replace function private.is_org_member(org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.organization_id = org_id
      and m.user_id = (select auth.uid())
  );
$$;

create or replace function private.has_org_role(org_id uuid, roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.organization_id = org_id
      and m.user_id = (select auth.uid())
      and m.role = any (roles)
  );
$$;

create or replace function private.shares_organization_with(other_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members mine
    join public.organization_members theirs
      on theirs.organization_id = mine.organization_id
    where mine.user_id = (select auth.uid())
      and theirs.user_id = other_user_id
  );
$$;

-- An organization must always keep at least one owner. Only enforced for
-- end-user requests (auth.uid() present) on a still-existing organization:
-- cascades from deleting an organization or an auth user are allowed through.
create or replace function private.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not exists (select 1 from public.organizations o where o.id = old.organization_id)
  then
    return coalesce(new, old);
  end if;

  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and not exists (
       select 1
       from public.organization_members m
       where m.organization_id = old.organization_id
         and m.role = 'owner'
         and m.id <> old.id
     )
  then
    raise exception 'An organization must keep at least one owner'
      using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger organization_members_protect_last_owner
  before update or delete on public.organization_members
  for each row execute function private.protect_last_owner();

revoke all on function private.set_updated_at() from public;
revoke all on function private.handle_new_user() from public;
revoke all on function private.protect_last_owner() from public;
revoke all on function private.is_org_member(uuid) from public;
revoke all on function private.has_org_role(uuid, text[]) from public;
revoke all on function private.shares_organization_with(uuid) from public;
grant execute on function private.is_org_member(uuid) to authenticated, service_role;
grant execute on function private.has_org_role(uuid, text[]) to authenticated, service_role;
grant execute on function private.shares_organization_with(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Privileges. Explicit grants so behaviour does not depend on the project's
-- default Data API exposure. anon never touches tenant data.
-- -----------------------------------------------------------------------------
revoke all on public.organizations, public.profiles, public.organization_members
  from anon, authenticated;
grant all on public.organizations, public.profiles, public.organization_members
  to service_role;

-- organizations: created only through public.create_organization();
-- plan / created_by are not client-writable.
grant select, delete on public.organizations to authenticated;
grant update (name, slug, segment, city, description) on public.organizations to authenticated;

-- profiles: created by trigger; users edit display fields only.
grant select on public.profiles to authenticated;
grant update (name, avatar_url) on public.profiles to authenticated;

-- organization_members: organization_id / user_id are immutable after insert.
grant select, insert, delete on public.organization_members to authenticated;
grant update (role) on public.organization_members to authenticated;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.organization_members enable row level security;

-- organizations
create policy "Members can view their organizations"
  on public.organizations for select
  to authenticated
  using (private.is_org_member(id));

create policy "Owners and admins can update their organization"
  on public.organizations for update
  to authenticated
  using (private.has_org_role(id, array['owner', 'admin']))
  with check (private.has_org_role(id, array['owner', 'admin']));

create policy "Owners can delete their organization"
  on public.organizations for delete
  to authenticated
  using (private.has_org_role(id, array['owner']));

-- profiles
create policy "Users can view their own profile and teammates"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()) or private.shares_organization_with(id));

create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- organization_members
-- Owners manage everyone; admins manage non-owner memberships; any member may leave.
create policy "Members can view memberships of their organizations"
  on public.organization_members for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Owners and admins can add members"
  on public.organization_members for insert
  to authenticated
  with check (
    private.has_org_role(organization_id, array['owner', 'admin'])
    and (role <> 'owner' or private.has_org_role(organization_id, array['owner']))
  );

create policy "Owners and admins can change member roles"
  on public.organization_members for update
  to authenticated
  using (
    private.has_org_role(organization_id, array['owner', 'admin'])
    and (role <> 'owner' or private.has_org_role(organization_id, array['owner']))
  )
  with check (
    private.has_org_role(organization_id, array['owner', 'admin'])
    and (role <> 'owner' or private.has_org_role(organization_id, array['owner']))
  );

create policy "Owners and admins can remove members, members can leave"
  on public.organization_members for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    or (
      private.has_org_role(organization_id, array['owner', 'admin'])
      and (role <> 'owner' or private.has_org_role(organization_id, array['owner']))
    )
  );
