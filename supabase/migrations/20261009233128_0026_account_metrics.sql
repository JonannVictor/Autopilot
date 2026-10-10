-- =============================================================================
-- 0026 — Account metrics: collection state + daily fill-once snapshots
--
-- Etapa 4.3 (Insights). Every connected social account gets ONE row in
-- account_metric_collections (the state of its daily collection: pause, retry,
-- lock) and, per local day, ONE row in account_metric_snapshots.
--
-- The policy (06:00 local, settled data only, the T-7…T-3 window, retries,
-- budget) lives in the app (lib/insights/account-policy.ts). The database only
-- knows "when is this account due" (next_due_at) and gives each due account to
-- exactly one worker:
--  * a new connection creates its row (trigger below), due at the next 06:00
--    in the organization's time zone; existing accounts are seeded the same way;
--  * public.claim_due_account_metrics(): FOR UPDATE SKIP LOCKED, a fresh lock
--    token per claim, takes over locks older than p_stale_after; resumes paused
--    rows whose account was reconnected or verified after the pause;
--  * public.record_account_metric_run(): the new state and the day rows, in
--    one transaction, only by the holder of the lock token;
--  * private.invoke_scheduler(): also wakes the worker when an account is due.
--
-- Snapshots are FILL-ONCE (not append-only: a day is written in two steps):
--  * counts (followers_count, follows_count, media_count from GET /me) are the
--    values OBSERVED at counts_collected_at — the morning after metric_date —
--    NOT the values at 23:59 of metric_date. Written at most once;
--  * insights of the day (GET /<IG_ID>/insights, [since, until) = the local
--    day in `timezone`) are written once, only when settled (read 3 days
--    later), and that write sets settled = true;
--  * after that the row never changes. A trigger refuses anything else; nobody
--    can delete a row (it goes only with its organization or account).
-- A metric the platform did not return is NULL, never 0, and the reason is in
-- unavailable_metrics. follows_and_unfollows has no total: its raw breakdown is
-- kept in `breakdowns`; follows / unfollows stay null unless the meaning of the
-- breakdown keys was confirmed (lib/publishing/adapters/instagram-catalog.ts).
-- No token, header or platform message is stored.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. The first run of an account: the next 06:00 in the organization's zone
-- (mirrors ACCOUNT_METRICS_POLICY.runTime)
-- -----------------------------------------------------------------------------
create or replace function private.next_account_metrics_run(p_organization_id uuid)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_zone  text;
  v_local timestamp;
  v_run   timestamptz;
begin
  select s.timezone into v_zone from public.organization_settings s where s.organization_id = p_organization_id;
  v_zone := coalesce(v_zone, 'America/Sao_Paulo');
  v_local := now() at time zone v_zone;
  v_run := (date_trunc('day', v_local) + interval '6 hours') at time zone v_zone;
  if v_run <= now() then
    v_run := (date_trunc('day', v_local) + interval '1 day' + interval '6 hours') at time zone v_zone;
  end if;
  return v_run;
end;
$$;

revoke all on function private.next_account_metrics_run(uuid) from public;

-- -----------------------------------------------------------------------------
-- 2. account_metric_collections — collection state, one row per account
-- -----------------------------------------------------------------------------
create table public.account_metric_collections (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  social_account_id      uuid not null,
  platform               text not null check (platform in ('instagram')),
  external_account_id    text not null check (external_account_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- active: runs every day; paused: token/permission/account problem (resumes after a reconnection).
  status                 text not null default 'active' check (status in ('active', 'paused')),
  pause_reason           text check (pause_reason in ('missing_permission', 'token_invalid', 'account_disconnected', 'account_changed')),
  paused_at              timestamptz,
  next_due_at            timestamptz,
  -- The local day of the run in progress (its retries) and its counters.
  run_date               date,
  run_attempts           smallint not null default 0 check (run_attempts between 0 and 100),
  run_deferrals          smallint not null default 0 check (run_deferrals between 0 and 100),
  -- The last local day whose run ended (collected or given up).
  last_run_date          date,
  last_collected_at      timestamptz,
  last_attempt_at        timestamptz,
  -- Our error category (lib/publishing/adapters/instagram-insights.ts) and the platform's numbers.
  last_error_code        text check (last_error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  last_platform_status   integer,
  last_platform_code     integer,
  last_platform_subcode  integer,
  locked_at              timestamptz,
  lock_token             uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  unique (social_account_id),
  unique (id, organization_id),
  foreign key (social_account_id, organization_id)
    references public.social_accounts (id, organization_id)
    on delete cascade,

  constraint account_metric_collections_active_shape check (status <> 'active' or next_due_at is not null),
  constraint account_metric_collections_paused_shape check (status <> 'paused' or (pause_reason is not null and paused_at is not null)),
  constraint account_metric_collections_lock_shape check ((locked_at is null) = (lock_token is null))
);

comment on table public.account_metric_collections is
  'Daily account metrics collection state of one social account (run, retries, pause, lock). Written by the backend (service_role); members read. Never a token or a platform message.';

create index account_metric_collections_due_idx on public.account_metric_collections (next_due_at) where status = 'active';
create index account_metric_collections_paused_idx on public.account_metric_collections (social_account_id) where status = 'paused';
create index account_metric_collections_org_idx on public.account_metric_collections (organization_id);

create trigger account_metric_collections_set_updated_at
  before update on public.account_metric_collections
  for each row execute function private.set_updated_at();

revoke all on public.account_metric_collections from anon, authenticated, service_role;
grant select, insert, update on public.account_metric_collections to service_role;
grant select on public.account_metric_collections to authenticated;

alter table public.account_metric_collections enable row level security;

create policy "Members can view account metric collections"
  on public.account_metric_collections for select
  to authenticated
  using (private.is_org_member(organization_id));

-- -----------------------------------------------------------------------------
-- 3. account_metric_snapshots — one row per account and local day, fill-once
-- -----------------------------------------------------------------------------

-- {"metric": "metric_unsupported" | "insufficient_audience" | "not_returned", …}
create or replace function private.is_unavailable_metrics(p_value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_value) = 'object'
     and not exists (
       select 1 from jsonb_each(p_value) e
        where e.key !~ '^[a-z_]{1,64}$'
           or jsonb_typeof(e.value) <> 'string'
           or (e.value #>> '{}') not in ('metric_unsupported', 'insufficient_audience', 'not_returned')
     );
$$;

-- {"metric": {"breakdown": {"KEY": number, …}}, …} (keys as Meta sends them, numbers only)
create or replace function private.is_metric_breakdowns(p_value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_value) = 'object'
     and not exists (
       select 1 from jsonb_each(p_value) m
        where m.key !~ '^[a-z_]{1,64}$'
           or jsonb_typeof(m.value) <> 'object'
           or exists (
             select 1 from jsonb_each(m.value) b
              where b.key !~ '^[a-z_]{1,64}$'
                 or jsonb_typeof(b.value) <> 'object'
                 or exists (
                   select 1 from jsonb_each(b.value) k
                    where char_length(k.key) not between 1 and 80 or jsonb_typeof(k.value) <> 'number'
                 )
           )
     );
$$;

revoke all on function private.is_unavailable_metrics(jsonb) from public;
revoke all on function private.is_metric_breakdowns(jsonb) from public;
-- The backend writes the rows these checks guard (lesson of 0024).
grant execute on function private.is_unavailable_metrics(jsonb) to service_role;
grant execute on function private.is_metric_breakdowns(jsonb) to service_role;

create table public.account_metric_snapshots (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  social_account_id      uuid not null,
  external_account_id    text not null check (external_account_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  platform               text not null check (platform in ('instagram')),
  -- The civil day in `timezone` (the organization's zone at the first write).
  metric_date            date not null,
  timezone               text not null check (char_length(timezone) between 1 and 64 and timezone ~ '^[A-Za-z][A-Za-z0-9_+/-]*$'),
  -- First write of the row.
  collected_at           timestamptz not null,

  -- GET /me: the values observed at counts_collected_at (the morning after metric_date), not at 23:59.
  counts_collected_at    timestamptz,
  followers_count        bigint check (followers_count >= 0),
  follows_count          bigint check (follows_count >= 0),
  media_count            bigint check (media_count >= 0),

  -- GET /<IG_ID>/insights (period=day, metric_type=total_value) over [insights_since, insights_until).
  insights_collected_at  timestamptz,
  insights_since         timestamptz,
  insights_until         timestamptz,
  reach                  bigint check (reach >= 0),
  views                  bigint check (views >= 0),
  accounts_engaged       bigint check (accounts_engaged >= 0),
  total_interactions     bigint check (total_interactions >= 0),
  likes                  bigint check (likes >= 0),
  comments               bigint check (comments >= 0),
  saves                  bigint check (saves >= 0),
  shares                 bigint check (shares >= 0),
  replies                bigint check (replies >= 0),
  reposts                bigint check (reposts >= 0),
  profile_links_taps     bigint check (profile_links_taps >= 0),
  -- Derived from the follow_type breakdown only when its meaning is confirmed; otherwise null.
  follows                bigint check (follows >= 0),
  unfollows              bigint check (unfollows >= 0),
  -- Raw breakdowns: {"follows_and_unfollows": {"follow_type": {"FOLLOWER": 3, "NON_FOLLOWER": 1}}}.
  breakdowns             jsonb not null default '{}'::jsonb check (private.is_metric_breakdowns(breakdowns)),
  -- Metrics without a number and why: {"saves": "not_returned"}.
  unavailable_metrics    jsonb not null default '{}'::jsonb check (private.is_unavailable_metrics(unavailable_metrics)),

  api_version            text not null check (api_version ~ '^v[0-9]{1,3}\.[0-9]{1,2}$'),
  catalog_version        text not null check (catalog_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  -- {"follows_semantics": "unverified" | "confirmed"}: under which reading follows/unfollows were derived.
  extra                  jsonb not null default '{}'::jsonb check (jsonb_typeof(extra) = 'object'),
  -- SHA-256 (hex) of the canonical JSON of the values and breakdowns (lib/insights/hash.ts).
  values_hash            text not null check (values_hash ~ '^[0-9a-f]{64}$'),
  settled                boolean not null default false,
  settled_at             timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  unique (social_account_id, metric_date),
  foreign key (social_account_id, organization_id)
    references public.social_accounts (id, organization_id)
    on delete cascade,

  constraint account_metric_snapshots_counts_shape check (
    counts_collected_at is not null or (followers_count is null and follows_count is null and media_count is null)
  ),
  constraint account_metric_snapshots_settled_shape check (
    settled = (settled_at is not null) and settled = (insights_collected_at is not null)
  ),
  constraint account_metric_snapshots_insights_shape check (
    (insights_collected_at is not null and insights_since is not null and insights_until is not null and insights_since < insights_until)
    or (insights_collected_at is null and insights_since is null and insights_until is null
        and reach is null and views is null and accounts_engaged is null and total_interactions is null
        and likes is null and comments is null and saves is null and shares is null and replies is null
        and reposts is null and profile_links_taps is null and follows is null and unfollows is null
        and breakdowns = '{}'::jsonb and unavailable_metrics = '{}'::jsonb)
  )
);

comment on table public.account_metric_snapshots is
  'Daily account metrics (fill-once): counts observed the morning after metric_date, settled insights of metric_date (null = not returned, never 0). Written by the backend; members read.';
comment on column public.account_metric_snapshots.followers_count is
  'Followers observed at counts_collected_at (the morning after metric_date), NOT an exact 23:59 value of metric_date.';

create index account_metric_snapshots_org_date_idx on public.account_metric_snapshots (organization_id, metric_date desc);

-- Identity: the row belongs to the account's Instagram account (the composite FK already fixes the organization).
create or replace function private.check_account_metric_snapshot_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.social_accounts a
     where a.id = new.social_account_id and a.organization_id = new.organization_id
       and a.external_account_id = new.external_account_id and a.platform = new.platform
  ) then
    raise exception 'The snapshot does not match its social account'
      using errcode = '23514', hint = 'account_metric_snapshot_identity';
  end if;
  return new;
end;
$$;

revoke all on function private.check_account_metric_snapshot_identity() from public;

create trigger account_metric_snapshots_identity
  before insert on public.account_metric_snapshots
  for each row execute function private.check_account_metric_snapshot_identity();

-- Fill-once: the counts are filled once; the insights are filled once and settle the row; nothing else, ever.
create or replace function private.enforce_account_metric_fill_once()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_counts_changed   boolean;
  v_insights_changed boolean;
begin
  if old.settled then
    raise exception 'A settled account metric snapshot never changes'
      using errcode = '23514', hint = 'account_metric_settled';
  end if;
  if (new.id, new.organization_id, new.social_account_id, new.external_account_id, new.platform,
      new.metric_date, new.timezone, new.collected_at, new.created_at)
     is distinct from
     (old.id, old.organization_id, old.social_account_id, old.external_account_id, old.platform,
      old.metric_date, old.timezone, old.collected_at, old.created_at) then
    raise exception 'The identity of an account metric snapshot never changes'
      using errcode = '23514', hint = 'account_metric_identity';
  end if;

  v_counts_changed := (new.counts_collected_at, new.followers_count, new.follows_count, new.media_count)
    is distinct from (old.counts_collected_at, old.followers_count, old.follows_count, old.media_count);
  v_insights_changed := (new.insights_collected_at, new.insights_since, new.insights_until, new.reach, new.views,
      new.accounts_engaged, new.total_interactions, new.likes, new.comments, new.saves, new.shares, new.replies,
      new.reposts, new.profile_links_taps, new.follows, new.unfollows, new.breakdowns, new.unavailable_metrics,
      new.settled, new.settled_at)
    is distinct from (old.insights_collected_at, old.insights_since, old.insights_until, old.reach, old.views,
      old.accounts_engaged, old.total_interactions, old.likes, old.comments, old.saves, old.shares, old.replies,
      old.reposts, old.profile_links_taps, old.follows, old.unfollows, old.breakdowns, old.unavailable_metrics,
      old.settled, old.settled_at);

  if v_counts_changed and (old.counts_collected_at is not null or new.counts_collected_at is null) then
    raise exception 'The counts of an account metric snapshot are written once'
      using errcode = '23514', hint = 'account_metric_counts_once';
  end if;
  if v_insights_changed and not new.settled then
    raise exception 'The insights of an account metric snapshot are written once, settled'
      using errcode = '23514', hint = 'account_metric_insights_once';
  end if;
  if not v_counts_changed and not v_insights_changed then
    raise exception 'Nothing to fill in this account metric snapshot'
      using errcode = '23514', hint = 'account_metric_fill_once';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_account_metric_fill_once() from public;

create trigger account_metric_snapshots_fill_once
  before update on public.account_metric_snapshots
  for each row execute function private.enforce_account_metric_fill_once();

create trigger account_metric_snapshots_set_updated_at
  before update on public.account_metric_snapshots
  for each row execute function private.set_updated_at();

-- No delete grant: rows go only with their organization or account (cascade).
revoke all on public.account_metric_snapshots from anon, authenticated, service_role;
grant select, insert, update on public.account_metric_snapshots to service_role;
grant select on public.account_metric_snapshots to authenticated;

alter table public.account_metric_snapshots enable row level security;

create policy "Members can view account metric snapshots"
  on public.account_metric_snapshots for select
  to authenticated
  using (private.is_org_member(organization_id));

-- -----------------------------------------------------------------------------
-- 4. A new connection starts its collection (never blocks the connection)
-- -----------------------------------------------------------------------------
create or replace function private.start_account_metrics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.account_metric_collections (
      organization_id, social_account_id, platform, external_account_id, status, next_due_at
    )
    values (new.organization_id, new.id, new.platform, new.external_account_id, 'active',
            private.next_account_metrics_run(new.organization_id))
    on conflict (social_account_id) do nothing;
  exception when others then
    raise warning 'account_metric_collections not started for social account % (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function private.start_account_metrics() from public;

create trigger social_accounts_start_account_metrics
  after insert on public.social_accounts
  for each row execute function private.start_account_metrics();

-- -----------------------------------------------------------------------------
-- 5. The worker's claim (backend only)
--
-- 1) paused rows whose account can be read again (connected, not expired, the
--    same Instagram account, the insights permission) AND was reconnected or
--    verified after the pause go back to active, due now (the worker applies
--    the 06:00 rule);
-- 2) takes up to p_limit active due rows (free, or locked longer than
--    p_stale_after), each by exactly one caller, with a new lock token.
-- -----------------------------------------------------------------------------
create or replace function public.claim_due_account_metrics(
  p_limit               integer default 5,
  p_stale_after         interval default interval '5 minutes',
  p_required_permission text default 'instagram_business_manage_insights',
  p_organization_id     uuid default null
)
returns setof public.account_metric_collections
language plpgsql
set search_path = ''
as $$
begin
  update public.account_metric_collections c
     set status = 'active', pause_reason = null, paused_at = null, next_due_at = now(),
         locked_at = null, lock_token = null
    from public.social_accounts a
   where c.status = 'paused'
     and a.id = c.social_account_id and a.organization_id = c.organization_id
     and a.status = 'connected'
     and (a.expires_at is null or a.expires_at > now())
     and a.external_account_id = c.external_account_id
     and p_required_permission = any (a.permissions)
     and greatest(a.connected_at, coalesce(a.last_verified_at, a.connected_at)) > c.paused_at
     and (p_organization_id is null or c.organization_id = p_organization_id);

  return query
  update public.account_metric_collections c
     set locked_at = now(), lock_token = gen_random_uuid()
   where c.id in (
     select c2.id
       from public.account_metric_collections c2
      where (p_organization_id is null or c2.organization_id = p_organization_id)
        and c2.status = 'active'
        and c2.next_due_at <= now()
        and (c2.lock_token is null or c2.locked_at < now() - p_stale_after)
      order by c2.next_due_at
      limit greatest(1, least(p_limit, 50))
        for update of c2 skip locked
   )
  returning c.*;
end;
$$;

revoke all on function public.claim_due_account_metrics(integer, interval, text, uuid) from public, anon, authenticated;
grant execute on function public.claim_due_account_metrics(integer, interval, text, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 6. Recording a run (backend only)
--
-- p_state: the row's new state (every key written, null included): status,
--   pause_reason, paused_at, next_due_at, run_date, run_attempts,
--   run_deferrals, last_run_date, last_collected_at, last_attempt_at,
--   last_error_code, last_platform_status, last_platform_code,
--   last_platform_subcode.
-- p_snapshots: [{metric_date, timezone, collected_at, api_version,
--   catalog_version, values_hash, extra,
--   counts: null | {collected_at, followers_count, follows_count, media_count},
--   insights: null | {collected_at, since, until, values: {reach, …, follows,
--   unfollows}, breakdowns, unavailable_metrics}}, …]
-- Only the holder of p_lock_token writes (the lock is released); returns false
-- when the lock was lost (nothing written). A part already filled is skipped
-- (never overwritten, never duplicated).
-- -----------------------------------------------------------------------------
create or replace function public.record_account_metric_run(
  p_id         uuid,
  p_lock_token uuid,
  p_state      jsonb,
  p_snapshots  jsonb default '[]'::jsonb
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_row      public.account_metric_collections%rowtype;
  v_item     jsonb;
  v_counts   jsonb;
  v_insights jsonb;
  v_values   jsonb;
  v_inserted uuid;
begin
  update public.account_metric_collections c
     set status                = p_state ->> 'status',
         pause_reason          = p_state ->> 'pause_reason',
         paused_at             = (p_state ->> 'paused_at')::timestamptz,
         next_due_at           = (p_state ->> 'next_due_at')::timestamptz,
         run_date              = (p_state ->> 'run_date')::date,
         run_attempts          = coalesce((p_state ->> 'run_attempts')::smallint, 0),
         run_deferrals         = coalesce((p_state ->> 'run_deferrals')::smallint, 0),
         last_run_date         = (p_state ->> 'last_run_date')::date,
         last_collected_at     = (p_state ->> 'last_collected_at')::timestamptz,
         last_attempt_at       = (p_state ->> 'last_attempt_at')::timestamptz,
         last_error_code       = p_state ->> 'last_error_code',
         last_platform_status  = (p_state ->> 'last_platform_status')::integer,
         last_platform_code    = (p_state ->> 'last_platform_code')::integer,
         last_platform_subcode = (p_state ->> 'last_platform_subcode')::integer,
         locked_at             = null,
         lock_token            = null
   where c.id = p_id and c.lock_token = p_lock_token
  returning c.* into v_row;
  if not found then
    return false;
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_snapshots, '[]'::jsonb)) loop
    v_counts := nullif(v_item -> 'counts', 'null'::jsonb);
    v_insights := nullif(v_item -> 'insights', 'null'::jsonb);
    v_values := coalesce(v_insights -> 'values', '{}'::jsonb);
    continue when v_counts is null and v_insights is null;

    v_inserted := null;
    insert into public.account_metric_snapshots (
      organization_id, social_account_id, external_account_id, platform, metric_date, timezone, collected_at,
      counts_collected_at, followers_count, follows_count, media_count,
      insights_collected_at, insights_since, insights_until,
      reach, views, accounts_engaged, total_interactions, likes, comments, saves, shares, replies, reposts,
      profile_links_taps, follows, unfollows, breakdowns, unavailable_metrics,
      api_version, catalog_version, extra, values_hash, settled, settled_at
    )
    values (
      v_row.organization_id, v_row.social_account_id, v_row.external_account_id, v_row.platform,
      (v_item ->> 'metric_date')::date, v_item ->> 'timezone', (v_item ->> 'collected_at')::timestamptz,
      (v_counts ->> 'collected_at')::timestamptz, (v_counts ->> 'followers_count')::bigint,
      (v_counts ->> 'follows_count')::bigint, (v_counts ->> 'media_count')::bigint,
      (v_insights ->> 'collected_at')::timestamptz, (v_insights ->> 'since')::timestamptz, (v_insights ->> 'until')::timestamptz,
      (v_values ->> 'reach')::bigint, (v_values ->> 'views')::bigint, (v_values ->> 'accounts_engaged')::bigint,
      (v_values ->> 'total_interactions')::bigint, (v_values ->> 'likes')::bigint, (v_values ->> 'comments')::bigint,
      (v_values ->> 'saves')::bigint, (v_values ->> 'shares')::bigint, (v_values ->> 'replies')::bigint,
      (v_values ->> 'reposts')::bigint, (v_values ->> 'profile_links_taps')::bigint,
      (v_values ->> 'follows')::bigint, (v_values ->> 'unfollows')::bigint,
      coalesce(v_insights -> 'breakdowns', '{}'::jsonb), coalesce(v_insights -> 'unavailable_metrics', '{}'::jsonb),
      v_item ->> 'api_version', v_item ->> 'catalog_version', coalesce(v_item -> 'extra', '{}'::jsonb),
      v_item ->> 'values_hash', v_insights is not null,
      case when v_insights is not null then (v_insights ->> 'collected_at')::timestamptz end
    )
    on conflict (social_account_id, metric_date) do nothing
    returning id into v_inserted;
    continue when v_inserted is not null;

    -- The row exists: fill only what is still empty.
    if v_counts is not null then
      update public.account_metric_snapshots s
         set counts_collected_at = (v_counts ->> 'collected_at')::timestamptz,
             followers_count = (v_counts ->> 'followers_count')::bigint,
             follows_count = (v_counts ->> 'follows_count')::bigint,
             media_count = (v_counts ->> 'media_count')::bigint,
             values_hash = v_item ->> 'values_hash'
       where s.social_account_id = v_row.social_account_id
         and s.metric_date = (v_item ->> 'metric_date')::date
         and s.counts_collected_at is null and not s.settled;
    end if;
    if v_insights is not null then
      update public.account_metric_snapshots s
         set insights_collected_at = (v_insights ->> 'collected_at')::timestamptz,
             insights_since = (v_insights ->> 'since')::timestamptz,
             insights_until = (v_insights ->> 'until')::timestamptz,
             reach = (v_values ->> 'reach')::bigint, views = (v_values ->> 'views')::bigint,
             accounts_engaged = (v_values ->> 'accounts_engaged')::bigint,
             total_interactions = (v_values ->> 'total_interactions')::bigint,
             likes = (v_values ->> 'likes')::bigint, comments = (v_values ->> 'comments')::bigint,
             saves = (v_values ->> 'saves')::bigint, shares = (v_values ->> 'shares')::bigint,
             replies = (v_values ->> 'replies')::bigint, reposts = (v_values ->> 'reposts')::bigint,
             profile_links_taps = (v_values ->> 'profile_links_taps')::bigint,
             follows = (v_values ->> 'follows')::bigint, unfollows = (v_values ->> 'unfollows')::bigint,
             breakdowns = coalesce(v_insights -> 'breakdowns', '{}'::jsonb),
             unavailable_metrics = coalesce(v_insights -> 'unavailable_metrics', '{}'::jsonb),
             api_version = v_item ->> 'api_version',
             catalog_version = v_item ->> 'catalog_version',
             extra = coalesce(v_item -> 'extra', '{}'::jsonb),
             values_hash = v_item ->> 'values_hash',
             settled = true,
             settled_at = (v_insights ->> 'collected_at')::timestamptz
       where s.social_account_id = v_row.social_account_id
         and s.metric_date = (v_item ->> 'metric_date')::date
         and not s.settled;
    end if;
  end loop;
  return true;
end;
$$;

revoke all on function public.record_account_metric_run(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_account_metric_run(uuid, uuid, jsonb, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- 7. The clock also wakes the worker for account metrics
--
-- Everything of 0023 is unchanged; added: an account collection due (free or
-- stale lock, 5 min = ACCOUNT_METRICS_POLICY.staleAfterMs) or a paused one
-- that can resume.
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
     )
     and not exists (
       select 1 from public.account_metric_collections c
        where c.status = 'active'
          and c.next_due_at <= now()
          and (c.lock_token is null or c.locked_at < now() - interval '5 minutes')
     )
     and not exists (
       select 1
         from public.account_metric_collections c
         join public.social_accounts a on a.id = c.social_account_id and a.organization_id = c.organization_id
        where c.status = 'paused'
          and a.status = 'connected'
          and (a.expires_at is null or a.expires_at > now())
          and a.external_account_id = c.external_account_id
          and 'instagram_business_manage_insights' = any (a.permissions)
          and greatest(a.connected_at, coalesce(a.last_verified_at, a.connected_at)) > c.paused_at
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
-- 8. Accounts that already exist enter the collection (first run at the next
-- 06:00 local; no platform call here)
-- -----------------------------------------------------------------------------
insert into public.account_metric_collections (organization_id, social_account_id, platform, external_account_id, status, next_due_at)
select a.organization_id, a.id, a.platform, a.external_account_id, 'active', private.next_account_metrics_run(a.organization_id)
  from public.social_accounts a
on conflict (social_account_id) do nothing;
