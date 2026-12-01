# Security report

This is a review of the backend as built, not a penetration test by an independent party. It lists what protects what, shows 54 probes that were just run against a live server (54 behave as designed), and ends with the risks that remain.

## Threats considered

| Threat | Main defences |
|---|---|
| Guessing or stealing passwords | scrypt with a per-user salt and N=2^15; policy against common and self-derived passwords; per-account and per-address sign-in limits with accurate Retry-After; identical response and equal work for unknown accounts; sessions invalidated on password change |
| Stealing a session | HttpOnly, SameSite=Lax, Secure on HTTPS; only a SHA-256 of the token is stored; 14-day sliding expiry; 10 sessions per account; disabling an account deletes its sessions |
| Acting as someone else (broken access control) | Role check on every route; ownership checks in the engine; per-role snapshots built from an allow-list of fields; secrets and OTP commitments stripped from every response |
| Cross-site request forgery | JSON-only mutations, Origin and Sec-Fetch-Site checks, SameSite cookies, no CORS headers |
| Malformed or hostile input | Size caps, depth limit, reserved keys dropped, malformed escapes handled, errors never include stack traces (a request id is shown instead) |
| Abuse and floods | Per-address, per-account and per-action limits; header and request timeouts; capped metrics cardinality; bounded session count |
| Reading server files over HTTP | Static allow-list (index.html and five folders), dot-segments refused, resolved path must stay under the root |
| Rewriting the safety record | Hash chain, insert-only database mirror written before anything can edit memory, restore from the mirror at start, export with comparison |
| Losing data | WAL database, snapshots, hourly backups in live mode, an automatic copy before unreadable state is replaced, live mode refuses to start on damaged state |


## Live probes

Run just now against a freshly started server with seeded demo accounts.

### Access control

| Check | Expected | Observed | Result |
|---|---|---|---|
| Anonymous request for state | 401 | 401 | pass |
| Anonymous request for metrics | 401 | 401 | pass |
| Donor calls /ops/overview | 403 | 403 | pass |
| Donor calls /admin/users | 403 | 403 | pass |
| Donor calls /admin/metrics | 403 | 403 | pass |
| Donor calls /admin/audit/export | 403 | 403 | pass |
| Donor asks for a backup | 403 | 403 | pass |
| Donor acts as a hub | 403 | 403 | pass |

### Data exposure

| Check | Expected | Observed | Result |
|---|---|---|---|
| Keys, OTP commitments or password hashes in any role snapshot | none; a hub sees only its own key | none (donor: 0, courier: 0, hub: 1, ops: 0 keys) | pass |
| Donor snapshot contains other donors | only the donor's own record | don_banquet | pass |
| Public health endpoint reveals counts or revisions | ok, mode, uptime only | mode, ok, uptimeSec | pass |

### Authentication

| Check | Expected | Observed | Result |
|---|---|---|---|
| Wrong password vs unknown email | identical responses | identical | pass |
| Sign-up with a common password | 400 BAD_PASSWORD | 400 BAD_PASSWORD | pass |
| Session cookie flags | HttpOnly; SameSite=Lax; Path=/ | ahaar_sid=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=1209600 | pass |
| Session token stored in the database | only its SHA-256 | hash only | pass |
| Stored password format | scrypt, N >= 2^15, per-user salt | scrypt$32768$8$1 | pass |
| Nine wrong passwords for one account | 429 with Retry-After | 429 Retry-After=598 | pass |

### Request integrity

| Check | Expected | Observed | Result |
|---|---|---|---|
| Form-encoded POST | 415 | 415 | pass |
| POST from a foreign Origin | 403 | 403 | pass |
| POST marked Sec-Fetch-Site: cross-site | 403 | 403 | pass |
| 20 KB body to a sign-in endpoint | 413 | 413 | pass |
| Invalid JSON | 400, no stack trace | 400 | pass |
| Malformed percent-escape in the cookie | 200, treated as signed out | 200 | pass |
| Malformed percent-escape in a route parameter | 400 | 400 | pass |
| Prototype-pollution keys in a body | ignored | Object.prototype unchanged | pass |
| PUT request | 405 | 405 | pass |
| DELETE request | 405 | 405 | pass |
| PATCH request | 405 | 405 | pass |
| TRACE request | 405 | 405 | pass |
| OPTIONS request | 405 | 405 | pass |
| Cross-origin read permission (CORS headers) | none sent | none | pass |

### Static files

| Check | Expected | Observed | Result |
|---|---|---|---|
| GET /server/app.js | 404 | 404 | pass |
| GET /server/auth.js | 404 | 404 | pass |
| GET /data/ahaar-demo.db | 404 | 404 | pass |
| GET /package.json | 404 | 404 | pass |
| GET /.git/config | 404 | 404 | pass |
| GET /scripts/report.mjs | 404 | 404 | pass |
| GET /Dockerfile | 404 | 404 | pass |
| GET /.env.example | 404 | 404 | pass |
| GET /render.yaml | 404 | 404 | pass |
| GET /reports/00-overview.md | 404 | 404 | pass |
| GET /js/../server/app.js | 404 | 404 | pass |
| GET /%2e%2e/server/app.js | 404 | 404 | pass |
| GET /js/%2e%2e/server/app.js | 404 | 404 | pass |
| Front-end code is served | 200 | 200 | pass |

### Response headers

| Check | Expected | Observed | Result |
|---|---|---|---|
| content-security-policy | present | default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none' | pass |
| x-content-type-options | present | nosniff | pass |
| x-frame-options | present | DENY | pass |
| referrer-policy | present | same-origin | pass |
| cross-origin-opener-policy | present | same-origin | pass |
| cross-origin-resource-policy | present | same-origin | pass |
| x-request-id | present | ed721f3a3b34c279 | pass |

### Account lifecycle

| Check | Expected | Observed | Result |
|---|---|---|---|
| Session of an account that ops just disabled | signed out at once | signed out | pass |
| Live sessions after 12 sign-ins of one account | <= 10 | 10 | pass |


## Risks that remain

These are real and are not solved by this pass. They are ordered by how much they matter for a first real deployment.

1. **Photo evidence is stored, not proven.** In live mode the thermometer and sealed-container photos come from the in-app camera (no file picker) and are kept with the server's timestamp and a SHA-256 that goes into the audit log, so they cannot be swapped later and an old photo cannot pass as new. But a machine cannot read the thermometer in the picture, so the courier types the reading (the hub measures again on arrival, and ops can open any photo), and a courier with a modified phone could still upload a faked image. This is still the largest open risk for real food, now narrowed from "anything goes" to "needs deliberate fraud".
2. **A hub manager's browser holds the hub's key.** It derives the rotating QR and the receipt codes there, so a hub manager (or malware on their device) can mint valid codes for their own hub. Donor handover codes do not have this property: the server computes them and sends one only to the donor, only while the courier is at the door. Moving the hub's codes server-side the same way would close it; the polling response would then need to carry the rotating code.
3. **No password reset by email or SMS.** Account recovery is the operator tool (`scripts/admin.mjs`), which needs shell access. There is no second factor and no sign-in alert.
4. **Rate-limit state is in memory.** It resets on restart and is not shared between processes. Fine for one process, wrong for several (also the reason the server must stay single-process).
5. **No CSRF token.** Protection rests on SameSite=Lax, JSON-only bodies, `Origin` and `Sec-Fetch-Site`. That is sound for current browsers; an old browser that sends none of those headers on a cross-site request is the gap.
6. **The audit chain's head is not anchored outside the server.** Whoever controls the server and database can rewrite the whole chain consistently. The mirror protects against edits in memory and against a damaged snapshot, not against the operator. Publishing the head hash daily to a place the operator cannot edit (another account, a public transparency log) closes this; `GET /api/admin/audit/export` already gives the value.
7. **scrypt settings are the single-lane form.** N=2^15, r=8, p=1 has the memory cost of OWASP's N=2^15 profile but one lane where that profile lists three, chosen so a small host is not starved when several people sign in at once. A larger host should raise `AHAAR_SCRYPT_N` (hashes are upgraded at the next sign-in).
8. **The CSP allows inline styles** (`style-src 'unsafe-inline'`) because the screens set styles from script. Scripts are restricted to the same origin, so this does not allow script injection, but it is weaker than a nonce-based policy.
9. **Demo mode publishes its password.** Every demo account uses `demo1234`. Never run demo mode on a public address with real data; the server warns at start.
10. **The static (Vercel) copy has no security boundary.** Its accounts live in the visitor's own browser storage and its password hashing is a salted SHA-256; anyone can edit their own storage. Treat it strictly as a demo.
11. **Dependencies.** The server has none, so there is nothing to patch beyond Node itself. Keep Node on a supported release (the code needs 22.13 or newer).
