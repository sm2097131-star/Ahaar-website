# Ahaar: surplus food rescue

A working web application for hyperlocal surplus-food dispatch in Indian cities: donors list food, dispatch finds a courier, the courier runs a mandatory five-step safety scan, a verified hub confirms receipt, and every handover goes into a tamper-evident record. A Node.js server owns the data, the clock and the dispatch loop; the browser app is a thin client that installs on a phone like an app. To put it on the internet, read `docs/DEPLOY.md`. The technical blueprint is in `docs/BLUEPRINT.md`.

**Name** Ahaar (Hindi for food; not trademark- or domain-checked). In demo mode all businesses, hubs, people, licence numbers and history are fictional.

## Run it

Needs Node.js 22.13 or newer. No `npm install`: the server has no dependencies (it uses Node's built-in `node:http`, `node:sqlite` and `node:crypto`).

```bash
npm start                 # demo mode on http://localhost:5173
npm run start:live        # live mode (see below)
npm test                  # engine suite, end-to-end server tests, a full live-mode rescue, hardening tests, in-browser backend tests
npm run bench             # load and growth benchmark of the real server
npm run report            # run everything and write the reports to reports/ (open reports/report.html)
npm run admin -- list     # account recovery tool (see "Operating it")
```

Flags and environment variables:

| Setting | Default | Meaning |
|---|---|---|
| `--port` / `PORT` | 5173 | listening port |
| `--host` / `HOST` | loopback (IPv4 + IPv6) | set `0.0.0.0` to accept other machines |
| `--live` / `AHAAR_MODE=live` | demo | live mode: empty database, real clock, no simulation |
| `AHAAR_DATA_DIR` | `./data` | where the SQLite files go (`ahaar-demo.db`, `ahaar-live.db`) |
| `AHAAR_ADMIN_EMAIL`, `AHAAR_ADMIN_PASSWORD` | `admin@ahaar.local`, random | first ops account in live mode (a random password is printed once if unset) |
| `AHAAR_SECURE_COOKIES=1` | off | mark the session cookie `Secure` (set this behind HTTPS) |
| `AHAAR_TRUST_PROXY=1` | off | take the client IP from `X-Forwarded-For` (behind a reverse proxy) |
| `AHAAR_OPEN_REGISTRATION=0` | on | close public sign-up |
| `AHAAR_SESSION_DAYS` | 14 | session lifetime |
| `AHAAR_PROXY_HOPS` | 1 | with `AHAAR_TRUST_PROXY`, how many proxies sit in front (the client IP is that many entries from the right of `X-Forwarded-For`) |
| `AHAAR_RATE_USER`, `AHAAR_RATE_IP` | 900, 6000 | requests per minute per account and per address |
| `AHAAR_SCRYPT_N` | 32768 | password hashing cost (a power of two); older hashes are upgraded at the next sign-in |
| `AHAAR_BACKUP_DIR`, `AHAAR_BACKUP_EVERY_MIN`, `AHAAR_BACKUP_KEEP` | `./data/backups`, 60 live / 0 demo, 24 | database backups: folder, interval (0 = off), how many to keep |
| `AHAAR_ACCESS_LOG` | off | `1` writes one JSON line per request (contains IP addresses) |
| `AHAAR_OPERATOR_NAME`, `AHAAR_CONTACT_EMAIL` | none | who runs the site: named on the privacy notice, the terms and the footer |
| `AHAAR_LEGAL_REVIEWED=1` | off | hides the "template text" notice on the privacy and terms pages once a lawyer has reviewed them |
| `AHAAR_PHOTO_DAYS` | 90 | evidence photos are deleted after this many days (the audit log keeps their hashes) |
| `AHAAR_REQUIRE_OPS_2FA` | on in live mode | `0` switches off the rule that ops needs two-step sign-in before changing anything |
| `AHAAR_SECRET_KEY` | none | seals two-step secrets and signs CSRF tokens; set it (any long random string) and keep it out of the database |
| `AHAAR_REQUIRE_CSRF` | on | `0` stops requiring the per-session token on changes |
| `AHAAR_ANCHOR_URL`, `AHAAR_ANCHOR_SECRET`, `AHAAR_ANCHOR_DIR`, `AHAAR_ANCHOR_EVERY_MIN` | none, none, none, 1440 live / 0 demo | where the audit head is sent (a signed POST and/or an append-only file) and how often |

Run it behind HTTPS (Caddy, nginx, a platform proxy) for any real use, with `AHAAR_SECURE_COOKIES=1` and `AHAAR_TRUST_PROXY=1`: phones only allow the camera over HTTPS. Back up the `data/` folder. A `Dockerfile`, `.env.example` and Windows launchers (`start.cmd`, `start-live.cmd`) are included.

## Operating it

* **Health and metrics.** `GET /api/health` is the public liveness check (503 when the database is unreachable). `GET /api/admin/metrics` (ops only) shows traffic and latency per route, counters, save and tick timings, state size and process memory. Every response carries `X-Request-Id`; a 500 shows it, and the server log has the same id.
* **Backups.** `POST /api/admin/backup` (ops) writes a self-contained copy of the database; live mode also does it on a timer. To restore, stop the server, copy a backup over `data/ahaar-live.db`, delete the `-wal` and `-shm` files next to it, start again. Copy the backup folder off the machine.
* **Forgotten password.** There is no email or SMS, so use the recovery tool on the server: `npm run admin -- reset-password <email> --live` (also `list`, `disable`, `enable`).
* **Audit evidence.** `GET /api/admin/audit/export` (ops) returns every entry from the append-only table with both chains verified. The head of the chain is also sent outside the server on a schedule (`AHAAR_ANCHOR_*`); the ops Audit tab checks every anchor against the log, so an edit to history shows as a mismatch.
* **Two-step sign-in.** In live mode ops must turn on two-step sign-in (account page, authenticator app) before changing anything. A lost phone: `npm run admin -- reset-totp <email> --live`.
* **Live updates.** The page keeps one connection open (`GET /api/events`) and fetches its snapshot only when told the revision moved; polling is a slow fallback.
* **Reports.** `npm run report` regenerates the design, improvements, tests, security, performance, API and operations reports in `reports/` from the live code and a live server. Start with `reports/report.html`.

## Two modes

**Demo mode** (default). Seeded fictional data, a simulated clock you can speed up, autopilot couriers and hubs, one-click demo personas, scenario buttons and a tamper demo. Every demo account has the password `demo1234`; the sign-in page lists them. Real people can still register and use the app next to the demo data. A person who is actively using a courier or hub screen takes that actor over from the autopilot.

**Live mode**. No fictional data, no demo accounts, no simulation endpoints. The engine clock is wall time. Couriers' positions come from their phones' GPS and their evidence photos from the in-app camera. Donors, couriers and hubs register themselves, and ops approves them. A checklist on the ops Live page walks the operator through the set-up (**Ops, More, Setup**): organisation name and address, a real diversion partner (and removing the two placeholders), approving couriers with a type (NGO team or paid fleet for cooked food, volunteer for sealed and dry food), verifying hubs, and issuing returnable containers to licensed kitchens.

## Hosting: Node server or static files

* **Node host (Render, Railway, Fly.io, a VPS)**: runs `server/index.js`. This is the real backend: shared state for all visitors, accounts in SQLite, a server-side clock. `render.yaml` is a ready live blueprint (a paid instance with a disk) and `render-demo.yaml` a free throw-away demo. The state lives in one process's memory and one SQLite file, so it needs a host with a persistent process and disk. Step by step: `docs/DEPLOY.md`.
* **Static host (Vercel, Netlify, GitHub Pages)**: serve the `food-rescue/` folder as-is (`vercel.json` is included). With no `/api` present, the page loads `js/local-backend.js`, an in-browser copy of the backend: same engine, same role-scoped state, with the data and accounts kept in that browser's localStorage. Everything works as a demo, but nothing is shared between visitors and nothing is sent to a server. Vercel cannot run the Node server itself (functions are short-lived and have no persistent disk).

The page picks automatically: if `/api/health` answers, it uses the server; if the host replies but has no API, it uses the in-browser backend.

## Accounts and approvals

* Sign-in is email + password (scrypt). Sessions are random tokens in an `HttpOnly`, `SameSite=Lax` cookie; only a hash is stored. Failed sign-ins are rate limited per address and per account.
* **Donor** sign-up starts at Tier 2 (factory-sealed, labelled packaged food only). Ops checks the FSSAI licence and promotes a licensed kitchen to Tier 1 (Ops -> More -> People). Tier 1 donors keep a saved menu and list in 30 seconds.
* **Courier** sign-up starts as an unapproved volunteer. Ops approves after the hygiene module; until then no offers are sent.
* **Hub** sign-up starts closed and unverified. Ops verifies the registrations and site visit (Ops -> More -> Hubs); the server refuses to open an unverified hub.
* Ops can disable any account (Ops -> Accounts), which signs the person out everywhere.

## How it fits together

```
browser (js/)  --fetch /api-->  server/app.js  -->  js/api.js  -->  js/engine/*   (pure rules, shared with the browser tests)
  thin client                    auth, scoping       role + ownership checks, state machine, dispatch
  polls /api/state               tick loop (1 s)     audit hash chain
                                 SQLite: users, sessions, state snapshot, append-only audit mirror
```

* `server/` : `app.js` (routes, boot), `runtime.js` (state, clock tick, persistence), `auth.js`, `db.js`, `http.js`, `metrics.js`, `config.js`. `js/scope.js` decides what each role may see; `js/passwords.js` is the password policy shared with the in-browser backend.
* The engine (`js/engine`, `js/api.js`, `js/sim.js`) is the same code the original prototype ran in the browser. The server imports it directly, so the rules exist once. Every action is `METHOD /api<path>` with the same route table as before; the session decides who you are.
* **Scoped state.** The browser never receives the whole state. A donor gets their own listings; a courier gets their own jobs and the donors' public cards; a hub gets deliveries addressed to it; ops gets everything except secrets. Donor and hub keys, OTP commitments and password hashes never leave the server. The donor's handover OTP is sent only to that donor, only while the courier is at the door.
* **Persistence.** State is saved to SQLite every few seconds and on shutdown. Each audit entry is also copied immediately into an insert-only table; if the chain in the snapshot ever fails verification the server restores the entries from that table on start.
* **Offline couriers.** Safety steps captured with no connection wait on the phone (localStorage) and sync in order when the connection returns. The donor OTP cannot be checked offline (the server never sends it), so the server verifies step 5 at sync time.
* **Phone GPS.** A courier can switch on "Use this phone's GPS": positions go to `POST /api/courier/location`, replacing the simulated movement and driving geofence arrival at the pickup and the hub.

## Try it in 2 minutes (demo mode)

1. Open <http://localhost:5173/>, click **Donor** under "or look around", open **Start** in the top bar, and press **Run the demo**. Watch **Ops -> Live**; read every event in **Ops -> Audit**.
2. Other scenarios (Start -> Try other situations): courier ignores the offer (auto re-assignment), hub closes mid-route (re-route), shelf-life decay guard (aborts to composting), Tier 2 household with sealed goods, heatwave (the same dish is refused at 38 C).
3. **Drive it yourself.** Use the top bar to hop between Donor, Courier, Hub and Ops; the **Demo controls** button in the corner has the clock (+5 min skips travel), the account switcher and the fault switches. As the donor list food; as the offered courier accept (the clock drops to real time while you act); as the hub inspect and issue the receipt OTP.
4. **Break it on purpose.** As the courier type 64 C but let the demo camera show 58 C (rejected), pick "Choose from gallery" (rejected), skip a step (the server refuses), give a wrong OTP three times (locked). Under Demo controls -> Conditions and faults, tick "Network down" and complete the scan offline; untick it to watch the outbox sync. In **Ops -> Audit** press "Tamper demo" and see the chain break at that entry.
5. **Create an account** from the sign-in page as a hub, then approve it in **Ops -> Accounts**.

Engine tests also run in the browser: <http://localhost:5173/tests/>.

## What the website does

* **A public front page** (an illustrated full-screen hero, live totals, tabbed explainers for the safety checks, a panel each for donors, couriers and hubs, a phone mock-up and a footer; laid out after feedingindia.org, in green) that explains the idea and opens a sign-in or account-creation dialog, with privacy and terms pages.
* **Donors** list food in under a minute from saved dishes, track it, give the courier a one-time code at the door, and keep their legal records.
* **Couriers** get offers, navigate with one tap to their maps app, run the five ordered safety checks (with the in-app camera for the thermometer photo), and confirm delivery with the hub's code and a photo.
* **Hubs** show a rotating code, inspect arrivals, issue the receipt code, record portions served and manage returnable containers.
* **Ops** sets the site up, approves people, reviews tickets, opens evidence photos, verifies and exports the audit record, and downloads the Schedule II and diversion reports.
* **Installable** on a phone (Add to home screen) and usable for the steps that do not need a connection when the signal drops.

## What is in the box

| Path | Purpose |
|---|---|
| `server/` | Node.js HTTP server: auth, scoped state, API, tick loop, SQLite |
| `js/engine/*` | Risk rules, dispatch, workflow, audit chain, accounts and approvals (shared by server and tests) |
| `js/api.js` | Role-based routes with ownership checks |
| `js/sim.js` | Demo simulation: clock stepping, courier movement, autopilot actors, scenarios |
| `js/store.js`, `js/net.js` | Browser store: session, polling, calls to `/api` |
| `js/views/*` | Front page and sign-in, Donor, Courier, Hub, Ops, account, privacy and terms screens |
| `js/ui/camera.js` | In-app camera capture for live-mode evidence photos |
| `manifest.webmanifest`, `sw.js`, `icons/` | The installable-app files (`scripts/make-icons.mjs` redraws the icons) |
| `Dockerfile`, `.env.example`, `render.yaml`, `start*.cmd` | Ways to run it for real; see `docs/DEPLOY.md` |
| `docs/BLUEPRINT.md`, `docs/schemas/*` | Architecture, data model, dispatch algorithm, API table, rollout, production gaps |
| `tests/` | `engine.test.js` (44 checks, also run in the browser), `node-engine.test.mjs`, `server.test.mjs` (end-to-end over HTTP), `live.test.mjs` (a whole live-mode rescue with camera photos, set-up, installable-app files), `security.test.mjs` (random codes, two-step sign-in, CSRF, anchoring, idempotency, live updates), `hardening.test.mjs` (malformed input, limits, backups, recovery), `local-backend.test.mjs` |
| `scripts/` | `bench.mjs` (benchmark), `report.mjs` + `md.mjs` (report generator), `admin.mjs` (account recovery) |
| `reports/` | Generated reports (`report.html` has them all) and the raw data behind them |

## Principles baked in

- **Custody record, not a liability shield.** Under the 2019 Surplus Food Regulations the donor (Reg 4(3)) and the distribution organisation (Reg 5) both keep their duties after handover. The log is an evidence trail and the UI says so.
- **Time, temperature, source, seal.** There is no "poison check". Carriers can refuse food; they never certify it.
- **AI can only reject or flag.** Never approve.
- **No beneficiary data.** No recipient camera, QR or ID. Proof of delivery is at the hub; hubs report an aggregate headcount.
- **Paid logistics for time-critical food;** volunteers only for sealed or dry goods.

## What is still simulated or missing

* **Evidence photos.** In live mode the thermometer and sealed-container photos are taken with the in-app camera (no file picker), uploaded as they are taken, and stored with the server's timestamp and a SHA-256 that goes into the audit log. A machine cannot read the thermometer in the photo, so the courier types the reading and the hub measures again on arrival; ops can open any photo. A determined courier with a modified phone could still upload a faked image. The demo camera that draws its own reading exists only in demo mode.
* **AI photo triage** measures image quality for real; seal, label OCR and banned-item detection are driven by a demo selector. No vision model is wired in.
* **Paid fleet API, SMS/WhatsApp, payments** are simulated (a ledger only). There is no email or SMS delivery, so there is no password reset by email: ops cannot reset a password either (the account owner can change it while signed in).
* **Hub QR scanning** is by typing the 8-character code under the QR (the demo adds a "scan" shortcut). Camera scanning is not built.
* The state lives in one process: PostgreSQL, Redis and queues are not built. `docs/SCALING-PLAN.md` says exactly what is done and what is not.
* **Offers reach couriers only while the app is open** (an offer lasts two minutes). There is no push, SMS or WhatsApp, and no email, so passwords cannot be reset by email.
* **The privacy notice and terms are template text** until `AHAAR_LEGAL_REVIEWED=1` is set after a lawyer has read them.
* English only; Hindi and Marathi are not built.
* Routing uses straight lines x 1.35; SQLite and one process suit a single city cluster, not a fleet of servers.
* Costs and prices are planning estimates. See `docs/BLUEPRINT.md` section 6 for the production gap list.

## Before any real pickup

Get an Indian food-law and labour-law lawyer to review the declaration text, SFDO registration, platform liability, courier classification and insurance, and have a food-safety professional review `js/config.js` (numbers marked "design" are product choices, not regulations).
