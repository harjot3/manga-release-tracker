-- Initial schema for the manga release tracker.
--
-- Tables:
--   series              canonical, source-agnostic works
--   sources             upstream providers we poll (e.g. MangaDex)
--   chapters            deduplicated chapter releases; one row per (series, chapter_number)
--   user_subscriptions  which auth user follows which series
--   notification_queue  the Postgres-backed "queue" drained by the
--                       dispatch-notifications cron function
--
-- Conventions:
--   * uuid primary keys via gen_random_uuid() (core in PG13+, Supabase is PG15)
--   * timestamptz everywhere, defaulting to now()
--   * updated_at is maintained by the set_updated_at() trigger
--   * RLS is on for every table; the serverless polling/dispatch functions use
--     the service-role key and bypass it. Only user-facing reads/writes of a
--     user's own rows are exposed via policies.

-- ---------------------------------------------------------------------------
-- updated_at trigger helper
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- series
-- ---------------------------------------------------------------------------
create table public.series (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  normalized_title text not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

comment on column public.series.title is
  'Canonical, human-readable title shown to users.';
comment on column public.series.normalized_title is
  'Lowercased / punctuation-stripped title used to match the same work across sources.';

create unique index series_normalized_title_key
  on public.series (normalized_title);

create trigger series_set_updated_at
  before update on public.series
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- sources
-- ---------------------------------------------------------------------------
create table public.sources (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  base_url   text not null,
  enabled    boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on column public.sources.enabled is
  'When false, poll.ts skips this source without deleting its historical chapters.';

create unique index sources_name_key on public.sources (name);

create trigger sources_set_updated_at
  before update on public.sources
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- chapters
-- ---------------------------------------------------------------------------
-- Primary dedup key is (series_id, chapter_number): two sources reporting the
-- same numbered chapter collapse to one row. source_id records which source we
-- first ingested it from; raw_title keeps that source's original string.
-- source_chapter_id is the source's own stable id for the chapter and gives the
-- ingestion pipeline an idempotency key that also covers unnumbered releases.
create table public.chapters (
  id                uuid primary key default gen_random_uuid(),
  series_id         uuid not null references public.series (id) on delete cascade,
  source_id         uuid not null references public.sources (id) on delete restrict,
  source_chapter_id text not null,
  chapter_number    numeric,
  raw_title         text,
  released_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

comment on column public.chapters.chapter_number is
  'Normalized numeric chapter number used for cross-source dedup. Null for '
  'unnumbered releases (oneshots, specials), which dedup on source_chapter_id only.';
comment on column public.chapters.source_chapter_id is
  'The originating source''s own identifier for this chapter. Unique per source.';
comment on column public.chapters.raw_title is
  'The originating source''s unmodified chapter title.';

-- Cross-source dedup constraint. Postgres treats NULL chapter_number values as
-- distinct, so unnumbered chapters are allowed to coexist here and are instead
-- kept unique by chapters_source_chapter_key below.
create unique index chapters_series_chapter_number_key
  on public.chapters (series_id, chapter_number);

-- Ingestion idempotency: the same source never lands the same chapter twice,
-- numbered or not.
create unique index chapters_source_chapter_key
  on public.chapters (source_id, source_chapter_id);

-- FK lookup + "how many chapters per source" reporting.
create index chapters_source_id_idx on public.chapters (source_id);

-- poll.ts asks "what chapters were ingested since my last run" to decide what
-- to enqueue.
create index chapters_created_at_idx on public.chapters (created_at);

create trigger chapters_set_updated_at
  before update on public.chapters
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- user_subscriptions
-- ---------------------------------------------------------------------------
create table public.user_subscriptions (
  user_id    uuid not null references auth.users (id) on delete cascade,
  series_id  uuid not null references public.series (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, series_id)
);

-- "Who follows series X" — the fan-out step when a new chapter lands.
create index user_subscriptions_series_id_idx
  on public.user_subscriptions (series_id);

-- ---------------------------------------------------------------------------
-- notification_queue
-- ---------------------------------------------------------------------------
create table public.notification_queue (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  chapter_id uuid not null references public.chapters (id) on delete cascade,
  status     text not null default 'pending'
             check (status in ('pending', 'sent', 'failed')),
  attempts   integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at    timestamptz
);

-- Idempotent enqueue: a given user is never queued twice for the same chapter,
-- so a re-poll that re-sees a chapter can't double-notify.
create unique index notification_queue_user_chapter_key
  on public.notification_queue (user_id, chapter_id);

-- dispatch-notifications.ts drains oldest-first over just the pending rows.
create index notification_queue_pending_idx
  on public.notification_queue (created_at)
  where status = 'pending';

create trigger notification_queue_set_updated_at
  before update on public.notification_queue
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.series             enable row level security;
alter table public.sources            enable row level security;
alter table public.chapters           enable row level security;
alter table public.user_subscriptions enable row level security;
alter table public.notification_queue enable row level security;

-- Catalog data: world-readable, write only via service role (no write policies).
create policy "series are readable by everyone"
  on public.series for select
  using (true);

create policy "sources are readable by everyone"
  on public.sources for select
  using (true);

create policy "chapters are readable by everyone"
  on public.chapters for select
  using (true);

-- Subscriptions: a user sees and manages only their own rows.
create policy "read own subscriptions"
  on public.user_subscriptions for select
  using (auth.uid() = user_id);

create policy "add own subscriptions"
  on public.user_subscriptions for insert
  with check (auth.uid() = user_id);

create policy "remove own subscriptions"
  on public.user_subscriptions for delete
  using (auth.uid() = user_id);

-- Notification queue: a user may read their own notification history.
-- All writes happen from the dispatch function via the service role.
create policy "read own notifications"
  on public.notification_queue for select
  using (auth.uid() = user_id);
