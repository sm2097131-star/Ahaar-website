# Backend design

Ahaar is a hyperlocal surplus-food dispatch system. A donor lists food, dispatch finds a courier, the courier runs a mandatory five-step safety scan, a verified hub confirms receipt, and each step is written to a tamper-evident log. The backend is one Node.js process with no third-party packages: `node:http`, `node:sqlite` and `node:crypto` from the standard library. It owns the data, the clock and the dispatch loop; the browser is a thin client.

## Shape of the system

```
browser (js/views, js/store.js)            polls GET /api/state?rev=N every second, sends POST /api/<path>
        |
        v
server/http.js     request id, limits, origin checks, gzip, static allow-list
server/app.js      per-IP and per-account rate limits -> session -> route table
        |                          |
        | server routes            | everything else
        v                          v
 auth, state, admin,          js/api.js  (role + ownership checks)  ->  js/engine/*  (pure rules)
 sim (demo only)                   |
        |                          v
        +---------------->  server/runtime.js  (one authoritative JSON state, 1 s tick, rev counter)
                                   |
                                   v
                            server/db.js  SQLite (WAL): users, sessions, state snapshot, audit mirror, backups
```

The engine in `js/engine/`, `js/api.js` and `js/sim.js` is the same code the original browser-only prototype ran. The server imports it directly, so the safety rules exist once, are tested once, and run identically in the server, the browser tests and the static in-browser backend.

## Modules

6,201 lines across the files below.

| File | Lines | Responsibility |
|---|---|---|
| `server/index.js` | 22 | Process entry point: boot, graceful shutdown on SIGINT/SIGTERM, last-resort error handling |
| `server/config.js` | 70 | Every setting, from environment variables and command-line flags |
| `server/app.js` | 786 | HTTP routing, sign-in and sessions, role dispatch into the engine, ops endpoints, start-up |
| `server/auth.js` | 97 | scrypt password hashing with re-hash, session tokens and cookies, rate limiter |
| `server/db.js` | 305 | SQLite store: users, sessions, state snapshot, append-only audit mirror, backups |
| `server/http.js` | 131 | JSON in and out (gzip), security headers, body limits, origin checks, static files |
| `server/metrics.js` | 78 | Request counts, latency histograms, timers and gauges |
| `server/crypto.js` | 91 | Two-step sign-in codes (RFC 6238), sealing of secrets (AES-256-GCM), per-session CSRF tokens |
| `server/runtime.js` | 204 | The authoritative state, the one-second clock tick, saving, audit mirror, chain cache |
| `js/api.js` | 171 | Role-based route table with ownership checks (shared with the browser and the tests) |
| `js/scope.js` | 167 | What each role may see: per-role snapshots and secret scrubbing |
| `js/passwords.js` | 32 | Password policy (shared with the in-browser backend) |
| `js/engine/workflow.js` | 657 | Listing intake, the five-step safety gate, custody transfer, hub receipt, tickets, offline sync |
| `js/engine/dispatch.js` | 503 | Courier and hub matching, sequential offers, re-assignment, diversion |
| `js/engine/risk.js` | 227 | Rule-based food-safety triage: time, temperature, source, seal |
| `js/engine/audit.js` | 30 | Hash-chained audit log and its verification |
| `js/engine/accounts.js` | 203 | Self-registered donors, couriers and hubs, and the ops approval steps |
| `js/engine/records.js` | 79 | Regulatory records generated from the custody log (labels, Schedule II) |
| `js/engine/statemachine.js` | 85 | Listing and assignment state machines (illegal transitions throw) |
| `js/engine/reliability.js` | 58 | Explainable reliability scores for donors and couriers |
| `js/engine/vision.js` | 52 | Photo-quality triage (seal and label detection are a demo selector, not a vision model) |
| `js/sim.js` | 212 | Demo simulation: clock stepping, courier movement, autopilot actors, scenarios |
| `js/local-backend.js` | 397 | In-browser stand-in for the server, used when the site is hosted as static files |
| `js/ui/camera.js` | 79 | In-app camera capture and upload for live-mode evidence photos; viewer for ops |
| `js/views/landing.js` | 127 | The public front page: how a rescue works, who it is for, safety, questions |
| `js/views/legal.js` | 63 | Privacy notice and terms of use (template text until the operator marks them reviewed) |
| `js/views/account.js` | 91 | Account page: who you are, change password |
| `sw.js` | 24 | Service worker: lets the site install and open offline (network first, API never cached) |
| `scripts/admin.mjs` | 51 | Operator tool: list accounts, reset a forgotten password, disable or enable an account |
| `scripts/bench.mjs` | 203 | Load and growth benchmark |
| `scripts/report.mjs` | 906 | This report generator |


## Request lifecycle

1. **Arrival** (`server/app.js handle`). A request id is attached (a safe incoming `X-Request-Id` is kept, otherwise 8 random bytes). HSTS is added on HTTPS. Timing starts. Anything outside `/api/` goes to the static server.
2. **Gatekeeping** (`api`). Per-IP limiter, then the method must be GET, HEAD or POST. A POST must be `application/json`, must not be marked cross-site by `Sec-Fetch-Site`, and its `Origin`, when present, must match the host. The body is read with a size cap (16 KB for `/auth/*`, 2 MB otherwise); keys that can reach an object's prototype are dropped and nesting is limited.
3. **Identity.** The session cookie is hashed and looked up; expired sessions are deleted, disabled accounts and accounts whose person or hub no longer exists are refused. Sessions slide forward when they are older than ten minutes. A per-account limiter applies (900 requests a minute by default).
4. **Routing.** Server routes (sign-in, state, GPS, ops admin, demo simulation) are matched first. Anything else is handed to the engine as `METHOD /path` with the person's role and actor id. The engine checks the role and that the record belongs to the caller, runs the workflow, and returns `{status, data}` or `{status, error}`.
5. **Mutation.** Any state-changing call bumps the revision counter, copies new audit entries into the append-only table at once, and returns a fresh snapshot scoped to the caller, so the screen updates without a second request.
6. **Reply.** JSON, `Cache-Control: no-store`, security headers, gzip above 1 KB. On close the request is counted and timed; with `AHAAR_ACCESS_LOG=1` one JSON log line is written.

## State and clock

* **One authoritative state.** A single JSON object holds donors, couriers, hubs, listings, assignments, containers, tickets, the ledger and the audit log. Every API call and every tick mutates it synchronously on the event loop, so there are no races to reason about. The cost is one process (see the roadmap).
* **Revision counter.** `rev` increases on every change. The browser sends the revision it has; if nothing changed the server answers with a tiny `unchanged` body (a few hundred bytes) instead of a snapshot.
* **Tick.** Once a second the server advances the clock and runs the simulation or dispatch step. In demo mode the clock is simulated and can be sped up (1x to 300x); it drops to real time while a person is driving a courier or hub screen. In live mode the clock is wall time; after an outage longer than ten minutes it jumps instead of replaying the gap second by second.
* **Role-scoped snapshots** (`js/scope.js`). The browser never receives the whole state. A donor gets their own listings, the couriers on them and the hubs' public cards; a courier gets their own jobs and the donors' public cards; a hub gets deliveries addressed to it; ops gets everything except secrets. Donor and hub keys, OTP commitments and password hashes never leave the server. The donor's handover OTP is computed on the server and sent only to that donor, only while the courier is at the door.

## Persistence

| Table | Purpose | Written |
|---|---|---|
| `users` | Accounts: email (unique, case-insensitive), scrypt hash, role, the person or hub it controls, demo and disabled flags | On sign-up, password change, ops action |
| `sessions` | SHA-256 of each session token, expiry, last use, address and browser (at most 10 per account) | On sign-in; slid every 10 minutes of use |
| `state_snapshots` | One row: the engine state as JSON plus its revision | About every 5 s when something changed (the gap stretches if saving gets slow), and on shutdown |
| `audit_log` | Insert-only mirror of every audit entry, copied the moment it is written | Immediately, before any request can edit memory |
| `photos` | Evidence photos from the in-app camera: JPEG bytes, SHA-256, who took it, server time (the engine keeps only the id and hash) | When a courier or hub takes a photo; deleted after 90 days |
| `anchors` | Copies of the audit chain head (entry number and hash) sent outside the server, and whether they were delivered | Daily in live mode, or when ops presses Anchor now |
| `idempotency` | The answer to each change that carried an Idempotency-Key, so a repeat is answered, not redone | After each such change; deleted after a day |
| `app_meta` | The key the server uses itself when AHAAR_SECRET_KEY is not set | On first start |


SQLite runs in WAL mode with `synchronous=NORMAL`. If the audit chain in the loaded snapshot fails verification (a crash during the tamper demo, or a damaged snapshot) the server restores the entries from the mirror, which is treated as the record of truth. Backups use `VACUUM INTO` to write one self-contained database file.

Schema as created by the code:

```sql
CREATE TABLE anchors (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  seq       INTEGER NOT NULL,
  hash      TEXT    NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0,
  note      TEXT
);

CREATE TABLE app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE audit_log (
  seq        INTEGER PRIMARY KEY,
  ts         INTEGER NOT NULL,
  type       TEXT    NOT NULL,
  listing_id TEXT,
  hash       TEXT    NOT NULL,
  prev_hash  TEXT    NOT NULL,
  json       TEXT    NOT NULL
);

CREATE TABLE idempotency (
  user_id    INTEGER NOT NULL,
  key        TEXT    NOT NULL,
  route      TEXT    NOT NULL,
  status     INTEGER NOT NULL,
  body       TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE photos (
  id         TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  kind       TEXT    NOT NULL,
  mime       TEXT    NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  bytes      BLOB    NOT NULL
);

CREATE TABLE sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ip           TEXT,
  ua           TEXT
);

CREATE TABLE state_snapshots (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  json     TEXT    NOT NULL,
  rev      INTEGER NOT NULL,
  saved_at INTEGER NOT NULL
);

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT    NOT NULL,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('donor','courier','hub','ops')),
  actor_id      TEXT    NOT NULL,
  demo          INTEGER NOT NULL DEFAULT 0,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_step INTEGER NOT NULL DEFAULT 0);

CREATE INDEX audit_listing ON audit_log (listing_id);

CREATE INDEX photos_created ON photos (created_at);

CREATE INDEX sessions_user ON sessions (user_id);

CREATE UNIQUE INDEX users_actor ON users (role, actor_id);
```

## Accounts and approvals

* Sign-in is email and password. Passwords are hashed with scrypt (the cost parameters travel inside each hash, so the cost can rise without locking anyone out). Sessions are 256-bit random tokens in an `HttpOnly`, `SameSite=Lax` cookie; only the SHA-256 of the token is stored.
* **Donors** start at Tier 2 (factory-sealed packaged food). Ops checks the FSSAI licence and promotes a licensed kitchen to Tier 1, which unlocks saved menus and 30-second listing.
* **Couriers** start unapproved; ops approves after the hygiene module, and no offers are sent before that.
* **Hubs** start closed and unverified; ops verifies the registrations and a site visit, and the server refuses to open an unverified hub.
* Ops can disable any account, which deletes its sessions at once.

## The safety audit log

Every state change writes an entry whose hash covers the previous entry's hash and its own content (SHA-256). Editing or deleting any past entry breaks every later hash. Three layers watch it: the chain itself (checked incrementally on each change and in full at least once a minute), the insert-only database table (an in-memory edit never reaches it), and the export at `GET /api/admin/audit/export`, which verifies the table's chain and counts how many in-memory entries differ from it. The demo's "tamper" button edits one entry in memory to show the chain break at that entry; it is available only in demo mode.

## Offline couriers and phone GPS

A courier's safety steps captured without a connection wait in the phone's storage and are sent in order when the connection returns; the server verifies each at sync time (the donor OTP cannot be checked offline because the server never sends it to the courier). With "Use this phone's GPS" a courier's position is posted to `/api/courier/location` (at most 40 a minute) and replaces the simulated movement; arrival at the pickup and the hub is judged by geofence on the server.

## Two ways to host it

* **Node host** (Render, Railway, Fly.io, a VPS): runs `server/index.js`. This is the real backend: shared state for everyone, accounts in SQLite, a server-side clock.
* **Static host** (Vercel, Netlify, GitHub Pages): serves the folder as plain files. With no `/api` present the page loads `js/local-backend.js`, a copy of the same server logic that runs inside the visitor's browser with its data in local storage. It is a per-browser demo: nothing is shared, nothing is sent to a server, and because the person controls their own browser it is **not** a security boundary. The page picks automatically by probing `/api/health`.
