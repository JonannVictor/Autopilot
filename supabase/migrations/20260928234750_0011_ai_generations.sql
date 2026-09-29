-- =============================================================================
-- 0011 — ai_generations: observability of AI calls (tokens, cost, duration)
--
-- One row per model call (e.g. the Brand Brain extraction). Infrastructure,
-- not business data: written only by the backend (service_role, server-side),
-- never by the API roles, so a user cannot create, change or delete cost
-- records. Owners/admins can read their own organization's rows.
-- =============================================================================

create table public.ai_generations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- Who triggered the call, when there is a user (null for background jobs).
  user_id         uuid references auth.users (id) on delete set null,
  feature         text not null check (feature ~ '^[a-z][a-z0-9_]{1,63}$'),
  provider        text not null check (char_length(provider) between 1 and 40),
  -- Model that served the response.
  model           text not null check (char_length(model) between 1 and 120),
  input_tokens    integer not null default 0 check (input_tokens >= 0),
  output_tokens   integer not null default 0 check (output_tokens >= 0),
  -- USD, estimated from the public price table; null when the model is unknown.
  estimated_cost  numeric(12, 6) check (estimated_cost is null or estimated_cost >= 0),
  duration_ms     integer not null check (duration_ms >= 0),
  status          text not null check (status in ('success', 'error')),
  -- Short error code (never a stack trace or provider payload).
  error           text check (error is null or char_length(error) <= 200),
  check ((status = 'error') = (error is not null)),
  -- Extra, non-sensitive details (requested model, cache tokens, source host...).
  metadata        jsonb not null default '{}'::jsonb
                  check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 8192),
  created_at      timestamptz not null default now()
);

comment on table public.ai_generations is
  'One row per AI model call. Written by the backend (service_role) only; owners/admins read their organization''s rows.';

-- Listing an organization's generations, newest first (and the RLS filter).
create index ai_generations_organization_created_idx
  on public.ai_generations (organization_id, created_at desc);
-- FK index (user deletion sets user_id to null).
create index ai_generations_user_id_idx on public.ai_generations (user_id);

-- -----------------------------------------------------------------------------
-- Privileges: read-only for signed-in users; no access for anon; writes only
-- through service_role (bypasses RLS, server-side only).
-- -----------------------------------------------------------------------------
revoke all on public.ai_generations from anon, authenticated;
grant all on public.ai_generations to service_role;
grant select on public.ai_generations to authenticated;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.ai_generations enable row level security;

-- Cost data is management information: owners/admins only (members do not run
-- AI analyses of the Brand Brain). No insert/update/delete policies exist.
create policy "Owners and admins can view AI generations"
  on public.ai_generations for select
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']));
