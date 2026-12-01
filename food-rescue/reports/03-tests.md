# Test report

60 of 60 tests pass. Run them with `npm test` (about 24.2 s of test time).

| File | Covers | Tests | Passing |
|---|---|---|---|
| `tests/node-engine.test.mjs` | The 44+ engine checks (shared with the browser test page) plus hash parity and schema presence | 3 | 3 |
| `tests/server.test.mjs` | End-to-end over HTTP: sign-in, role-scoped state, a full rescue, sign-up and approvals, restart and recovery, live mode | 11 | 11 |
| `tests/local-backend.test.mjs` | The in-browser backend behaves like the server for what a visitor can do | 6 | 6 |
| `tests/hardening.test.mjs` | Malformed input, proxy and rate limits, password policy, sessions, metrics, backups, audit export, damaged data, operator tool | 25 | 25 |
| `tests/live.test.mjs` | A whole live-mode rescue (set-up, approvals, containers, camera photos, locked record), evidence photo rules, installable-app files, weak admin password | 7 | 7 |
| `tests/security.test.mjs` | Random codes, the hub key kept on the server, two-step sign-in for ops, CSRF tokens, outside anchoring, idempotent requests, live updates | 8 | 8 |


## Coverage

Measured with Node's built-in coverage over `server/` and `js/` while the six files above run. **92.8% of lines, 80.1% of branches, 86.6% of functions.**

| File | Lines % | Branches % | Functions % | Lines not run |
|---|---|---|---|---|
| `js/api.js` | 88.2 | 90.2 | 60.6 | 59-60 118-120 156-170 |
| `js/config.js` | 100.0 | 100.0 | 100.0 |  |
| `js/engine/accounts.js` | 98.0 | 62.2 | 100.0 | 20 113-115 |
| `js/engine/audit.js` | 100.0 | 100.0 | 66.7 |  |
| `js/engine/dispatch.js` | 90.8 | 82.8 | 91.7 | 191-201 282 324 331-336 351-356 374-375 391-400 435-438 … |
| `js/engine/records.js` | 100.0 | 74.4 | 100.0 |  |
| `js/engine/reliability.js` | 100.0 | 77.3 | 100.0 |  |
| `js/engine/risk.js` | 93.8 | 79.4 | 85.7 | 42-44 73-75 195-201 203 |
| `js/engine/statemachine.js` | 100.0 | 85.7 | 100.0 |  |
| `js/engine/vision.js` | 96.1 | 72.0 | 100.0 | 33 45 |
| `js/engine/workflow.js` | 89.6 | 70.2 | 88.4 | 156-157 168-181 184-196 245-249 257-263 311-313 317 343-345 … |
| `js/local-backend.js` | 73.2 | 71.8 | 85.1 | 66-68 105-108 155-172 180-182 197-199 218-221 234-236 250-260 … |
| `js/passwords.js` | 100.0 | 95.2 | 100.0 |  |
| `js/scope.js` | 100.0 | 90.0 | 94.4 |  |
| `js/seed.js` | 100.0 | 100.0 | 100.0 |  |
| `js/sim.js` | 91.0 | 81.4 | 81.8 | 78-80 175-179 185-192 198-200 |
| `js/templates.js` | 100.0 | 33.3 | 100.0 |  |
| `js/util.js` | 82.0 | 92.7 | 66.7 | 9-13 15-21 34-41 71-79 |
| `server/app.js` | 95.8 | 81.1 | 89.4 | 183-184 205-207 212-214 326-327 401-404 427-431 555-559 676 … |
| `server/auth.js` | 100.0 | 91.3 | 95.0 |  |
| `server/config.js` | 100.0 | 27.3 | 66.7 |  |
| `server/crypto.js` | 100.0 | 84.4 | 100.0 |  |
| `server/db.js` | 96.4 | 89.6 | 92.2 | 118-120 241-242 254-255 271-272 280-281 |
| `server/http.js` | 97.7 | 87.7 | 90.0 | 106-108 |
| `server/metrics.js` | 98.7 | 78.8 | 100.0 | 17 |
| `server/runtime.js` | 97.5 | 87.8 | 94.1 | 103-104 177-179 |


Coverage says which lines ran, not that every behaviour is right. The lowest areas are the simulation's rarer scenarios (`js/sim.js`), the less-travelled branches of the workflow (`js/engine/workflow.js`), and parts of the in-browser backend; the server files that matter for security are at 92% or better.

## Every test

### tests/node-engine.test.mjs

| Test | Result | ms |
|---|---|---|
| browser engine suite passes under Node | pass | 1.5 |
| native SHA-256 hook gives the same digests as the in-browser implementation | pass | 1.8 |
| docs/schemas are present | pass | 0.4 |

### tests/server.test.mjs

| Test | Result | ms |
|---|---|---|
| anonymous callers get nothing; wrong and unknown credentials look the same | pass | 677.7 |
| mutations must be same-origin JSON | pass | 135.9 |
| static files: front end is served, server code and data are not | pass | 169.1 |
| rate limiting stops password guessing | pass | 1,064.0 |
| each role receives only its own slice of state, never secrets | pass | 786.2 |
| full rescue over HTTP: list, offer, safety gate, custody, hub receipt, record locked | pass | 670.3 |
| sign-up, approvals and gates for new donors, couriers and hubs | pass | 733.5 |
| password change signs out other devices | pass | 788.0 |
| state, users and the audit mirror survive a restart; a tampered log is restored | pass | 882.6 |
| demo reset keeps registered accounts working | pass | 318.2 |
| live mode: real clock, no simulation, no demo accounts, admin from config | pass | 459.0 |

### tests/local-backend.test.mjs

| Test | Result | ms |
|---|---|---|
| config, sign-in and who-am-i | pass | 6.1 |
| a donor snapshot holds no secrets and no other donor data; roles are enforced | pass | 3.6 |
| demo scenario runs to completion on the in-browser clock and the audit chain stays intact | pass | 40.6 |
| tamper demo breaks the chain and undo restores it | pass | 3.1 |
| sign-up works, passwords are hashed, approvals gate the new courier and hub | pass | 6.3 |
| state and accounts survive a page reload | pass | 3.7 |

### tests/hardening.test.mjs

| Test | Result | ms |
|---|---|---|
| malformed input is a 400 or ignored, never a 500 | pass | 438.0 |
| reserved keys are dropped and absurd nesting is refused | pass | 4.0 |
| sign-in bodies are capped at 16 KB, other bodies keep the larger limit | pass | 113.1 |
| cross-site browser requests are refused by Sec-Fetch-Site | pass | 192.1 |
| rate limits give an accurate Retry-After | pass | 1,018.1 |
| request ceilings are per account first, so people sharing one address do not throttle each other | pass | 344.8 |
| behind a proxy the client IP is the entry the proxy appended, not one the caller wrote | pass | 232.2 |
| password policy: common, repeated and self-derived passwords are refused | pass | 0.7 |
| policy applies to sign-up and password change over HTTP | pass | 706.3 |
| old password hashes still work and are upgraded at the next sign-in | pass | 759.6 |
| at most 10 live sessions per person | pass | 1,444.9 |
| health is minimal and public; metrics are for ops only | pass | 474.4 |
| metrics: one key per route, bounded memory | pass | 1.6 |
| every response carries a request id (a safe incoming one is kept) and the security headers | pass | 333.3 |
| the session cookie gets Secure automatically when a trusted proxy says the request was HTTPS | pass | 326.5 |
| ops can take a backup; it opens as a database, and only the newest are kept | pass | 485.1 |
| audit export is evidence: the append-only chain is verified, and edits in memory are detected | pass | 276.8 |
| damaged stored state: demo restarts fresh after copying the database, live refuses to start | pass | 501.9 |
| text assets are served compressed once per version, with revalidation | pass | 110.0 |
| config warnings name the risky ways of running the server | pass | 0.4 |
| the backup file name and store survive odd labels | pass | 12.1 |
| chain checks only hash the new entries, and a full re-check still catches silent edits | pass | 4.7 |
| a broken chain is never extended: appending after damage keeps reporting the damage | pass | 2.7 |
| save interval stretches when saving is slow, so saving cannot dominate the event loop | pass | 2.4 |
| operator recovery tool: reset a forgotten ops password and sign the person out everywhere | pass | 2,160.7 |

### tests/live.test.mjs

| Test | Result | ms |
|---|---|---|
| live rescue with real accounts: org set-up, approvals, camera photos, locked record | pass | 692.3 |
| photo uploads refuse what is not a JPEG, what is too big, and what is not from a courier or hub | pass | 389.0 |
| the site installs as an app: manifest, icons and service worker are served, server code still is not | pass | 150.3 |
| settings reach the page: operator name and contact for the legal pages, and the account password change works | pass | 754.2 |
| only ops sets the organisation and the partners | pass | 357.8 |
| a live site will not start with a weak admin password | pass | 5.2 |
| the front page gets public totals only: no names, no places | pass | 125.4 |

### tests/security.test.mjs

| Test | Result | ms |
|---|---|---|
| two-step codes follow RFC 6238, work once, and secrets can be sealed | pass | 6.3 |
| handover and receipt codes are random, kept on the server, and the hub key never reaches a browser | pass | 671.4 |
| every change must carry the session's CSRF token | pass | 633.6 |
| ops two-step sign-in: required before ops changes, asked at sign-in, one use per code, sealed at rest | pass | 1,770.8 |
| the recovery tool clears a lost phone | pass | 513.3 |
| the audit head is anchored outside, signed, and checked against the log | pass | 550.2 |
| a repeated request with the same Idempotency-Key is answered, not carried out twice | pass | 363.5 |
| live updates: a stream tells the page when the revision moves, and is limited and checked | pass | 561.5 |


## Engine checks (run as one test above)

* sha256 known vectors
* stableStringify is key-order independent
* audit chain verifies and detects edits and deletions
* state machine rejects illegal transitions
* Tier 1 hot-held rice 40 min after cooking is accepted with conditions
* banned flags always reject
* Tier 2 donors cannot list cooked food
* cooked food needs a licensed donor
* warm (ambient) rice: danger-zone clock and window rules
* cold-only items need the chilled path + cooling log
* packaged food: shelf life, seal and label rules
* AI triage can reject or send to review but never approve
* pickup temperature evaluation
* hub arrival verdict + temperature consistency
* records: Schedule-II has exactly the 12 gazetted items; label has the Reg 6(3) fields
* creating a listing writes the audit chain and queues offers (paid/NGO couriers only for high-risk food)
* attestation is mandatory; Tier 2 questionnaire is mandatory
* no containers on hand blocks a platform-container listing
* volunteers without a kit are never offered cooked food; they can take sealed packaged food
* offer timeout after 2 minutes re-assigns to the next courier and logs it
* paid-fleet fallback is booked after repeated misses
* decay guard aborts to a valorisation partner when no courier can make the window
* re-assignment recomputes the safe window (guard runs inside reassign)
* Tier 1 outranks Tier 2 at equal urgency; urgent listings outrank relaxed ones
* hub selection respects veg-only, sealed-only and capacity
* gate steps cannot be skipped
* thermometer photo must be live, fresh and match the typed reading
* wrong OTP three times locks the handover and opens a ticket
* happy path: custody transfers, Schedule-II locks, containers get seals
* unsafe temperature: gate fails, courier refuses, listing is diverted and the donor gets a strike
* thermometer failure: ticket, ops approval enables a backup reading with a shorter window
* hub check-in needs geofence and a valid, unexpired rotating QR
* full delivery: inspect, OTP, photo -> DELIVERED, payout released only after all checks
* hub rejects broken seal: courier flagged, payout frozen, food diverted
* implausible pickup->hub temperature change flags the courier (faked reading)
* hub closing while the courier is in transit re-routes to another hub; no hub left -> abort
* hub at capacity rejection re-routes (not an unsafe-food abort)
* three flags ban a courier automatically
* containers follow the wash loop; lost containers forfeit the deposit
* offline outbox: queued gate steps apply in order on sync; a wrong OTP stops the batch
* RBAC: roles cannot call each other's endpoints; donors cannot read other donors' listings
* RBAC: donor OTP is only visible while the courier is at the pickup point
* API: courier cannot read the hub OTP; hub cannot inspect another hub's delivery
* docs/schemas match real engine objects (Donor, Listing, Audit, Assignment, Hub, Container)

## What the tests do not cover

* A real browser: the screens are exercised by hand and through the in-app browser, not by an automated UI suite.
* Real hardware: phone GPS, camera capture and real thermometer readings. The camera is a demo camera that draws its own reading.
* Load beyond the benchmark, many server processes, or a damaged disk during a write.
* The Vercel deployment itself (the static copy is tested through its module, not through Vercel).
