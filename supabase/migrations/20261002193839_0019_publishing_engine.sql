-- =============================================================================
-- 0019 — Publishing Engine: social_accounts, social_account_tokens, publications
--
-- First real publishing integration (Instagram, Instagram API with Instagram
-- Login). Manual only in this stage: a user decides to publish, the backend
-- publishes. No scheduler, no background token refresh.
--
-- Who writes what:
--  * every write to these three tables is made by the backend (service role,
--    server-side only), after the route checked the session, the current
--    organization and the role (owner/admin) as the user. Users (authenticated)
--    only READ social_accounts and publications of their organizations, and
--    never see social_account_tokens at all (no grant, RLS without policies);
--  * tokens are stored encrypted by the app (AES-256-GCM, key in
--    SOCIAL_TOKEN_ENCRYPTION_KEY, which the database never sees).
--
-- Rules the database enforces for every writer, the backend included:
--  * a publication can only start (insert, or move to pending/publishing) when
--    the content is approved, its creative is the CURRENT one and approved, the
--    social account is connected (not expired), all of the same organization,
--    and the format is supported (feed post / story, single image);
--  * one live publication per content and platform (unique partial index):
--    a double click or a concurrent request cannot publish twice;
--  * a published publication is final (no further change);
--  * content with a published publication cannot be reopened for review (it is
--    therefore never deleted by a user either: approved content is not
--    deletable, 0017).
--
-- content_items.status is not changed by publishing: the publication row is
-- the record of what went out.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. social_accounts — one connected account per organization and platform
-- -----------------------------------------------------------------------------
create table public.social_accounts (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  platform             text not null check (platform in ('instagram')),
  -- Instagram professional account id (IG_ID, "user_id" of /me).
  external_account_id  text not null check (external_account_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- Instagram username (without "@").
  account_name         text not null check (char_length(account_name) between 1 and 60),
  account_type         text check (char_length(account_type) between 1 and 40),
  status               text not null default 'connected'
                       check (status in ('connected', 'needs_reauth', 'disconnected')),
  permissions          text[] not null default '{}' check (cardinality(permissions) <= 20),
  connected_at         timestamptz not null default now(),
  connected_by         uuid references public.profiles (id) on delete set null,
  -- When the stored token stops working (a reconnection is needed after it).
  expires_at           timestamptz,
  last_verified_at     timestamptz,
  -- Short code + our own message (never a provider payload or a token).
  last_error_code      text check (last_error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  last_error_message   text check (char_length(last_error_message) <= 300),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  unique (organization_id, platform),
  unique (id, organization_id)
);

comment on table public.social_accounts is
  'Social network accounts connected by an organization (status only, no secrets). Written by the backend (service_role) after an owner/admin check; members read.';

create index social_accounts_connected_by_idx on public.social_accounts (connected_by);

create trigger social_accounts_set_updated_at
  before update on public.social_accounts
  for each row execute function private.set_updated_at();

revoke all on public.social_accounts from anon, authenticated;
grant all on public.social_accounts to service_role;
grant select on public.social_accounts to authenticated;

alter table public.social_accounts enable row level security;

create policy "Members can view social accounts"
  on public.social_accounts for select
  to authenticated
  using (private.is_org_member(organization_id));

-- No insert/update/delete policies: connecting, verifying and disconnecting
-- are backend writes after the owner/admin check.

-- -----------------------------------------------------------------------------
-- 2. social_account_tokens — encrypted tokens, backend only
-- -----------------------------------------------------------------------------
create table public.social_account_tokens (
  social_account_id  uuid primary key,
  organization_id    uuid not null,
  -- AES-256-GCM, base64; the additional data binds the ciphertext to this
  -- account and organization (a copied ciphertext does not decrypt elsewhere).
  ciphertext         text not null check (ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$' and char_length(ciphertext) <= 8192),
  iv                 text not null check (iv ~ '^[A-Za-z0-9+/]+={0,2}$' and char_length(iv) <= 64),
  auth_tag           text not null check (auth_tag ~ '^[A-Za-z0-9+/]+={0,2}$' and char_length(auth_tag) <= 64),
  key_version        smallint not null default 1 check (key_version > 0),
  -- When the token was issued (Instagram refreshes only tokens at least 24 h old).
  issued_at          timestamptz not null default now(),
  expires_at         timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  foreign key (social_account_id, organization_id)
    references public.social_accounts (id, organization_id)
    on delete cascade
);

comment on table public.social_account_tokens is
  'Encrypted access tokens of social accounts. Backend (service_role) only: no grant and no policy for users.';

create index social_account_tokens_org_idx on public.social_account_tokens (organization_id);

create trigger social_account_tokens_set_updated_at
  before update on public.social_account_tokens
  for each row execute function private.set_updated_at();

revoke all on public.social_account_tokens from anon, authenticated;
grant all on public.social_account_tokens to service_role;

-- RLS on and NO policy: even a future grant mistake would show nothing to users.
alter table public.social_account_tokens enable row level security;

-- -----------------------------------------------------------------------------
-- 3. publications — one row per content and platform (retries reuse it)
-- -----------------------------------------------------------------------------
create table public.publications (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  content_id           uuid not null,
  creative_id          uuid not null,
  social_account_id    uuid not null,
  platform             text not null check (platform in ('instagram')),
  -- What is published: a single image in the feed or as a story.
  format               text not null check (format in ('feed_image', 'story_image')),
  status               text not null default 'pending'
                       check (status in ('pending', 'publishing', 'published', 'failed', 'cancelled')),
  -- The future scheduler (Etapa 3). Manual publications leave it null.
  scheduled_for        timestamptz,
  started_at           timestamptz,
  completed_at         timestamptz,
  -- Media container of the platform. Saved BEFORE the final publish call, so a
  -- retry checks it first and never publishes the same content twice.
  container_id         text check (container_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  media_id             text check (media_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  permalink            text check (permalink ~ '^https://(www\.)?instagram\.com/' and char_length(permalink) <= 500),
  -- The account as it was when published (history survives a reconnection).
  account_name         text check (char_length(account_name) between 1 and 60),
  external_account_id  text check (external_account_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  attempts             integer not null default 0 check (attempts between 0 and 1000),
  last_error_code      text check (last_error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  last_error_message   text check (char_length(last_error_message) <= 300),
  -- While publishing: when the current attempt took the row (a stale lock can be taken over).
  locked_at            timestamptz,
  requested_by         uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  unique (id, organization_id),
  foreign key (content_id, organization_id)
    references public.content_items (id, organization_id)
    on delete cascade,
  -- No action (checked at the end of the statement): a creative or an account
  -- with publications is never removed on its own, but deleting the content or
  -- the organization still removes everything together.
  foreign key (creative_id, organization_id)
    references public.content_creatives (id, organization_id),
  foreign key (social_account_id, organization_id)
    references public.social_accounts (id, organization_id),

  constraint publications_published_shape check (
    -- media_id can be missing only when a retry found the container already
    -- published but the platform did not return the media (never published twice).
    status <> 'published' or (completed_at is not null and (media_id is not null or container_id is not null))
  ),
  constraint publications_failed_shape check (status <> 'failed' or last_error_code is not null),
  constraint publications_publishing_shape check (status <> 'publishing' or (locked_at is not null and started_at is not null))
);

comment on table public.publications is
  'Publications of approved content to a social account. Written by the backend (service_role); members read. One live row per content and platform.';

-- Duplicate publication is impossible: one live (not cancelled) row per content and platform.
create unique index publications_one_live_idx
  on public.publications (content_id, platform) where status <> 'cancelled';
create index publications_content_idx on public.publications (content_id, organization_id);
create index publications_org_created_idx on public.publications (organization_id, created_at desc);
create index publications_creative_idx on public.publications (creative_id, organization_id);
create index publications_account_idx on public.publications (social_account_id, organization_id);
create index publications_requested_by_idx on public.publications (requested_by);

create trigger publications_set_updated_at
  before update on public.publications
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Publication rules (every writer: the backend is the only one)
-- -----------------------------------------------------------------------------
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
    if old.status = 'cancelled' and new.status is distinct from old.status then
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
         (old.status = 'pending' and new.status in ('publishing', 'cancelled'))
      or (old.status = 'publishing' and new.status in ('published', 'failed', 'cancelled'))
      or (old.status = 'failed' and new.status in ('publishing', 'pending', 'cancelled'))
    ) then
      raise exception 'Invalid publication status change'
        using errcode = '23514', hint = 'publication_invalid_status_change';
    end if;
  end if;

  -- Starting (or restarting) an attempt: everything must be ready, now.
  if new.status in ('pending', 'publishing')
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

revoke all on function private.enforce_publication_rules() from public;

create trigger publications_enforce_rules
  before insert or update on public.publications
  for each row execute function private.enforce_publication_rules();

-- -----------------------------------------------------------------------------
-- 5. Atomic reservation (backend only)
--
-- Takes the publication of (content, platform) for one attempt, in ONE
-- statement: creates it, or restarts a failed one, or takes over an attempt
-- whose lock is older than p_stale_after (a crashed worker). Returns no row
-- when another attempt is running or the content is already published: the
-- caller reads the existing row to explain why.
-- A retry keeps the saved container when the creative and the account are the
-- same, so the worker checks it before creating anything.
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
    status, started_at, locked_at, attempts, requested_by
  )
  values (
    p_organization_id, p_content_id, p_creative_id, p_social_account_id, p_platform, p_format,
    'publishing', now(), now(), 1, p_requested_by
  )
  on conflict (content_id, platform) where status <> 'cancelled'
  do update set
    status            = 'publishing',
    creative_id       = case when p.status = 'failed' then excluded.creative_id else p.creative_id end,
    social_account_id = case when p.status = 'failed' then excluded.social_account_id else p.social_account_id end,
    format            = case when p.status = 'failed' then excluded.format else p.format end,
    container_id      = case
                          when p.status = 'failed'
                           and (p.creative_id <> excluded.creative_id or p.social_account_id <> excluded.social_account_id)
                            then null
                          else p.container_id
                        end,
    started_at        = now(),
    locked_at         = now(),
    attempts          = p.attempts + 1,
    requested_by      = excluded.requested_by,
    last_error_code   = null,
    last_error_message = null
  where p.organization_id = excluded.organization_id
    and (p.status = 'failed'
         or (p.status in ('pending', 'publishing') and p.locked_at is not null and p.locked_at < now() - p_stale_after)
         or (p.status = 'pending' and p.locked_at is null))
  returning p.*;
$$;

revoke all on function public.reserve_publication(uuid, uuid, uuid, uuid, text, text, uuid, interval) from public, anon, authenticated;
grant execute on function public.reserve_publication(uuid, uuid, uuid, uuid, text, text, uuid, interval) to service_role;

-- -----------------------------------------------------------------------------
-- 6. Privileges: members read; the backend writes
-- -----------------------------------------------------------------------------
revoke all on public.publications from anon, authenticated;
grant all on public.publications to service_role;
grant select on public.publications to authenticated;

alter table public.publications enable row level security;

create policy "Members can view publications"
  on public.publications for select
  to authenticated
  using (private.is_org_member(organization_id));

-- -----------------------------------------------------------------------------
-- 7. Published content is not reopened for review
--
-- The publication is the definitive record of what went out: once one is
-- published, its content stays approved (it cannot go back to a working
-- state). Combined with 0017 (approved content is not deletable), a user can
-- no longer delete it either. Organization deletion still cascades.
-- -----------------------------------------------------------------------------
create or replace function private.prevent_published_content_reopen()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status in ('approved', 'scheduled', 'published')
     and new.status not in ('approved', 'scheduled', 'published')
     and exists (
       select 1 from public.publications p
        where p.content_id = old.id and p.status = 'published'
     ) then
    raise exception 'Published content cannot be reopened for review'
      using errcode = '23514', hint = 'content_published_not_reopenable';
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_published_content_reopen() from public;

create trigger content_items_prevent_published_reopen
  before update of status on public.content_items
  for each row execute function private.prevent_published_content_reopen();
