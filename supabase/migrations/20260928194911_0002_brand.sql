-- =============================================================================
-- 0002 — Brand Brain: brand_profiles, services, brand_assets
--
-- Brand configuration (brand_profiles, services) is editable by owners/admins.
-- Brand assets can be managed by any member.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- brand_profiles — 1:1 with organizations
-- -----------------------------------------------------------------------------
create table public.brand_profiles (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations (id) on delete cascade,
  tone_of_voice   text,
  audience        text,
  objectives      text[] not null default '{}',
  -- Free-form persona description, e.g. {"name": "...", "pains": [...], "desires": [...]}
  persona         jsonb not null default '{}'::jsonb check (jsonb_typeof(persona) = 'object'),
  differentials   text[] not null default '{}',
  forbidden_words text[] not null default '{}',
  brand_context   text,
  -- e.g. [{"hex": "#8B5CF6", "name": "primary"}]
  colors          jsonb not null default '[]'::jsonb check (jsonb_typeof(colors) = 'array'),
  logo_url        text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create trigger brand_profiles_set_updated_at
  before update on public.brand_profiles
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- services — what the organization sells
-- -----------------------------------------------------------------------------
create table public.services (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 160),
  description     text,
  price           numeric(12, 2) check (price is null or price >= 0),
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index services_organization_id_idx on public.services (organization_id);

create trigger services_set_updated_at
  before update on public.services
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- brand_assets — logos, reference images, fonts, documents
-- -----------------------------------------------------------------------------
create table public.brand_assets (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  type            text not null check (type in ('logo', 'image', 'font', 'document', 'other')),
  name            text,
  url             text not null,
  metadata        jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index brand_assets_organization_id_idx on public.brand_assets (organization_id);

create trigger brand_assets_set_updated_at
  before update on public.brand_assets
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke all on public.brand_profiles, public.services, public.brand_assets from anon, authenticated;
grant all on public.brand_profiles, public.services, public.brand_assets to service_role;

-- brand_profiles rows are created with the organization and removed by cascade.
grant select, insert on public.brand_profiles to authenticated;
grant update (
  tone_of_voice, audience, objectives, persona, differentials,
  forbidden_words, brand_context, colors, logo_url
) on public.brand_profiles to authenticated;

grant select, insert, delete on public.services, public.brand_assets to authenticated;
grant update (name, description, price, active) on public.services to authenticated;
grant update (type, name, url, metadata) on public.brand_assets to authenticated;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.brand_profiles enable row level security;
alter table public.services enable row level security;
alter table public.brand_assets enable row level security;

-- brand_profiles
create policy "Members can view the brand profile"
  on public.brand_profiles for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Owners and admins can create the brand profile"
  on public.brand_profiles for insert
  to authenticated
  with check (private.has_org_role(organization_id, array['owner', 'admin']));

create policy "Owners and admins can update the brand profile"
  on public.brand_profiles for update
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']))
  with check (private.has_org_role(organization_id, array['owner', 'admin']));

-- services
create policy "Members can view services"
  on public.services for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Owners and admins can create services"
  on public.services for insert
  to authenticated
  with check (private.has_org_role(organization_id, array['owner', 'admin']));

create policy "Owners and admins can update services"
  on public.services for update
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']))
  with check (private.has_org_role(organization_id, array['owner', 'admin']));

create policy "Owners and admins can delete services"
  on public.services for delete
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']));

-- brand_assets
create policy "Members can view brand assets"
  on public.brand_assets for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Members can create brand assets"
  on public.brand_assets for insert
  to authenticated
  with check (private.is_org_member(organization_id));

create policy "Members can update brand assets"
  on public.brand_assets for update
  to authenticated
  using (private.is_org_member(organization_id))
  with check (private.is_org_member(organization_id));

create policy "Members can delete brand assets"
  on public.brand_assets for delete
  to authenticated
  using (private.is_org_member(organization_id));
