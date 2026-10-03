-- =============================================================================
-- 0020 — Scheduler: scheduled publications, automatic retry, token renewal
--
-- The database is the clock and the source of truth of the jobs:
--  * pg_cron runs private.invoke_scheduler() every minute. When something is
--    due (a scheduled publication, a retry, an attempt whose lock went stale,
--    a token to renew or an expired connection), it calls the app's internal
--    endpoint (POST /api/internal/scheduler) through pg_net with a shared
--    secret. The URL and the secret live in Supabase Vault
--    (autopilot_scheduler_url, autopilot_scheduler_secret), never in this
--    file: without them the job does nothing;
--  * the app's worker takes the due publications with
--    public.claim_due_publications() (atomic: FOR UPDATE SKIP LOCKED, one
--    worker per row, a lock token per attempt) and publishes them with the
--    Publishing Engine of 0019 — the same code as "Publicar agora".
--
-- Publication states (publications.status):
--   scheduled  — waiting for scheduled_for (cancellable, the time can change);
--   pending    — a transient failure, waiting for next_retry_at (cancellable);
--   publishing — one attempt holds the row (locked_at + lock_token);
--   published  — final;
--   failed     — final for the automation (a user can try again or reschedule);
--   cancelled  — final.
-- Transitions (also enforced below):
--   insert → scheduled | publishing
--   scheduled  → scheduled (new time) | publishing | failed | cancelled
--   pending    → scheduled | publishing | failed | cancelled
--   publishing → published | failed | pending | cancelled
--   failed     → scheduled | publishing | pending | cancelled
-- Entering scheduled or publishing checks readiness again (approved content,
-- current approved creative, connected account, supported format).
--
-- Also:
--  * organization_settings.timezone: the organization's IANA time zone (the UI
--    shows times in it; the database stores timestamptz);
--  * publication_attempts: one row per attempt (manual or automatic) — when it
--    started and ended, the result and the internal error code. Never a token,
--    a signed URL or a header;
--  * social_accounts: when the token was last renewed, when a renewal was last
--    tried and how many failed in a row;
--  * reopening approved content cancels its scheduled publication.
-- =============================================================================

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- -----------------------------------------------------------------------------
-- 1. Organization time zone
-- -----------------------------------------------------------------------------
alter table public.organization_settings
  add column timezone text not null default 'America/Sao_Paulo'
    constraint organization_settings_timezone_format
    check (char_length(timezone) between 1 and 64 and timezone ~ '^[A-Za-z][A-Za-z0-9_+/-]*$');

comment on column public.organization_settings.timezone is
  'IANA time zone of the organization: scheduled times are shown and typed in it (stored as timestamptz).';

-- A name Postgres knows (the app checks the same with Intl).
create or replace function private.check_organization_timezone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.timezone is distinct from old.timezone then
    if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
      raise exception 'Unknown time zone'
        using errcode = '23514', hint = 'organization_timezone_invalid';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.check_organization_timezone() from public;

create trigger organization_settings_check_timezone
  before insert or update of timezone on public.organization_settings
  for each row execute function private.check_organization_timezone();

-- -----------------------------------------------------------------------------
-- 2. publications: scheduled state, retry time, lock token
-- -----------------------------------------------------------------------------
alter table public.publications drop constraint publications_status_check;
alter table public.publications add constraint publications_status_check
  check (status in ('scheduled', 'pending', 'publishing', 'published', 'failed', 'cancelled'));

alter table public.publications
  -- When a transient failure is tried again (status pending).
  add column next_retry_at timestamptz,
  -- Owner of the running attempt: progress is only recorded by the attempt
  -- holding this token (a taken-over attempt can no longer write).
  add column lock_token uuid;

alter table public.publications drop constraint publications_publishing_shape;
alter table public.publications add constraint publications_publishing_shape
  check (status <> 'publishing' or (locked_at is not null and started_at is not null and lock_token is not null));
alter table public.publications add constraint publications_scheduled_shape
  check (status <> 'scheduled' or scheduled_for is not null);
alter table public.publications add constraint publications_pending_shape
  check (status <> 'pending' or next_retry_at is not null);

comment on column public.publications.scheduled_for is
  'When a scheduled publication goes out (null: published on demand).';

create index publications_scheduled_due_idx on public.publications (scheduled_for) where status = 'scheduled';
create index publications_retry_due_idx on public.publications (next_retry_at) where status = 'pending';
create index publications_publishing_lock_idx on public.publications (locked_at) where status = 'publishing';

-- Rules of 0019 with the new states and transitions.
create or replace function private.enforce_publication_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_content  record;
  v_creative record;
  v_account  record;
  v_same     public.publications%rowtype;
begin
  if tg_op = 'UPDATE' then
    -- A profile deletion only clears requested_by (on delete set null): allowed
    -- even on a final row, nothing else about it changes.
    v_same := new;
    v_same.requested_by := old.requested_by;
    v_same.updated_at := old.updated_at;
    if v_same is not distinct from old then
      return new;
    end if;
    -- Final states.
    if old.status = 'published' then
      raise exception 'A published publication is final'
        using errcode = '23514', hint = 'publication_final';
    end if;
    if old.status = 'cancelled' then
      raise exception 'A cancelled publication is final'
        using errcode = '23514', hint = 'publication_final';
    end if;
    -- Identity never changes.
    if new.organization_id is distinct from old.organization_id
       or new.content_id is distinct from old.content_id
       or new.platform is distinct from old.platform then
      raise exception 'A publication cannot move to another content or organization'
        using errcode = '23514', hint = 'publication_identity';
    end if;
    -- Allowed transitions.
    if new.status is distinct from old.status and not (
         (old.status = 'scheduled'  and new.status in ('publishing', 'failed', 'cancelled'))
      or (old.status = 'pending'    and new.status in ('scheduled', 'publishing', 'failed', 'cancelled'))
      or (old.status = 'publishing' and new.status in ('published', 'failed', 'pending', 'cancelled'))
      or (old.status = 'failed'     and new.status in ('scheduled', 'publishing', 'pending', 'cancelled'))
    ) then
      raise exception 'Invalid publication status change'
        using errcode = '23514', hint = 'publication_invalid_status_change';
    end if;
  elsif new.status not in ('scheduled', 'publishing') then
    raise exception 'A publication starts scheduled or publishing'
      using errcode = '23514', hint = 'publication_invalid_status_change';
  end if;

  -- Scheduling or starting an attempt: everything must be ready, now.
  if new.status in ('scheduled', 'publishing')
     and (tg_op = 'INSERT'
          or old.status is distinct from new.status
          or new.creative_id is distinct from old.creative_id
          or new.social_account_id is distinct from old.social_account_id) then

    -- Locks the content row: a concurrent reopen waits for this transaction.
    select c.status, c.type, c.platform into v_content
      from public.content_items c
     where c.id = new.content_id and c.organization_id = new.organization_id
       for share;
    if not found then
      raise exception 'Content not found in this organization'
        using errcode = '23514', hint = 'publication_content_missing';
    end if;
    if v_content.status not in ('approved', 'scheduled') then
      raise exception 'Only approved content can be published'
        using errcode = '23514', hint = 'publication_content_not_approved';
    end if;
    if v_content.platform is distinct from new.platform then
      raise exception 'The content is for another platform'
        using errcode = '23514', hint = 'publication_platform_mismatch';
    end if;
    if not ((v_content.type = 'post' and new.format = 'feed_image')
         or (v_content.type = 'story' and new.format = 'story_image')) then
      raise exception 'This content format cannot be published yet'
        using errcode = '23514', hint = 'publication_unsupported_format';
    end if;

    select cr.status, cr.is_current, cr.content_id, cr.preset into v_creative
      from public.content_creatives cr
     where cr.id = new.creative_id and cr.organization_id = new.organization_id
       for share;
    if not found or v_creative.content_id <> new.content_id then
      raise exception 'Creative not found for this content'
        using errcode = '23514', hint = 'publication_creative_missing';
    end if;
    if not v_creative.is_current or v_creative.status <> 'approved' then
      raise exception 'Only the current approved creative can be published'
        using errcode = '23514', hint = 'publication_creative_not_approved';
    end if;
    if not ((new.format = 'feed_image' and v_creative.preset = 'feed_portrait')
         or (new.format = 'story_image' and v_creative.preset = 'story')) then
      raise exception 'The creative does not match the publication format'
        using errcode = '23514', hint = 'publication_unsupported_format';
    end if;

    select a.status, a.platform, a.expires_at into v_account
      from public.social_accounts a
     where a.id = new.social_account_id and a.organization_id = new.organization_id
       for share;
    if not found or v_account.platform <> new.platform then
      raise exception 'Social account not found in this organization'
        using errcode = '23514', hint = 'publication_account_missing';
    end if;
    if v_account.status <> 'connected' or (v_account.expires_at is not null and v_account.expires_at <= now()) then
      raise exception 'The social account is not connected'
        using errcode = '23514', hint = 'publication_account_not_connected';
    end if;
  end if;

  return new;
end;
$$;

-- The publication code of a rule violation (hint of the trigger above).
create or replace function private.publication_rule_code(p_hint text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_hint
    when 'publication_content_not_approved' then 'content_not_approved'
    when 'publication_creative_not_approved' then 'creative_not_approved'
    when 'publication_account_not_connected' then 'account_disconnected'
    when 'publication_unsupported_format' then 'unsupported_format'
    when 'publication_platform_mismatch' then 'unsupported_format'
    when 'publication_content_missing' then 'not_found'
    when 'publication_creative_missing' then 'creative_not_approved'
    when 'publication_account_missing' then 'account_disconnected'
    else 'unexpected'
  end;
$$;

revoke all on function private.publication_rule_code(text) from public;

-- -----------------------------------------------------------------------------
-- 3. "Publicar agora" (0019) also takes a scheduled publication or a waiting retry
-- -----------------------------------------------------------------------------
create or replace function public.reserve_publication(
  p_organization_id   uuid,
  p_content_id        uuid,
  p_creative_id       uuid,
  p_social_account_id uuid,
  p_platform          text,
  p_format            text,
  p_requested_by      uuid,
  p_stale_after       interval default interval '10 minutes'
)
returns setof public.publications
language sql
set search_path = ''
as $$
  insert into public.publications as p (
    organization_id, content_id, creative_id, social_account_id, platform, format,
    status, started_at, locked_at, lock_token, attempts, requested_by
  )
  values (
    p_organization_id, p_content_id, p_creative_id, p_social_account_id, p_platform, p_format,
    'publishing', now(), now(), gen_random_uuid(), 1, p_requested_by
  )
  on conflict (content_id, platform) where status <> 'cancelled'
  do update set
    status            = 'publishing',
    creative_id       = case when p.status in ('failed', 'scheduled', 'pending') then excluded.creative_id else p.creative_id end,
    social_account_id = case when p.status in ('failed', 'scheduled', 'pending') then excluded.social_account_id else p.social_account_id end,
    format            = case when p.status in ('failed', 'scheduled', 'pending') then excluded.format else p.format end,
    container_id      = case
                          when p.status in ('failed', 'scheduled', 'pending')
                           and (p.creative_id <> excluded.creative_id or p.social_account_id <> excluded.social_account_id)
                            then null
                          else p.container_id
                        end,
    -- Published on demand from now on (no automatic retry).
    scheduled_for     = null,
    next_retry_at     = null,
    started_at        = now(),
    locked_at         = now(),
    lock_token        = gen_random_uuid(),
    attempts          = p.attempts + 1,
    requested_by      = excluded.requested_by,
    last_error_code   = null,
    last_error_message = null,
    completed_at      = null
  where p.organization_id = excluded.organization_id
    and (p.status in ('failed', 'scheduled', 'pending')
         or (p.status = 'publishing' and p.locked_at < now() - p_stale_after))
  returning p.*;
$$;

-- -----------------------------------------------------------------------------
-- 4. Scheduling (backend only)
--
-- Creates the scheduled publication of (content, platform), or moves an
-- existing scheduled / waiting / failed one to the new time (the attempt
-- count starts again). Returns no row while an attempt runs or when it was
-- already published: the caller reads the existing row to explain why.
-- -----------------------------------------------------------------------------
create or replace function public.schedule_publication(
  p_organization_id   uuid,
  p_content_id        uuid,
  p_creative_id       uuid,
  p_social_account_id uuid,
  p_platform          text,
  p_format            text,
  p_requested_by      uuid,
  p_scheduled_for     timestamptz
)
returns setof public.publications
language sql
set search_path = ''
as $$
  insert into public.publications as p (
    organization_id, content_id, creative_id, social_account_id, platform, format,
    status, scheduled_for, attempts, requested_by
  )
  values (
    p_organization_id, p_content_id, p_creative_id, p_social_account_id, p_platform, p_format,
    'scheduled', p_scheduled_for, 0, p_requested_by
  )
  on conflict (content_id, platform) where status <> 'cancelled'
  do update set
    status             = 'scheduled',
    scheduled_for      = excluded.scheduled_for,
    creative_id        = excluded.creative_id,
    social_account_id  = excluded.social_account_id,
    format             = excluded.format,
    container_id       = case
                           when p.creative_id <> excluded.creative_id or p.social_account_id <> excluded.social_account_id then null
                           else p.container_id
                         end,
    next_retry_at      = null,
    locked_at          = null,
    lock_token         = null,
    attempts           = 0,
    requested_by       = excluded.requested_by,
    last_error_code    = null,
    last_error_message = null,
    completed_at       = null
  where p.organization_id = excluded.organization_id
    and p.status in ('scheduled', 'pending', 'failed')
  returning p.*;
$$;

revoke all on function public.schedule_publication(uuid, uuid, uuid, uuid, text, text, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.schedule_publication(uuid, uuid, uuid, uuid, text, text, uuid, timestamptz) to service_role;

-- -----------------------------------------------------------------------------
-- 5. The worker's claim (backend only)
--
-- Takes up to p_limit due publications, each by exactly one caller
-- (FOR UPDATE SKIP LOCKED): scheduled ones whose time came, waiting retries,
-- and attempts whose lock is older than p_stale_after (a crashed worker; the
-- saved container is checked before anything new is created). Each one moves
-- to "publishing" with a new lock token and the current creative of the
-- content. One that is no longer ready (the trigger refuses it) becomes
-- "failed" with the reason, without stopping the others; a scheduled one more
-- than p_max_late late becomes "failed" (schedule_missed) instead of going out.
-- claimed_from: the state it was taken from (scheduled, pending, publishing).
-- -----------------------------------------------------------------------------
create or replace function public.claim_due_publications(
  p_limit           integer default 5,
  p_stale_after     interval default interval '10 minutes',
  p_max_late        interval default interval '6 hours',
  p_organization_id uuid default null
)
returns table (publication jsonb, claimed_from text)
language plpgsql
set search_path = ''
as $$
declare
  v_row      public.publications%rowtype;
  v_from     text;
  v_creative uuid;
  v_hint     text;
begin
  for v_row in
    select p.*
      from public.publications p
     where (p_organization_id is null or p.organization_id = p_organization_id)
       and ((p.status = 'scheduled' and p.scheduled_for <= now())
         or (p.status = 'pending' and p.next_retry_at <= now())
         or (p.status = 'publishing' and p.locked_at < now() - p_stale_after))
     order by coalesce(p.next_retry_at, p.scheduled_for, p.locked_at)
     limit greatest(1, least(p_limit, 50))
       for update of p skip locked
  loop
    v_from := v_row.status;

    if v_row.status = 'scheduled' and v_row.scheduled_for < now() - p_max_late then
      update public.publications
         set status = 'failed', last_error_code = 'schedule_missed', last_error_message = null,
             completed_at = now(), locked_at = null, lock_token = null, next_retry_at = null
       where id = v_row.id;
      continue;
    end if;

    select cr.id into v_creative
      from public.content_creatives cr
     where cr.content_id = v_row.content_id and cr.organization_id = v_row.organization_id and cr.is_current
     limit 1;

    begin
      update public.publications p
         set status        = 'publishing',
             creative_id   = coalesce(v_creative, p.creative_id),
             container_id  = case when v_creative is not null and v_creative <> p.creative_id then null else p.container_id end,
             started_at    = now(),
             locked_at     = now(),
             lock_token    = gen_random_uuid(),
             attempts      = p.attempts + 1,
             next_retry_at = null,
             last_error_code = null,
             last_error_message = null,
             completed_at  = null
       where p.id = v_row.id
      returning p.* into v_row;
      publication := to_jsonb(v_row);
      claimed_from := v_from;
      return next;
    exception when check_violation then
      get stacked diagnostics v_hint = pg_exception_hint;
      update public.publications
         set status = 'failed', last_error_code = private.publication_rule_code(v_hint), last_error_message = null,
             completed_at = now(), locked_at = null, lock_token = null, next_retry_at = null
       where id = v_row.id;
    end;
  end loop;
end;
$$;

revoke all on function public.claim_due_publications(integer, interval, interval, uuid) from public, anon, authenticated;
grant execute on function public.claim_due_publications(integer, interval, interval, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 6. Reopening approved content cancels its scheduled publication
-- -----------------------------------------------------------------------------
create or replace function private.cancel_publications_on_reopen()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status in ('approved', 'scheduled', 'published')
     and new.status not in ('approved', 'scheduled', 'published') then
    update public.publications
       set status = 'cancelled', last_error_code = 'content_reopened', last_error_message = null,
           completed_at = now(), next_retry_at = null
     where content_id = new.id
       and organization_id = new.organization_id
       and status in ('scheduled', 'pending');
  end if;
  return null;
end;
$$;

revoke all on function private.cancel_publications_on_reopen() from public;

create trigger content_items_cancel_publications_on_reopen
  after update of status on public.content_items
  for each row execute function private.cancel_publications_on_reopen();

-- -----------------------------------------------------------------------------
-- 7. publication_attempts — what each attempt did (members read)
-- -----------------------------------------------------------------------------
create table public.publication_attempts (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  publication_id     uuid not null,
  social_account_id  uuid,
  attempt            integer not null check (attempt between 1 and 1000),
  -- manual: "Publicar agora"; scheduled: the scheduled time came; retry: an
  -- automatic retry; recovery: an attempt taken over after its lock went stale.
  trigger            text not null check (trigger in ('manual', 'scheduled', 'retry', 'recovery')),
  started_at         timestamptz not null,
  finished_at        timestamptz not null,
  result             text not null check (result in ('published', 'failed', 'retry_scheduled', 'uncertain')),
  error_code         text check (error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  -- The platform's error numbers (support only; never a payload or a URL).
  platform_status    integer,
  platform_code      integer,
  platform_subcode   integer,
  platform_trace     text check (platform_trace ~ '^[A-Za-z0-9_-]{1,60}$'),
  next_retry_at      timestamptz,
  created_at         timestamptz not null default now(),

  foreign key (publication_id, organization_id)
    references public.publications (id, organization_id)
    on delete cascade
);

comment on table public.publication_attempts is
  'One row per publication attempt (manual or automatic): timing, result and internal error code. Written by the backend; members read. Never a token, URL or header.';

create index publication_attempts_publication_idx on public.publication_attempts (publication_id, organization_id, started_at desc);
create index publication_attempts_org_started_idx on public.publication_attempts (organization_id, started_at desc);

revoke all on public.publication_attempts from anon, authenticated;
grant all on public.publication_attempts to service_role;
grant select on public.publication_attempts to authenticated;

alter table public.publication_attempts enable row level security;

create policy "Members can view publication attempts"
  on public.publication_attempts for select
  to authenticated
  using (private.is_org_member(organization_id));

-- -----------------------------------------------------------------------------
-- 8. Token renewal (backend only)
-- -----------------------------------------------------------------------------
alter table public.social_accounts
  add column token_refreshed_at          timestamptz,
  add column token_refresh_attempted_at  timestamptz,
  add column token_refresh_failures      smallint not null default 0 check (token_refresh_failures between 0 and 1000);

-- Takes up to p_limit connected accounts whose token expires within p_window,
-- is at least p_min_age old (Instagram refreshes only those) and was not tried
-- in the last p_retry_after. Marks them as tried now: a concurrent worker
-- skips them.
create or replace function public.claim_token_refresh(
  p_window          interval default interval '10 days',
  p_min_age         interval default interval '24 hours',
  p_retry_after     interval default interval '6 hours',
  p_limit           integer default 5,
  p_organization_id uuid default null
)
returns setof public.social_accounts
language sql
set search_path = ''
as $$
  update public.social_accounts a
     set token_refresh_attempted_at = now()
   where a.id in (
     select a2.id
       from public.social_accounts a2
       join public.social_account_tokens t
         on t.social_account_id = a2.id and t.organization_id = a2.organization_id
      where a2.status = 'connected'
        and a2.expires_at is not null
        and a2.expires_at > now()
        and a2.expires_at <= now() + p_window
        and t.issued_at <= now() - p_min_age
        and (a2.token_refresh_attempted_at is null or a2.token_refresh_attempted_at <= now() - p_retry_after)
        and (p_organization_id is null or a2.organization_id = p_organization_id)
      order by a2.expires_at
      limit greatest(1, least(p_limit, 50))
        for update of a2 skip locked
   )
  returning a.*;
$$;

revoke all on function public.claim_token_refresh(interval, interval, interval, integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_token_refresh(interval, interval, interval, integer, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 9. The clock: pg_cron → pg_net → app (only when something is due)
--
-- The intervals mirror lib/scheduler (stale lock 10 min, renewal window
-- 10 days, token at least 24 h old, renewal retried every 6 h).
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

select cron.schedule('autopilot-scheduler', '* * * * *', $$select private.invoke_scheduler()$$);
select cron.schedule('autopilot-cron-cleanup', '17 3 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
