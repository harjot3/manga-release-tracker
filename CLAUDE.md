# Manga Release Tracker / Aggregator

## What this is
A backend service that polls multiple manga sources (e.g. MangaDex API) on a
schedule, deduplicates new chapter releases across sources, stores them, and
notifies subscribed users when a chapter they follow drops.

## Tech stack
- **Language:** TypeScript / Node.js
- **Backend/DB:** Supabase (Postgres + Auth + Row Level Security)
- **Deployment:** Vercel (serverless functions)
- **Scheduling:** Vercel Cron Jobs (via `vercel.json`) triggering polling
  endpoints — no Redis/BullMQ, since Vercel functions are stateless and
  short-lived. The "queue" is a Postgres table (`notification_queue`) that a
  separate cron-triggered function drains, which preserves the
  poll/notify decoupling without needing an external queue service.
- **Notification delivery:** start with email (Resend or similar); web push
  is a stretch goal once the core pipeline works.

> If a future session decides to swap in Upstash Redis + a real queue
> library, update this file's "Scheduling" section — don't let the code and
> this doc drift apart.

## Folder structure
```
manga-tracker/
├── api/                        # Vercel serverless functions (entry points)
│   ├── poll.ts                 # cron target: triggers source polling
│   ├── dispatch-notifications.ts # cron target: drains notification_queue
│   └── subscriptions.ts        # user-facing CRUD for series subscriptions
├── src/
│   ├── sources/                # one adapter per manga source
│   │   ├── types.ts            # shared SourceAdapter interface
│   │   └── mangadex.ts
│   ├── dedupe/                 # cross-source chapter matching logic
│   ├── notify/                 # notification formatting + delivery
│   ├── db/                     # Supabase client, query helpers, types
│   └── lib/                    # backoff/retry, logging, shared utils
├── supabase/
│   └── migrations/             # SQL migration files
├── tests/
├── vercel.json                 # cron schedule config
└── .env.example
```

## Core design decisions (explain these in interviews — don't skip them)

1. **Source adapter pattern.** Every source implements the same
   `SourceAdapter` interface (`fetchLatestChapters()`, `normalizeChapter()`).
   Adding a new source later should never require touching polling or
   notification code.

2. **Decoupled polling and notification delivery.** `poll.ts` only writes new
   chapters to Postgres and enqueues rows in `notification_queue`.
   `dispatch-notifications.ts` runs on its own cron schedule and only reads
   from that queue. A slow/failing email provider never blocks or delays
   chapter polling.

3. **Idempotent dedup.** Two sources can report the same chapter with
   different titles/timestamps. Dedup matches on `series_id` + normalized
   chapter number, not raw title strings, so we never double-notify a user.

4. **Rate-limit-aware fetching.** Source adapter calls wrap external API
   requests with exponential backoff + jitter to avoid getting rate-limited
   or banned by upstream sources.

5. **Real relational schema**, not a JSON blob — `series`, `chapters`,
   `sources`, `user_subscriptions`, `notification_queue` as proper tables
   with foreign keys.

## Database schema (draft — refine via Supabase migrations)
- `series` — id, canonical title, source-agnostic
- `sources` — id, name, base_url
- `chapters` — id, series_id, source_id, chapter_number, released_at,
  raw_title
- `user_subscriptions` — user_id, series_id
- `notification_queue` — id, user_id, chapter_id, status
  (`pending`/`sent`/`failed`), attempts, created_at

## Coding conventions
- Strict TypeScript (`strict: true` in tsconfig). No `any` without a comment
  explaining why.
- Every `src/sources/*` adapter and `src/dedupe/*` function gets unit tests —
  these are the parts that matter most for the resume story, so they should
  be the most tested.
- Keep `api/*.ts` files thin — they should call into `src/` services, not
  contain business logic themselves.

## Current status
Build order: DB schema/migrations → one source adapter (MangaDex) with tests →
dedupe service with tests → queue write/drain flow → subscription API →
notification delivery.

Done:
- DB schema/migrations — `supabase/migrations/20260829120000_initial_schema.sql`
  (all five tables, FKs, dedup constraints, RLS). `chapters` also carries
  `source_chapter_id` with a `unique (source_id, source_chapter_id)` index as
  the ingestion idempotency key (covers unnumbered releases).
- MangaDex adapter — `src/sources/mangadex.ts` + `src/sources/types.ts`
  (`SourceAdapter` interface), backed by `src/lib/backoff.ts` (exponential
  backoff + jitter) and `src/lib/http.ts`.
- Dedupe service — `src/dedupe/` (`DedupeService.resolve(batches)` → insert/skip
  plan). Key logic in `key.ts`: numbered chapters key on `series + number`,
  unnumbered on `source + source_chapter_id`. DB access via the injected
  `DedupeRepository` port (Supabase impl still TODO in `src/db/`).

Tests in `tests/`, run with `npm test` (Vitest) — 57 passing.

Next: queue write/drain flow (`api/poll.ts` + `api/dispatch-notifications.ts`),
which needs the `src/db/` Supabase implementations of the repository ports.
