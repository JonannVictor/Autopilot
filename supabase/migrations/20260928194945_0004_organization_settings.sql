-- =============================================================================
-- 0004 — organization_settings: Autopilot configuration per organization (1:1)
-- =============================================================================

create table public.organization_settings (
  organization_id   uuid primary key references public.organizations (id) on delete cascade,
  autonomy_level    text not null default 'assisted'
                    check (autonomy_level in ('assisted', 'autonomous')),
  -- Target volume per week, e.g. {"posts": 3, "stories": 4, "reels": 1}
  posting_frequency jsonb not null default '{"posts": 3, "stories": 4, "reels": 1}'::jsonb
                    check (jsonb_typeof(posting_frequency) = 'object'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create trigger organization_settings_set_updated_at
  before update on public.organization_settings
  for each row execute function private.set_updated_at();

revoke all on public.organization_settings from anon, authenticated;
grant all on public.organization_settings to service_role;
grant select, insert on public.organization_settings to authenticated;
grant update (autonomy_level, posting_frequency) on public.organization_settings to authenticated;

alter table public.organization_settings enable row level security;

create policy "Members can view settings"
  on public.organization_settings for select
  to authenticated
  using (private.is_org_member(organization_id));

create policy "Owners and admins can create settings"
  on public.organization_settings for insert
  to authenticated
  with check (private.has_org_role(organization_id, array['owner', 'admin']));

create policy "Owners and admins can update settings"
  on public.organization_settings for update
  to authenticated
  using (private.has_org_role(organization_id, array['owner', 'admin']))
  with check (private.has_org_role(organization_id, array['owner', 'admin']));
