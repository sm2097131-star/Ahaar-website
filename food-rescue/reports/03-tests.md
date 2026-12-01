# Test report

51 of 51 tests pass. Run them with `npm test` (about 46.0 s of test time).

| File | Covers | Tests | Passing |
|---|---|---|---|
| `tests/node-engine.test.mjs` | The 44+ engine checks (shared with the browser test page) plus hash parity and schema presence | 3 | 3 |
| `tests/server.test.mjs` | End-to-end over HTTP: sign-in, role-scoped state, a full rescue, sign-up and approvals, restart and recovery, live mode | 11 | 11 |
| `tests/local-backend.test.mjs` | The in-browser backend behaves like the server for what a visitor can do | 6 | 6 |
| `tests/hardening.test.mjs` | Malformed input, proxy and rate limits, password policy, sessions, metrics, backups, audit export, damaged data, operator tool | 25 | 25 |
| `tests/live.test.mjs` | A whole live-mode rescue (set-up, approvals, containers, camera photos, locked record), evidence photo rules, installable-app files, weak admin password | 6 | 6 |


## Coverage

Measured with Node's built-in coverage over `server/` and `js/` while the five files above run. **91.7% of lines, 79.7% of branches, 85.4% of functions.**

| File | Lines % | Branches % | Functions % | Lines not run |
|---|---|---|---|---|
| `js/api.js` | 86.5 | 90.0 | 59.1 | 59-60 105-107 118-120 156-170 |
| `js/config.js` | 100.0 | 100.0 | 100.0 |  |
| `js/engine/accounts.js` | 98.0 | 61.5 | 100.0 | 20 113-115 |
| `js/engine/audit.js` | 100.0 | 100.0 | 66.7 |  |
| `js/engine/dispatch.js` | 90.8 | 83.2 | 91.7 | 190-200 281 323 330-335 350-355 373-374 390-399 434-437 … |
| `js/engine/records.js` | 100.0 | 74.4 | 100.0 |  |
| `js/engine/reliability.js` | 100.0 | 77.3 | 100.0 |  |
| `js/engine/risk.js` | 93.8 | 79.3 | 85.7 | 42-44 73-75 195-201 203 |
| `js/engine/statemachine.js` | 100.0 | 85.7 | 100.0 |  |
| `js/engine/vision.js` | 96.1 | 72.0 | 100.0 | 33 45 |
| `js/engine/workflow.js` | 89.6 | 69.2 | 88.4 | 156-157 168-181 184-196 245-249 257-263 311-313 317 343-345 … |
| `js/local-backend.js` | 73.7 | 72.3 | 88.9 | 66-68 105-108 155-172 180-182 214-217 230-232 246-256 268-280 … |
| `js/passwords.js` | 100.0 | 95.2 | 100.0 |  |
| `js/scope.js` | 100.0 | 93.3 | 92.6 |  |
| `js/seed.js` | 100.0 | 100.0 | 100.0 |  |
| `js/sim.js` | 86.7 | 79.8 | 76.2 | 78-80 96-98 160-165 175-179 185-192 198-200 |
| `js/templates.js` | 100.0 | 33.3 | 100.0 |  |
| `js/util.js` | 81.2 | 92.3 | 64.5 | 9-13 15-21 34-41 71-79 |
| `server/app.js` | 92.8 | 79.8 | 90.4 | 157-158 179-181 186-188 260-262 270-273 287-290 296-300 332-337 … |
| `server/auth.js` | 100.0 | 91.3 | 95.0 |  |
| `server/config.js` | 100.0 | 42.9 | 66.7 |  |
| `server/db.js` | 93.3 | 88.2 | 83.8 | 87-89 113-114 119-120 162-163 175-176 192-193 201-202 |
| `server/http.js` | 97.7 | 87.7 | 90.0 | 106-108 |
| `server/metrics.js` | 98.7 | 78.8 | 100.0 | 17 |
| `server/runtime.js` | 97.5 | 88.6 | 100.0 | 98-99 171-173 |


Coverage says which lines ran, not that every behaviour is right. The lowest areas are the simulation's rarer scenarios (`js/sim.js`), the less-travelled branches of the workflow (`js/engine/workflow.js`), and parts of the in-browser backend; the server files that matter for security are at 92% or better.

## Every test

### tests/node-engine.test.mjs

| Test | Result | ms |
|---|---|---|
| browser engine suite passes under Node | pass | 4.7 |
| native SHA-256 hook gives the same digests as the in-browser implementation | pass | 9.9 |
| docs/schemas are present | pass | 1.8 |

### tests/server.test.mjs

| Test | Result | ms |
|---|---|---|
| anonymous callers get nothing; wrong and unknown credentials look the same | pass | 1,576.8 |
| mutations must be same-origin JSON | pass | 313.6 |
| static files: front end is served, server code and data are not | pass | 377.2 |
| rate limiting stops password guessing | pass | 2,521.5 |
| each role receives only its own slice of state, never secrets | pass | 1,808.3 |
| full rescue over HTTP: list, offer, safety gate, custody, hub receipt, record locked | pass | 1,692.3 |
| sign-up, approvals and gates for new donors, couriers and hubs | pass | 1,827.3 |
| password change signs out other devices | pass | 1,937.8 |
| state, users and the audit mirror survive a restart; a tampered log is restored | pass | 2,158.1 |
| demo reset keeps registered accounts working | pass | 840.8 |
| live mode: real clock, no simulation, no demo accounts, admin from config | pass | 1,131.1 |

### tests/local-backend.test.mjs

| Test | Result | ms |
|---|---|---|
| config, sign-in and who-am-i | pass | 15.2 |
| a donor snapshot holds no secrets and no other donor data; roles are enforced | pass | 8.8 |
| demo scenario runs to completion on the in-browser clock and the audit chain stays intact | pass | 80.3 |
| tamper demo breaks the chain and undo restores it | pass | 9.3 |
| sign-up works, passwords are hashed, approvals gate the new courier and hub | pass | 18.6 |
| state and accounts survive a page reload | pass | 9.5 |

### tests/hardening.test.mjs

| Test | Result | ms |
|---|---|---|
| malformed input is a 400 or ignored, never a 500 | pass | 1,236.6 |
| reserved keys are dropped and absurd nesting is refused | pass | 9.2 |
| sign-in bodies are capped at 16 KB, other bodies keep the larger limit | pass | 287.3 |
| cross-site browser requests are refused by Sec-Fetch-Site | pass | 555.4 |
| rate limits give an accurate Retry-After | pass | 2,530.7 |
| request ceilings are per account first, so people sharing one address do not throttle each other | pass | 902.5 |
| behind a proxy the client IP is the entry the proxy appended, not one the caller wrote | pass | 618.1 |
| password policy: common, repeated and self-derived passwords are refused | pass | 1.7 |
| policy applies to sign-up and password change over HTTP | pass | 1,639.9 |
| old password hashes still work and are upgraded at the next sign-in | pass | 1,902.3 |
| at most 10 live sessions per person | pass | 3,517.0 |
| health is minimal and public; metrics are for ops only | pass | 1,113.0 |
| metrics: one key per route, bounded memory | pass | 8.4 |
| every response carries a request id (a safe incoming one is kept) and the security headers | pass | 842.7 |
| the session cookie gets Secure automatically when a trusted proxy says the request was HTTPS | pass | 825.4 |
| ops can take a backup; it opens as a database, and only the newest are kept | pass | 965.6 |
| audit export is evidence: the append-only chain is verified, and edits in memory are detected | pass | 667.8 |
| damaged stored state: demo restarts fresh after copying the database, live refuses to start | pass | 1,043.9 |
| text assets are served compressed once per version, with revalidation | pass | 328.8 |
| config warnings name the risky ways of running the server | pass | 1.0 |
| the backup file name and store survive odd labels | pass | 25.3 |
| chain checks only hash the new entries, and a full re-check still catches silent edits | pass | 13.0 |
| a broken chain is never extended: appending after damage keeps reporting the damage | pass | 4.4 |
| save interval stretches when saving is slow, so saving cannot dominate the event loop | pass | 4.6 |
| operator recovery tool: reset a forgotten ops password and sign the person out everywhere | pass | 4,695.8 |

### tests/live.test.mjs

| Test | Result | ms |
|---|---|---|
| live rescue with real accounts: org set-up, approvals, camera photos, locked record | pass | 1,757.1 |
| photo uploads refuse what is not a JPEG, what is too big, and what is not from a courier or hub | pass | 907.0 |
| the site installs as an app: manifest, icons and service worker are served, server code still is not | pass | 340.8 |
| settings reach the page: operator name and contact for the legal pages, and the account password change works | pass | 2,010.9 |
| only ops sets the organisation and the partners | pass | 896.8 |
| a live site will not start with a weak admin password | pass | 11.0 |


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
