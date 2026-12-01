# Production architecture plan: what is done, what is not

The plan (stateless Node workers, PostgreSQL with PostGIS, Redis, object storage, queues, real notifications) was worked through phase by phase. This page says, item by item, what exists in the repository now and what does not, and why.

Two limits decided the split. First, the machine this was built on has no Docker, PostgreSQL or Redis, so nothing that needs them could be run, and code for them that has never run is not something to ship. Second, several items need an account or approval from someone else (an SMS provider, WhatsApp template approval, a cloud bucket, a maps key, a payments account). Everything that could be built and tested with the standard library is built and tested; the rest is listed with what it needs.

## Phase 0: separate the rules from the in-memory state

| Item | Status |
|---|---|
| Keep the pure rule modules unchanged (`risk.js`, `statemachine.js`, `reliability.js`, `records.js`) | Done: untouched |
| A repository interface between `js/api.js` and storage | **Not done.** The engine still mutates one state object. A repository layer is worth building together with the PostgreSQL adapter so it can be tested against a real database |
| Every write inside one database transaction | Not done (needs a database). Today each request is atomic because one process runs it start to finish without yielding |
| Keep an in-memory adapter so the engine tests still run | Already true: the 44 engine checks run against plain state |

## Phase 1: PostgreSQL and PostGIS schema

**Not started.** The table design in the plan is a sound target (per-city sharded audit chain, insert-only audit role, GiST indexes on locations, monthly partitions). It should be written and run on a machine with Docker so every statement is checked. Until then SQLite holds users, sessions, the state snapshot, the append-only audit mirror, photos, anchors and idempotency records, and the reports give measured limits (about 1,000 listings comfortable; archive finished work beyond roughly 4,000).

## Phase 2: concurrency, queues, live updates

| Item | Status |
|---|---|
| Accept-offer race (lock, compare-and-set, supersede siblings) | Safe today in a single process because the accept runs without yielding; it needs `SELECT … FOR UPDATE` once there is more than one process |
| `Idempotency-Key` on changes, replayed from storage | **Done** (SQLite table, 24 hours, in-flight requests share one answer, one key per account and request; the page sends a fresh key per change and a stable key for the offline sync) |
| Redis and BullMQ delayed jobs instead of the one-second tick | Not done. The tick loop still drives offer expiry, depart and arrival checks, decay and fallback |
| Sessions and rate limits in Redis | Not done. They are in SQLite and in memory, so the server must stay a single process |
| Live updates by Server-Sent Events | **Done** (`GET /api/events`: a hint that the revision moved, not data; at most five streams per account; sessions re-checked every 20 seconds; polling drops to a slow safety net while the stream is up and takes over when it is down). With several processes the hint would travel over Redis pub/sub |

## Phase 3: security and secrets

| Item | Status |
|---|---|
| Remove the hub key from the browser; compute the rotating code on the server | **Done.** No snapshot carries a hub key, not even the hub's own; the page fetches the code from `GET /api/hub/qr` when the current one runs out |
| Random single-use codes instead of codes derived from a secret | **Done** for the donor handover code and the hub receipt code (`crypto.getRandomValues`). One difference from the plan: the code is kept in server state rather than only as a hash, because the donor and the hub manager must be shown it again after a page reload. It is never sent to anyone else, and assignments made earlier still verify through the old derivation |
| Phone-OTP sign-in by SMS or WhatsApp | Not done: needs an SMS or WhatsApp provider and, in India, DLT template registration |
| Two-step sign-in (TOTP) for ops | **Done.** RFC 6238 (checked against its test vectors), secrets sealed with AES-256-GCM, a code works once, required before any ops change in live mode (`AHAAR_REQUIRE_OPS_2FA`), recovery with `scripts/admin.mjs reset-totp`. Set `AHAAR_SECRET_KEY` so the sealing key is not kept in the database |
| CSRF token on every change | **Done** (per-session token in `X-CSRF-Token`, alongside SameSite, Origin and Sec-Fetch-Site) |
| Daily external anchoring of the audit head | **Done** as a signed POST to any URL and/or an append-only file (`AHAAR_ANCHOR_URL`, `AHAAR_ANCHOR_SECRET`, `AHAAR_ANCHOR_DIR`), daily in live mode, with a check of every anchor against the log in the ops Audit tab. Pointing it at an S3 Object Lock bucket needs an AWS account and a small receiver; any receiver that keeps what it is sent works |

## Phase 4: media, trust, outside services

| Item | Status |
|---|---|
| Presigned uploads to S3 or R2, lifecycle rule for 90 days | Not done: needs a bucket. Photos are stored in SQLite with a server timestamp and SHA-256 and deleted after 90 days |
| Server-issued capture nonce shown before the photo | Not done: a nonce a person must hold up to the camera can only be checked by a human, so it adds friction without adding proof |
| Play Integrity, App Attest, mock-location checks | Not done: they need a native wrapper app, not a web page |
| Vision model for reading the thermometer (reject or flag only) | Not done: needs a model and a labelled set of thermometer photos |
| Offer notifications by web push, WhatsApp, SMS; password reset links by email | Not done: each needs an account (push keys, WhatsApp Business templates, DLT SMS, an email sender). This is the largest functional gap: couriers see offers only while the app is open |
| Road routing, paid-fleet adapters, UPI payouts | Not done: need a maps key, fleet partner agreements and a payments account |

## Phase 5: cutover and testing

| Item | Status |
|---|---|
| Docker Compose with Postgres, Redis, MinIO | Not done (no Docker on the build machine). A `Dockerfile` for the single-process server exists |
| Run the server, hardening and live tests against Postgres and Redis | Not done; the 60 tests run against SQLite |
| Browser end-to-end tests (Playwright) | Not done; the screens are exercised through the in-app browser by hand |
| Keep the static demo backend for Vercel | Done: untouched |
| Deploy behind an HTTPS load balancer with managed Postgres, Redis, S3 | Not done |

## Suggested order for what is left

1. On a machine with Docker: the PostgreSQL adapter and repository layer together (phases 0 and 1), with the existing tests run against it. This removes the one-process limit on state.
2. Notifications (web push first: no per-message cost), because offers that cannot reach a closed app limit how useful the service is.
3. Redis for sessions, limits and the job queue, then split the API from a worker.
4. Object storage for photos, then the outside integrations as accounts become available.
