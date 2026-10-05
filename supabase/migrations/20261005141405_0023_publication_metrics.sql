-- =============================================================================
-- 0023 — Publication metrics: collection state + append-only snapshots
--
-- Etapa 4.2 (Insights). Every published publication with a media id gets ONE
-- row in publication_metrics (the state of its collection, kept apart from
-- publications, which stays final and untouched) and, at each checkpoint that
-- was collected, ONE row in publication_metric_snapshots (append-only).
--
-- The policy (checkpoints, windows, retries, budget) lives in the app
-- (lib/insights/policy.ts). The database only knows "when is this row due"
-- (next_due_at) and gives each due row to exactly one worker:
--  * a published publication creates its row (trigger below), due at once:
--    the worker plans its first checkpoint without calling the platform;
--  * public.claim_due_publication_metrics(): FOR UPDATE SKIP LOCKED, a fresh
--    lock token per claim, takes over locks older than p_stale_after; also
--    resumes paused rows whose account was reconnected or verified since the
--    pause, and hands over paused rows past their last checkpoint (the worker
--    closes them without calling the platform);
--  * public.record_publication_metric_checkpoint(): the new state and, when
--    something was collected, the snapshot — in one transaction, only by the
--    holder of the lock token. One snapshot per checkpoint (unique);
--  * public.backfill_publication_metrics(): bounded, creates the missing rows
--    of older publications (no platform call);
--  * private.invoke_scheduler(): also wakes the worker when a metric is due.
--
-- Values: a metric the platform did not return is NULL, never 0 (a check
-- below only accepts numbers or null). Each snapshot keeps the Graph API
-- version, the catalog version and a SHA-256 of its values. No platform
-- message is stored: only our error category and the platform's numbers.
--
-- Also: the Instagram account of a social_accounts row never changes
-- (external_account_id is immutable). Reconnecting the same account updates
-- the row; connecting another one is refused until an explicit "Trocar conta"
-- flow exists.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. publication_metrics — collection state, one row per publication
-- -----------------------------------------------------------------------------
create table public.publication_metrics (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  publication_id         uuid not null,
  social_account_id      uuid not null,
  platform               text not null check (platform in ('instagram')),
  media_kind             text not null check (media_kind in ('feed', 'story')),
  media_id               text not null check (media_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- The account that published (collection only with a token of this same account).
  external_account_id    text not null check (external_account_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  published_at           timestamptz not null,
  -- publish: created when it was published; backfill: an older publication.
  source                 text not null check (source in ('publish', 'backfill')),
  -- active: checkpoints ahead; paused: token/permission/account problem
  -- (resumes after a reconnection); completed: every checkpoint ended and at
  -- least one was collected; expired_uncollected: ended with nothing
  -- collected (e.g. a story past its 24 h); failed: a permanent condition
  -- (the media is gone).
  status                 text not null default 'active'
                         check (status in ('active', 'paused', 'completed', 'expired_uncollected', 'failed')),
  pause_reason           text check (pause_reason in ('missing_permission', 'token_invalid', 'account_disconnected', 'account_changed')),
  paused_at              timestamptz,
  -- Outcome of each checkpoint: {"h6": {"status": "collected", "attempts": 1, "deferrals": 0, "error": null, "at": "…"}, …}.
  checkpoints            jsonb not null default '{}'::jsonb check (jsonb_typeof(checkpoints) = 'object'),
  next_checkpoint        text check (next_checkpoint ~ '^[a-z0-9_]{1,16}$'),
  next_due_at            timestamptz,
  attempts_total         integer not null default 0 check (attempts_total between 0 and 100000),
  last_attempt_at        timestamptz,
  -- Our error category (lib/publishing/adapters/instagram-insights.ts) and the platform's numbers.
  last_error_code        text check (last_error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  last_platform_status   integer,
  last_platform_code     integer,
  last_platform_subcode  integer,
  locked_at              timestamptz,
  lock_token             uuid,
  completed_at           timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  unique (publication_id),
  unique (id, organization_id),
  foreign key (publication_id, organization_id)
    references public.publications (id, organization_id)
    on delete cascade,
  foreign key (social_account_id, organization_id)
    references public.social_accounts (id, organization_id)
    on delete cascade,

  constraint publication_metrics_active_shape check (status <> 'active' or next_due_at is not null),
  constraint publication_metrics_paused_shape check (status <> 'paused' or (pause_reason is not null and paused_at is not null)),
  constraint publication_metrics_final_shape check (
    status not in ('completed', 'expired_uncollected', 'failed') or (completed_at is not null and next_due_at is null)
  ),
  constraint publication_metrics_lock_shape check ((locked_at is null) = (lock_token is null))
);

comment on table public.publication_metrics is
  'Collection state of the metrics of one published publication (checkpoints, retries, lock). Written by the backend (service_role); members read. Never a token or a platform message.';

create index publication_metrics_due_idx on public.publication_metrics (next_due_at) where status = 'active';
create index publication_metrics_paused_idx on public.publication_metrics (social_account_id) where status = 'paused';
create index publication_metrics_account_idx on public.publication_metrics (social_account_id, organization_id);
create index publication_metrics_org_published_idx on public.publication_metrics (organization_id, published_at desc);

create trigger publication_metrics_set_updated_at
  before update on public.publication_metrics
  for each row execute function private.set_updated_at();

revoke all on public.publication_metrics from anon, authenticated;
grant all on public.publication_metrics to service_role;
grant select on public.publication_metrics to authenticated;

alter table public.publication_metrics enable row level security;

create policy "Members can view publication metrics"
  on public.publication_metrics for select
  to authenticated
  using (private.is_org_member(organization_id));

-- -----------------------------------------------------------------------------
-- 2. publication_metric_snapshots — append-only, one per collected checkpoint
-- -----------------------------------------------------------------------------

-- {"metric": number | null, …}: names in the catalog's form, values numbers or null (never text, never a default 0).
create or replace function private.is_metric_values(p_values jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_values) = 'object'
     and not exists (
       select 1 from jsonb_each(p_values) e
        where e.key !~ '^[a-z_]{1,64}$' or jsonb_typeof(e.value) not in ('number', 'null')
     );
$$;

revoke all on function private.is_metric_values(jsonb) from public;

create table public.publication_metric_snapshots (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  publication_metric_id  uuid not null,
  publication_id         uuid not null,
  checkpoint             text not null check (checkpoint ~ '^[a-z0-9_]{1,16}$'),
  media_kind             text not null check (media_kind in ('feed', 'story')),
  media_id               text not null check (media_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  due_at                 timestamptz not null,
  collected_at           timestamptz not null,
  -- Age of the media when it was read (collected_at - published_at).
  age_seconds            integer not null check (age_seconds >= 0),
  api_version            text not null check (api_version ~ '^v[0-9]{1,3}\.[0-9]{1,2}$'),
  catalog_version        text not null check (catalog_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  requested_metrics      text[] not null check (cardinality(requested_metrics) between 1 and 30),
  -- Every requested metric: a number, or null when the platform did not return it.
  metric_values          jsonb not null check (private.is_metric_values(metric_values)),
  -- Requested metrics the platform refused at this collection (their value is null).
  unsupported_metrics    text[] not null default '{}' check (cardinality(unsupported_metrics) <= 30),
  -- Every requested metric has a number.
  complete               boolean not null,
  -- SHA-256 (hex) of the canonical JSON of metric_values.
  values_hash            text not null check (values_hash ~ '^[0-9a-f]{64}$'),
  created_at             timestamptz not null default now(),

  unique (publication_metric_id, checkpoint),
  foreign key (publication_metric_id, organization_id)
    references public.publication_metrics (id, organization_id)
    on delete cascade
);

comment on table public.publication_metric_snapshots is
  'Append-only metric values of a publication at one checkpoint (null = not returned, never 0). Written once by the backend; members read.';

create index publication_metric_snapshots_publication_idx on public.publication_metric_snapshots (publication_id, organization_id);
create index publication_metric_snapshots_org_collected_idx on public.publication_metric_snapshots (organization_id, collected_at desc);

-- Append-only: no update, by anyone (deleting the publication or the organization still removes them).
create or replace function private.reject_snapshot_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Metric snapshots are append-only'
    using errcode = '23514', hint = 'metric_snapshot_append_only';
end;
$$;

revoke all on function private.reject_snapshot_update() from public;

create trigger publication_metric_snapshots_append_only
  before update on public.publication_metric_snapshots
  for each row execute function private.reject_snapshot_update();

revoke all on public.publication_metric_snapshots from anon, authenticated, service_role;
grant select, insert on public.publication_metric_snapshots to service_role;
grant select on public.publication_metric_snapshots to authenticated;

alter table public.publication_metric_snapshots enable row level security;

create policy "Members can view publication metric snapshots"
  on public.publication_metric_snapshots for select
  to authenticated
  using (private.is_org_member(organization_id));

-- -----------------------------------------------------------------------------
-- 3. A published publication starts its collection
--
-- Never blocks publishing: any failure here is only a warning (the backfill
-- creates a missing row later). Writes nothing to publications.
-- -----------------------------------------------------------------------------
create or replace function private.start_publication_metrics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'published' and old.status is distinct from 'published' and new.media_id is not null then
    begin
      insert into public.publication_metrics (
        organization_id, publication_id, social_account_id, platform, media_kind, media_id,
        external_account_id, published_at, source, status, next_due_at
      )
      select new.organization_id, new.id, new.social_account_id, new.platform,
             case new.format when 'story_image' then 'story' else 'feed' end,
             new.media_id, coalesce(new.external_account_id, a.external_account_id),
             coalesce(new.completed_at, now()), 'publish', 'active', now()
        from public.social_accounts a
       where a.id = new.social_account_id and a.organization_id = new.organization_id
      on conflict (publication_id) do nothing;
    exception when others then
      raise warning 'publication_metrics not started for publication % (%)', new.id, sqlstate;
    end;
  end if;
  return null;
end;
$$;

revoke all on function private.start_publication_metrics() from public;

create trigger publications_start_metrics
  after update of status on public.publications
  for each row execute function private.start_publication_metrics();

-- -----------------------------------------------------------------------------
-- 4. Backfill (backend only): bounded, no platform call
-- -----------------------------------------------------------------------------
create or replace function public.backfill_publication_metrics(
  p_limit           integer default 50,
  p_organization_id uuid default null
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.publication_metrics (
    organization_id, publication_id, social_account_id, platform, media_kind, media_id,
    external_account_id, published_at, source, status, next_due_at
  )
  select p.organization_id, p.id, p.social_account_id, p.platform,
         case p.format when 'story_image' then 'story' else 'feed' end,
         p.media_id, coalesce(p.external_account_id, a.external_account_id),
         p.completed_at, 'backfill', 'active', now()
    from public.publications p
    join public.social_accounts a on a.id = p.social_account_id and a.organization_id = p.organization_id
   where p.status = 'published'
     and p.media_id is not null
     and p.completed_at is not null
     and (p_organization_id is null or p.organization_id = p_organization_id)
     and not exists (select 1 from public.publication_metrics m where m.publication_id = p.id)
   order by p.completed_at desc
   limit greatest(1, least(p_limit, 500))
  on conflict (publication_id) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.backfill_publication_metrics(integer, uuid) from public, anon, authenticated;
grant execute on function public.backfill_publication_metrics(integer, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 5. The worker's claim (backend only)
--
-- 1) paused rows whose account can be read again (connected, not expired, the
--    same Instagram account, the insights permission) AND was reconnected or
--    verified after the pause go back to active, due now;
-- 2) takes up to p_limit rows, each by exactly one caller: active and due
--    (free, or locked longer than p_stale_after), plus paused rows whose last
--    checkpoint already passed (p_story_horizon / p_feed_horizon after the
--    publication): the worker only closes those. Each gets a new lock token.
-- -----------------------------------------------------------------------------
create or replace function public.claim_due_publication_metrics(
  p_limit               integer default 10,
  p_stale_after         interval default interval '5 minutes',
  p_required_permission text default 'instagram_business_manage_insights',
  p_story_horizon       interval default interval '24 hours',
  p_feed_horizon        interval default interval '33 days',
  p_organization_id     uuid default null
)
returns setof public.publication_metrics
language plpgsql
set search_path = ''
as $$
begin
  update public.publication_metrics m
     set status = 'active', pause_reason = null, paused_at = null, next_due_at = now(),
         locked_at = null, lock_token = null
    from public.social_accounts a
   where m.status = 'paused'
     and a.id = m.social_account_id and a.organization_id = m.organization_id
     and a.status = 'connected'
     and (a.expires_at is null or a.expires_at > now())
     and a.external_account_id = m.external_account_id
     and p_required_permission = any (a.permissions)
     and greatest(a.connected_at, coalesce(a.last_verified_at, a.connected_at)) > m.paused_at
     and (p_organization_id is null or m.organization_id = p_organization_id);

  return query
  update public.publication_metrics m
     set locked_at = now(), lock_token = gen_random_uuid()
   where m.id in (
     select m2.id
       from public.publication_metrics m2
      where (p_organization_id is null or m2.organization_id = p_organization_id)
        and (m2.lock_token is null or m2.locked_at < now() - p_stale_after)
        and ((m2.status = 'active' and m2.next_due_at <= now())
          or (m2.status = 'paused'
              and m2.published_at < now() - case m2.media_kind when 'story' then p_story_horizon else p_feed_horizon end))
      order by coalesce(m2.next_due_at, m2.published_at)
      limit greatest(1, least(p_limit, 50))
        for update of m2 skip locked
   )
  returning m.*;
end;
$$;

revoke all on function public.claim_due_publication_metrics(integer, interval, text, interval, interval, uuid) from public, anon, authenticated;
grant execute on function public.claim_due_publication_metrics(integer, interval, text, interval, interval, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 6. Recording a checkpoint (backend only)
--
-- p_state: the row's new state (every key written, null included):
--   status, pause_reason, paused_at, checkpoints, next_checkpoint, next_due_at,
--   attempts_total, last_attempt_at, last_error_code, last_platform_status,
--   last_platform_code, last_platform_subcode, completed_at.
-- p_snapshot (optional): checkpoint, due_at, collected_at, age_seconds,
--   api_version, catalog_version, requested_metrics, metric_values,
--   unsupported_metrics, complete, values_hash.
-- Only the holder of p_lock_token writes (the lock is released); returns false
-- when the lock was lost (nothing written). A snapshot of a checkpoint that
-- already has one is ignored (never duplicated).
-- -----------------------------------------------------------------------------
create or replace function public.record_publication_metric_checkpoint(
  p_id         uuid,
  p_lock_token uuid,
  p_state      jsonb,
  p_snapshot   jsonb default null
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_row public.publication_metrics%rowtype;
begin
  update public.publication_metrics m
     set status               = p_state ->> 'status',
         pause_reason         = p_state ->> 'pause_reason',
         paused_at            = (p_state ->> 'paused_at')::timestamptz,
         checkpoints          = coalesce(p_state -> 'checkpoints', m.checkpoints),
         next_checkpoint      = p_state ->> 'next_checkpoint',
         next_due_at          = (p_state ->> 'next_due_at')::timestamptz,
         attempts_total       = coalesce((p_state ->> 'attempts_total')::integer, m.attempts_total),
         last_attempt_at      = (p_state ->> 'last_attempt_at')::timestamptz,
         last_error_code      = p_state ->> 'last_error_code',
         last_platform_status = (p_state ->> 'last_platform_status')::integer,
         last_platform_code   = (p_state ->> 'last_platform_code')::integer,
         last_platform_subcode = (p_state ->> 'last_platform_subcode')::integer,
         completed_at         = (p_state ->> 'completed_at')::timestamptz,
         locked_at            = null,
         lock_token           = null
   where m.id = p_id and m.lock_token = p_lock_token
  returning m.* into v_row;
  if not found then
    return false;
  end if;

  if p_snapshot is not null then
    insert into public.publication_metric_snapshots (
      organization_id, publication_metric_id, publication_id, checkpoint, media_kind, media_id,
      due_at, collected_at, age_seconds, api_version, catalog_version,
      requested_metrics, metric_values, unsupported_metrics, complete, values_hash
    )
    values (
      v_row.organization_id, v_row.id, v_row.publication_id, p_snapshot ->> 'checkpoint', v_row.media_kind, v_row.media_id,
      (p_snapshot ->> 'due_at')::timestamptz, (p_snapshot ->> 'collected_at')::timestamptz,
      (p_snapshot ->> 'age_seconds')::integer, p_snapshot ->> 'api_version', p_snapshot ->> 'catalog_version',
      array(select jsonb_array_elements_text(p_snapshot -> 'requested_metrics')),
      p_snapshot -> 'metric_values',
      array(select jsonb_array_elements_text(coalesce(p_snapshot -> 'unsupported_metrics', '[]'::jsonb))),
      (p_snapshot ->> 'complete')::boolean, p_snapshot ->> 'values_hash'
    )
    on conflict (publication_metric_id, checkpoint) do nothing;
  end if;
  return true;
end;
$$;

revoke all on function public.record_publication_metric_checkpoint(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_publication_metric_checkpoint(uuid, uuid, jsonb, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- 7. The Instagram account of a connection never changes
-- -----------------------------------------------------------------------------
create or replace function private.keep_social_account_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.external_account_id is distinct from old.external_account_id
     or new.platform is distinct from old.platform
     or new.organization_id is distinct from old.organization_id then
    raise exception 'A connection cannot move to another account'
      using errcode = '23514', hint = 'social_account_identity';
  end if;
  return new;
end;
$$;

revoke all on function private.keep_social_account_identity() from public;

create trigger social_accounts_keep_identity
  before update on public.social_accounts
  for each row execute function private.keep_social_account_identity();

-- -----------------------------------------------------------------------------
-- 8. The clock also wakes the worker for metrics
--
-- Mirrors lib/insights/policy.ts: stale lock 5 min, story horizon 24 h, feed
-- horizon 33 days, the insights permission name (lib/publishing/adapters/
-- instagram-catalog.ts). Everything of 0020 is unchanged.
-- -----------------------------------------------------------------------------
create or replace function private.invoke_scheduler()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  if not exists (
       select 1 from public.publications p
        where (p.status = 'scheduled' and p.scheduled_for <= now())
           or (p.status = 'pending' and p.next_retry_at <= now())
           or (p.status = 'publishing' and p.locked_at < now() - interval '10 minutes')
     )
     and not exists (
       select 1
         from public.social_accounts a
         join public.social_account_tokens t
           on t.social_account_id = a.id and t.organization_id = a.organization_id
        where a.status = 'connected'
          and a.expires_at is not null
          and (a.expires_at <= now()
               or (a.expires_at <= now() + interval '10 days'
                   and t.issued_at <= now() - interval '24 hours'
                   and (a.token_refresh_attempted_at is null or a.token_refresh_attempted_at <= now() - interval '6 hours')))
     )
     and not exists (
       select 1 from public.publication_metrics m
        where m.status = 'active'
          and m.next_due_at <= now()
          and (m.lock_token is null or m.locked_at < now() - interval '5 minutes')
     )
     and not exists (
       select 1
         from public.publication_metrics m
         join public.social_accounts a on a.id = m.social_account_id and a.organization_id = m.organization_id
        where m.status = 'paused'
          and (m.published_at < now() - case m.media_kind when 'story' then interval '24 hours' else interval '33 days' end
               or (a.status = 'connected'
                   and (a.expires_at is null or a.expires_at > now())
                   and a.external_account_id = m.external_account_id
                   and 'instagram_business_manage_insights' = any (a.permissions)
                   and greatest(a.connected_at, coalesce(a.last_verified_at, a.connected_at)) > m.paused_at))
     ) then
    return;
  end if;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'autopilot_scheduler_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'autopilot_scheduler_secret';
  if v_url is null or v_secret is null or v_url !~ '^https://' then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 10000
  );
end;
$$;

revoke all on function private.invoke_scheduler() from public;

-- -----------------------------------------------------------------------------
-- 9. Older publications enter the collection (bounded; no platform call here:
-- the worker closes what is past its checkpoints and collects the rest within
-- its per-tick budget)
-- -----------------------------------------------------------------------------
select public.backfill_publication_metrics(500);
