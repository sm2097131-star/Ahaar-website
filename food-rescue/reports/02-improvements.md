# Improvements in this pass

The previous version worked end to end. This pass looked for what would fail under bad input, hostile callers, a bad day for the disk, or growth, and fixed what it found. Each row says how the problem was found, because that decides how much to trust the claim: **reproduced** means the failure was triggered against the old code, **measured** means a benchmark showed it, **code review** means it was found by reading and is argued from the code rather than demonstrated.

## Bugs fixed

| # | Problem | Found by | Fix | Proved by |
|---|---|---|---|---|
| B1 | A request with a malformed percent-escape in any cookie (for example `ahaar_sid=%E0%A4%A`) made every API call return 500, because the cookie parser threw | Reproduced (HTTP 500) | Cookie values that cannot be decoded are used as-is; the request proceeds as signed out | `malformed input is a 400 or ignored, never a 500` |
| B2 | A malformed percent-escape in a URL path parameter, or an unparseable request URL, raised an uncaught error and returned 500 | Code review | Both now return 400 `BAD_PATH` or `BAD_URL` | same test |
| B3 | The public `/api/health` answered with the revision and the number of listings | Reproduced | Health returns only `ok`, `mode` and `uptimeSec`, and now checks the database (503 if it fails). Counts moved to ops-only `/api/admin/metrics` | `health is minimal and public; metrics are for ops only` |
| B4 | If the stored state was unreadable, or its version or mode did not match, the server silently deleted the state and the audit mirror and started empty | Code review | The database is copied to the backup folder first. Live mode then refuses to start (with the copy named); demo mode starts fresh | `damaged stored state: demo restarts fresh after copying the database, live refuses to start` |
| B5 | A refused start-up left the SQLite file open and locked | Found while testing B4 | The store is closed before the error propagates | same test (the temp folder can be removed afterwards) |


## Security

| # | Problem | Found by | Fix | Proved by |
|---|---|---|---|---|
| S1 | Behind a proxy the client address was the left-most `X-Forwarded-For` entry, which the caller writes, so rate limits could be dodged by sending a new fake address each time | Code review | The address is the Nth entry from the right (`AHAAR_PROXY_HOPS`, default 1), the one the proxy itself appended | `behind a proxy the client IP is the entry the proxy appended…` |
| S2 | A single per-address limit of 2,400 requests a minute throttled one busy ops console, and would throttle a clinic or office whose users share one public address | Measured: the benchmark itself was refused once it passed about 2,400 requests in a minute | Per-account limit (900/min) plus a looser per-address cap (6,000/min); sign-in, sign-out and health are exempt from the account limit so a throttled person can still sign out | `request ceilings are per account first…` |
| S3 | 429 responses always said `Retry-After: 60` | Code review | The real remaining wait is returned in the header and as `retryAfterSec` | `rate limits give an accurate Retry-After` |
| S4 | Only `Origin` guarded against cross-site posts | Design review | `Sec-Fetch-Site: cross-site` is refused as well (browsers send it and page script cannot forge it) | `cross-site browser requests are refused by Sec-Fetch-Site` |
| S5 | Request bodies could carry `__proto__`, `constructor` or `prototype` keys and arbitrary nesting into the engine | Code review | Those keys are dropped while parsing; nesting beyond 24 levels is a 400 | `reserved keys are dropped and absurd nesting is refused` |
| S6 | Anyone could send a 2 MB body to the sign-in endpoint | Code review | 16 KB limit for `/auth/*` (declared length is checked before reading) | `sign-in bodies are capped at 16 KB…` |
| S7 | The only password rule was a length of 8 | Code review | Common passwords, repeated characters, and passwords built from the account's own email or name are refused (the same module serves the in-browser backend) | `password policy…`, `policy applies to sign-up and password change over HTTP` |
| S8 | scrypt cost was N=2^14 and could not be raised without breaking old logins | Code review | N=2^15 by default (`AHAAR_SCRYPT_N`); every hash stores its own cost; older hashes verify and are upgraded at the next sign-in; hostile or damaged parameters in a stored hash are rejected before any memory is allocated | `old password hashes still work and are upgraded at the next sign-in` |
| S9 | An account could hold unlimited live sessions | Code review | At most 10; a new sign-in retires the oldest | `at most 10 live sessions per person` |
| S10 | The `Secure` cookie flag depended on remembering to set an environment variable | Code review | Also set automatically when a trusted proxy reports `X-Forwarded-Proto: https`; HSTS is sent on HTTPS; `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` added | `the session cookie gets Secure automatically…`, `every response carries a request id…` |
| S11 | Slow or stalled clients could hold connections open indefinitely | Code review | Header timeout 15 s, request timeout 30 s, keep-alive 5 s | Configuration (not separately tested) |
| S12 | A forgotten ops password in live mode meant editing the database by hand: there is no email or SMS to reset it | Design review | `scripts/admin.mjs`: list accounts, reset a password (signs the person out everywhere), disable, enable | `operator recovery tool…` |


## Reliability and data safety

| # | Change | Detail | Proved by |
|---|---|---|---|
| R1 | Backups | `VACUUM INTO` writes one consistent file (users, sessions, state, audit mirror). On a timer in live mode (default hourly, newest 24 kept), on demand through `POST /api/admin/backup`, and automatically before the server replaces state it cannot read. File names are returned to ops, never server paths. Restoring is a file copy (see the runbook). | `ops can take a backup; it opens as a database, and only the newest are kept` |
| R2 | Audit export | `GET /api/admin/audit/export` returns every entry from the append-only table with both chains verified and a count of in-memory entries that differ from the table. A tampered entry keeps its old hash, so the comparison is on content, not on the hash. | `audit export is evidence…` |
| R3 | Start-up warnings | A public listener without HTTPS settings, demo mode on a public interface, live mode with backups off, and a trusted-proxy setting on a loopback-only server are each reported at start. | `config warnings name the risky ways of running the server` |


## Performance

| # | Change | Measured effect |
|---|---|---|
| P1 | Audit chain verification is incremental: after the last good check only new entries are hashed, with a full re-check at least every minute, after any tamper toggle, and on `POST /ops/audit/verify` | A check after one new entry cost 469 ms at 72,018 entries before, and costs 0.03 ms now (a full check still costs 2,922 ms at that size, and runs only on the schedule above). It ran on the event loop each time an ops console polled after any audit change |
| P2 | The gap between saves stretches when a save is slow (never more than about 4% of loop time) | Saving the whole state took 207 ms at 45 MB; the gap now widens automatically instead of stalling every request that often |
| P3 | Text assets are gzip-compressed once per version and served from memory with separate validators for each encoding | Front end 434 KB raw, 143 KB gzipped (67% smaller) |


## Observability

* **Request ids.** Every response has `X-Request-Id`; a 500 shows the id to the user, and the same id is in the server log, so one report finds one log line.
* **Metrics.** `GET /api/admin/metrics` (ops): requests and latency per route (p50, p95, p99), status classes, counters (sign-ins, failures, rate-limit hits, re-hashes, backups, tick failures), timers (tick, save, backup), state size, database and process figures. Route keys replace record ids with `:id` and are capped at 300, so probing random URLs cannot grow memory.
* **Access log.** `AHAAR_ACCESS_LOG=1` writes one JSON line per request. It is off by default because it contains addresses.

## Ready for real use

A second pass asked what stops a real organisation from running this for real people, and fixed it. Found by running a whole rescue in live mode (`tests/live.test.mjs`), which failed three times before it passed.

| # | Problem | Fix |
|---|---|---|
| L1 | In live mode the courier's photo step could not work with a real camera: the engine compared the typed temperature with a reading the demo camera had drawn into the picture, so any real photo counted as a mismatch | Live mode takes only photos from the in-app camera (`POST /api/photos`). The server stamps and hashes each one, keeps the bytes (deleted after 90 days), ignores what the phone claims about it, and the audit log records its id and hash. The demo camera and the gallery are refused. Ops can open any photo from the listing detail |
| L2 | Every registered courier was a volunteer, and cooked food must go with a paid or NGO courier, so a live site could not move cooked food at all | Ops chooses the courier type when approving (NGO team, paid fleet or volunteer) and can change it later |
| L3 | A new live site has no returnable containers, so every cooked listing was refused (`NO_CONTAINERS`) | Ops can issue containers to a donor (Setup). Until then the listing form defaults to the kitchen's own certified packaging |
| L4 | The organisation name printed on every record and the diversion partners could only be changed by calling the API | Ops Setup screen for both, a checklist on the Live page, and the last partner cannot be removed |
| L5 | The live admin password was used as given, however weak | The server refuses to start live with a password shorter than 12 characters or on the common list |
| L6 | The first screen was only a sign-in box; there were no privacy or terms pages and no account page | A public front page (how it works, who it is for, safety, questions), privacy and terms pages that name the operator, an account page with change password |
| L7 | Not installable, and no way to open on a phone without the browser chrome | Web app manifest, icons and a service worker (network first, the API is never cached) |
| L8 | Couriers had to copy addresses into a maps app | One-tap navigate buttons for the pickup and the hub |
| L9 | No deployment files, and the Render blueprint was the free demo only | Dockerfile, `.env.example`, a live `render.yaml` (`render-demo.yaml` for the free demo), Windows launchers, a CI workflow, and `docs/DEPLOY.md` |


## Security pass on the plan you shared

The production plan (PostgreSQL, Redis, queues, object storage, real notifications) was worked through. What could be built and tested on a machine without Docker, PostgreSQL or Redis was built; the rest is listed with what it needs in `docs/SCALING-PLAN.md`.

| # | Problem | Fix |
|---|---|---|
| X1 | The browser of the hub manager held the hub secret key, from which the rotating code and the receipt codes were derived | The key never leaves the server. The page fetches the rotating code from `GET /api/hub/qr` when the current one runs out |
| X2 | Handover and receipt codes were derived from stored secrets, so one leaked secret revealed every code | Both are random single-use codes from the platform random source, kept only in server state and shown only to the donor or the hub manager. Older assignments still verify |
| X3 | One stolen ops password could approve hubs, couriers and kitchens | Two-step sign-in (TOTP, RFC 6238 test vectors pass) is required before any ops change in live mode; secrets are sealed at rest; a code works once; `reset-totp` recovers a lost phone |
| X4 | Cross-site protection rested on SameSite, Origin and Sec-Fetch-Site alone | A per-session token on every change (`X-CSRF-Token`), sent automatically by the page |
| X5 | The audit head was not kept outside the server | It is sent daily to a URL (signed) and/or an append-only file, and the ops Audit tab checks every anchor against the log (matches, mismatch, missing, chain broken) |
| X6 | A double tap or a retried request was carried out twice | `Idempotency-Key`: the second request gets the first answer |
| X7 | Every open page asked the server for its state every second | One open stream (`GET /api/events`) says when the revision moved; polling is a slow safety net |


## Test count

The suite grew from 20 to 60 tests; the new file `tests/hardening.test.mjs` holds 25.

## Not changed on purpose

* The engine's rules and the screens: this pass is the server around them.
* The static in-browser backend still hashes passwords with a salted SHA-256 (it runs in the browser, where scrypt is not available without a dependency). That is acceptable only because that copy is a single-browser demo with no security boundary; do not put real people's accounts in it.
