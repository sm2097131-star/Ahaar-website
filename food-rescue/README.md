# Ahaar: surplus food rescue

A working web application for hyperlocal surplus-food dispatch in Indian cities: donors list food, dispatch finds a courier, the courier runs a mandatory five-step safety scan, a verified hub confirms receipt, and every handover goes into a tamper-evident record. A Node.js server owns the data, the clock and the dispatch loop; the browser app is a thin client. The technical blueprint is in `docs/BLUEPRINT.md`.

**Name** Ahaar (Hindi for food; not trademark- or domain-checked). In demo mode all businesses, hubs, people, licence numbers and history are fictional.

## Run it

Needs Node.js 22.13 or newer. No `npm install`: the server has no dependencies (it uses Node's built-in `node:http`, `node:sqlite` and `node:crypto`).

```bash
npm start                 # demo mode on http://localhost:5173
npm run start:live        # live mode (see below)
npm test                  # engine suite, end-to-end server tests, in-browser backend tests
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

Run it behind HTTPS (Caddy, nginx, a platform proxy) for any real use, with `AHAAR_SECURE_COOKIES=1` and `AHAAR_TRUST_PROXY=1`. Back up the `data/` folder.

## Two modes

**Demo mode** (default). Seeded fictional data, a simulated clock you can speed up, autopilot couriers and hubs, one-click demo personas, scenario buttons and a tamper demo. Every demo account has the password `demo1234`; the sign-in page lists them. Real people can still register and use the app next to the demo data. A person who is actively using a courier or hub screen takes that actor over from the autopilot.

**Live mode**. No fictional data, no demo accounts, no simulation endpoints. The engine clock is wall time. Couriers' positions come from their phones' GPS. Donors, couriers and hubs register themselves, and ops approves them. Before the first pickup, replace the two placeholder diversion partners (`POST /api/ops/partners`) and set your organisation details.

## Hosting: Node server or static files

* **Node host (Render, Railway, Fly.io, a VPS)**: runs `server/index.js`. This is the real backend: shared state for all visitors, accounts in SQLite, a server-side clock. `render.yaml` is a ready blueprint. The state lives in one process's memory and one SQLite file, so it needs a host with a persistent process and disk.
* **Static host (Vercel, Netlify, GitHub Pages)**: serve the `food-rescue/` folder as-is (`vercel.json` is included). With no `/api` present, the page loads `js/local-backend.js`, an in-browser copy of the backend: same engine, same role-scoped state, with the data and accounts kept in that browser's localStorage. Everything works as a demo, but nothing is shared between visitors and nothing is sent to a server. Vercel cannot run the Node server itself (functions are short-lived and have no persistent disk).

The page picks automatically: if `/api/health` answers, it uses the server; if the host replies but has no API, it uses the in-browser backend.

## Accounts and approvals

* Sign-in is email + password (scrypt). Sessions are random tokens in an `HttpOnly`, `SameSite=Lax` cookie; only a hash is stored. Failed sign-ins are rate limited per address and per account.
* **Donor** sign-up starts at Tier 2 (factory-sealed, labelled packaged food only). Ops checks the FSSAI licence and promotes a licensed kitchen to Tier 1 (Ops -> Fleet & donors). Tier 1 donors keep a saved menu and list in 30 seconds.
* **Courier** sign-up starts as an unapproved volunteer. Ops approves after the hygiene module; until then no offers are sent.
* **Hub** sign-up starts closed and unverified. Ops verifies the registrations and site visit (Ops -> Hubs & containers); the server refuses to open an unverified hub.
* Ops can disable any account (Ops -> Accounts), which signs the person out everywhere.

## How it fits together

```
browser (js/)  --fetch /api-->  server/app.js  -->  js/api.js  -->  js/engine/*   (pure rules, shared with the browser tests)
  thin client                    auth, scoping       role + ownership checks, state machine, dispatch
  polls /api/state               tick loop (1 s)     audit hash chain
                                 SQLite: users, sessions, state snapshot, append-only audit mirror
```

* `server/` : `app.js` (routes, boot), `runtime.js` (state, clock tick, persistence), `scope.js` (what each role may see), `auth.js`, `db.js`, `http.js`, `config.js`.
* The engine (`js/engine`, `js/api.js`, `js/sim.js`) is the same code the original prototype ran in the browser. The server imports it directly, so the rules exist once. Every action is `METHOD /api<path>` with the same route table as before; the session decides who you are.
* **Scoped state.** The browser never receives the whole state. A donor gets their own listings; a courier gets their own jobs and the donors' public cards; a hub gets deliveries addressed to it; ops gets everything except secrets. Donor and hub keys, OTP commitments and password hashes never leave the server. The donor's handover OTP is sent only to that donor, only while the courier is at the door.
* **Persistence.** State is saved to SQLite every few seconds and on shutdown. Each audit entry is also copied immediately into an insert-only table; if the chain in the snapshot ever fails verification the server restores the entries from that table on start.
* **Offline couriers.** Safety steps captured with no connection wait on the phone (localStorage) and sync in order when the connection returns. The donor OTP cannot be checked offline (the server never sends it), so the server verifies step 5 at sync time.
* **Phone GPS.** A courier can switch on "Use this phone's GPS": positions go to `POST /api/courier/location`, replacing the simulated movement and driving geofence arrival at the pickup and the hub.

## Try it in 2 minutes (demo mode)

1. Open <http://localhost:5173/>, click a persona (for example **Spice Route Banquets**), then **Overview -> Run the main demo**. Watch **Ops -> Live**; read every event in **Ops -> Audit**.
2. Other scenarios (Overview): courier ignores the offer (auto re-assignment), hub closes mid-route (re-route), shelf-life decay guard (aborts to composting), Tier 2 household with sealed goods, heatwave (the same dish is refused at 38 C).
3. **Drive it yourself.** Use the nav bar to hop between Donor, Courier, Hub and Ops. As the donor list food; as the offered courier accept (the clock drops to real time while you act; **+5 min** skips travel); as the hub inspect and issue the receipt OTP.
4. **Break it on purpose.** As the courier type 64 C but let the demo camera show 58 C (rejected), pick "Choose from gallery" (rejected), skip a step (the server refuses), give a wrong OTP three times (locked). Tick "Network down" and complete the scan offline; untick it to watch the outbox sync. In **Ops -> Audit** press "Tamper demo" and see the chain break at that entry.
5. **Create an account** from the sign-in page as a hub, then approve it in **Ops -> Accounts**.

Engine tests also run in the browser: <http://localhost:5173/tests/>.

## What is in the box

| Path | Purpose |
|---|---|
| `server/` | Node.js HTTP server: auth, scoped state, API, tick loop, SQLite |
| `js/engine/*` | Risk rules, dispatch, workflow, audit chain, accounts and approvals (shared by server and tests) |
| `js/api.js` | Role-based routes with ownership checks |
| `js/sim.js` | Demo simulation: clock stepping, courier movement, autopilot actors, scenarios |
| `js/store.js`, `js/net.js` | Browser store: session, polling, calls to `/api` |
| `js/views/*` | Sign-in, Donor, Courier, Hub, Ops screens |
| `docs/BLUEPRINT.md`, `docs/schemas/*` | Architecture, data model, dispatch algorithm, API table, rollout, production gaps |
| `tests/` | `engine.test.js` (44 checks, also run in the browser), `node-engine.test.mjs`, `server.test.mjs` (end-to-end over HTTP) |

## Principles baked in

- **Custody record, not a liability shield.** Under the 2019 Surplus Food Regulations the donor (Reg 4(3)) and the distribution organisation (Reg 5) both keep their duties after handover. The log is an evidence trail and the UI says so.
- **Time, temperature, source, seal.** There is no "poison check". Carriers can refuse food; they never certify it.
- **AI can only reject or flag.** Never approve.
- **No beneficiary data.** No recipient camera, QR or ID. Proof of delivery is at the hub; hubs report an aggregate headcount.
- **Paid logistics for time-critical food;** volunteers only for sealed or dry goods.

## What is still simulated or missing

* **Thermometer and sealed-container photos** come from a built-in demo camera that draws the reading itself. Nothing yet ties a photo to a real camera or reads a real thermometer display, so a determined courier could forge evidence. This matters most in live mode: it needs signed in-app capture or hub-side temperature checks before real food moves on this evidence alone.
* **AI photo triage** measures image quality for real; seal, label OCR and banned-item detection are driven by a demo selector. No vision model is wired in.
* **Paid fleet API, SMS/WhatsApp, payments** are simulated (a ledger only). There is no email or SMS delivery, so there is no password reset by email: ops cannot reset a password either (the account owner can change it while signed in).
* **Hub QR scanning** is by typing the 8-character code under the QR (the demo adds a "scan" shortcut). Camera scanning is not built.
* Routing uses straight lines x 1.35; SQLite and one process suit a single city cluster, not a fleet of servers.
* Costs and prices are planning estimates. See `docs/BLUEPRINT.md` section 6 for the production gap list.

## Before any real pickup

Get an Indian food-law and labour-law lawyer to review the declaration text, SFDO registration, platform liability, courier classification and insurance, and have a food-safety professional review `js/config.js` (numbers marked "design" are product choices, not regulations).
