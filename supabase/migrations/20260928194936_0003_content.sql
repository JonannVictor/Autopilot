-- =============================================================================
-- 0003 — Content: content_strategies, content_items, content_metrics
--
-- Cross-table references use composite foreign keys (id, organization_id) so a
-- row can never point at another tenant's strategy/content.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- content_strategies — versioned strategy per organization
-- -----------------------------------------------------------------------------
create table public.content_strategies (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  version          integer not null default 1 check (version > 0),
  status           text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  objective        text not null,
  -- e.g. [{"name": "Autoridade", "percentage": 30}]
  pillars          jsonb not null default '[]'::jsonb check (jsonb_typeof(pillars) = 'array'),
  formats          jsonb not null default '{}'::jsonb check (jsonb_typeof(formats) = 'object'),
  frequency        jsonb not null default '{}'::jsonb check (jsonb_typeof(frequency) = 'object'),
  strategy_context text,
  period_start     date,
  period_end       date,
  generation_meta  jsonb not null default '{}'::jsonb check (jsonb_typeof(generation_meta) = 'object'),
  created_by       uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (period_start is null or period_end is null or period_end >= period_start),
  unique (organization_id, version),
  -- target for tenant-safe composite foreign keys
  unique (id, organization_id)
);

-- At most one active strategy per organization.
create unique index content_strategies_one_active_idx
  on public.content_strategies (organization_id)
  where status = 'active';

create index content_strategies_created_by_idx on public.content_strategies (created_by);

create trigger content_strategies_set_updated_at
  before update on public.content_strategies
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- content_items — each planned/generated piece of content
-- -----------------------------------------------------------------------------
create table public.content_items (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  strategy_id     uuid,
  pillar          text,
  platform        text not null default 'instagram'
                  check (platform in ('instagram', 'facebook', 'linkedin', 'tiktok')),
  type            text not null check (type in ('post', 'carousel', 'story', 'reel')),
  topic           text,
  title           text not null,
  caption         text,
  cta             text,
  visual_brief    text,
  status          text not null default 'draft'
                  check (status in ('draft', 'review', 'approved', 'scheduled', 'published', 'rejected')),
  scheduled_at    timestamptz,
  published_at    timestamptz,
  -- Deduplication: normalized hash of topic/title/caption, filled by the app.
  -- Semantic similarity (embeddings) will be added in a later migration.
  content_hash    text,
  generation_meta jsonb not null default '{}'::jsonb check (jsonb_typeof(generation_meta) = 'object'),
  created_by      uuid default auth.uid() references public.profiles (id) on delete set null,
  approved_by     uuid references public.profiles (id) on delete set null,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (status <> 'scheduled' or scheduled_at is not null),
  check (status <> 'published' or published_at is not null),
  unique (id, organization_id),
  foreign key (strategy_id, organization_id)
    references public.content_strategies (id, organization_id)
    on delete set null (strategy_id)
);

create index content_items_org_created_idx
  on public.content_items (organization_id, created_at desc);
create index content_items_org_status_idx
  on public.content_items (organization_id, status);
create index content_items_org_scheduled_idx
  on public.content_items (organization_id, scheduled_at)
  where scheduled_at is not null;
create index content_items_org_hash_idx
  on public.content_items (organization_id, content_hash)
  where content_hash is not null;
create index content_items_strategy_idx
  on public.content_items (strategy_id, organization_id)
  where strategy_id is not null;
create index content_items_created_by_idx on public.content_items (created_by);
create index content_items_approved_by_idx on public.content_items (approved_by);

create trigger content_items_set_updated_at
  before update on public.content_items
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- content_metrics — performance snapshots (written by integrations)
-- -----------------------------------------------------------------------------
create table public.content_metrics (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  content_id      uuid not null,
  impressions     integer not null default 0 check (impressions >= 0),
  reach           integer not null default 0 check (reach >= 0),
  likes           integer not null default 0 check (likes >= 0),
  comments        integer not null default 0 check (comments >= 0),
  shares          integer not null default 0 check (shares >= 0),
  saves           integer not null default 0 check (saves >= 0),
  captured_at     timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  foreign key (content_id, organization_id)
    references public.content_items (id, organization_id)
    on delete cascade
);

create index content_metrics_content_idx
  on public.content_metrics (content_id, organization_id, captured_at desc);
create index content_metrics_organization_id_idx
  on public.content_metrics (organization_id);

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke all on public.content_strategies, public.content_items, public.content_metrics
  from anon, authenticated;
grant all on public.content_strategies, public.content_items, public.content_metrics
  to service_role;

grant select, insert, delete on public.content_strategies, public.content_items to authenticated;
grant update (
  status, objective, pillars, formats, frequency, strategy_context,
  period_start, period_end, generation_meta
) on public.content_strategies to authenticated;
grant update (
  strategy_id, pillar, platform, type, topic, title, caption, cta, visual_brief,
  status, scheduled_at, published_at, content_hash, generation_meta,
  approved_by, approved_at
) on public.content_items to authenticated;

-- Metrics are read-only for users; integrations write them with the service role.
grant select on public.content_metrics to authenticated;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.content_strategies enable row level security;
alter table public.content_items enable row level security;
alter table public.content_metrics enable row level security;

-- content_strategies
create policy "Members can view strategies"
  on public.content_strategies for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Members can create strategies"
  on public.content_strategies for insert
  to authenticated
  with check (
    private.is_org_member(organization_id)
    and (created_by is null or created_by = (select auth.uid()))
  );

create policy "Members can update strategies"
  on public.content_strategies for update
  to authenticated
  using (private.is_org_member(organization_id))
  with check (private.is_org_member(organization_id));

create policy "Owners and admins can delete strategies"
  on public.content_strategies for delete
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']));

-- content_items
create policy "Members can view content"
  on public.content_items for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Members can create content"
  on public.content_items for insert
  to authenticated
  with check (
    private.is_org_member(organization_id)
    and (created_by is null or created_by = (select auth.uid()))
  );

create policy "Members can update content"
  on public.content_items for update
  to authenticated
  using (private.is_org_member(organization_id))
  with check (private.is_org_member(organization_id));

create policy "Members can delete content"
  on public.content_items for delete
  to authenticated
  using (private.is_org_member(organization_id));

-- content_metrics
create policy "Members can view metrics"
  on public.content_metrics for select
  to authenticated
  using (private.is_org_member(organization_id));
