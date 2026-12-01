# Operations: product reports and runbook

## Reports the product produces

These come from the running system, from a replay of the demo's main scenario (one listing, one courier, one hub, one delivery) on top of the seeded fictional history. All names, hubs and licence numbers are fictional. The raw files are in `reports/data/`; in live mode the same endpoints return real figures.

### Ops overview (`GET /api/ops/overview`)

| Measure | Value |
|---|---|
| Listings in flight | 0 |
| Awaiting human review | 0 |
| Delivered | 1 |
| Aborted and diverted | 0 |
| Open tickets | 0 |
| Audit chain | intact, 18 entries |
| Chain head | `770a88bf05fe7587…` |


### ESG and waste-diversion summary (`GET /api/ops/reports/esg`)

| Measure | Value |
|---|---|
| Period | demo session + seeded history |
| Portions rescued | 1,930 |
| Food rescued | 676 kg |
| Rescues | 42 |
| Aborted and diverted to composting or biogas | 3 |
| This session | 1 rescue, 90 portions, 36 kg |
| Container cycles | 102 |
| Compliance records | 1 |


Diversion data for documentation. Donation is not recognised as compliance under the Solid Waste Management Rules 2026. CO2e is not computed: it needs an approved emission factor.

### Schedule II records (`GET /api/ops/reports/schedule-ii`)

The twelve fields the 2019 Surplus Food Regulations ask the donor and the distribution organisation to keep, filled from the custody log and locked when the delivery closes. One row per delivered listing; the CSV is in `reports/data/schedule-ii.csv`.

```
"1. Name and address of the food donor organisation","2. Name and address of surplus food distribution organisation","3. Donation date","4. Name of the food product (item)","5. Batch number of food product","6. Date of manufacturi…
"Spice Route Banquets, Kothrud, Pune (demo address)","Ahaar Food Rescue Trust (demo SFDO), Demo address, Pune","01 Dec 21:37","Veg biryani","LOT-SRB-20261201-01","01 Dec 20:50","Consume by 02 Dec 00:50","90 portions (~36 kg)","65 …
```

### Audit trail of the rescue (`GET /api/admin/audit/export`)

| Check | Result |
|---|---|
| Entries in the append-only table | 18 |
| Entries in memory | 18 |
| In-memory entries differing from the table | 0 |
| Table chain | intact (18 entries) |
| Live chain | intact |


| Seq | Event | Listing | Hash (first 12) |
|---|---|---|---|
| 1 | LISTING_CREATED | lst_001 | `c9191e176f02` |
| 2 | DECLARATION_ATTESTED | lst_001 | `1f4c551ff028` |
| 3 | TRIAGE_RESULT | lst_001 | `a487e66b5f8b` |
| 4 | OFFER_SENT | lst_001 | `8e76e7df2371` |
| 5 | OFFER_ACCEPTED | lst_001 | `e5d50fe7ae79` |
| 6 | COURIER_DEPARTED | lst_001 | `039baae9f000` |
| 7 | COURIER_AT_PICKUP | lst_001 | `c499cd203332` |
| 8 | SAFETY_GATE_STEP | lst_001 | `cf569a9121ca` |
| 9 | SAFETY_GATE_STEP | lst_001 | `a642010f99d8` |
| 10 | SAFETY_GATE_STEP | lst_001 | `706aac74740b` |
| 11 | SAFETY_GATE_STEP | lst_001 | `b98d58b57a8e` |
| 12 | SAFETY_GATE_STEP | lst_001 | `9114862d8f22` |
| 13 | CUSTODY_TRANSFERRED | lst_001 | `f59ccaa2ee11` |
| 14 | HUB_CHECKIN | lst_001 | `a4cfc360e8ba` |
| 15 | HUB_INSPECTION_ACCEPTED | lst_001 | `31a91601b790` |
| 16 | HUB_OTP_ISSUED | lst_001 | `ed7369d1fe4a` |
| 17 | DELIVERED | lst_001 | `d3a4b76d0c57` |
| 18 | SERVED_AGGREGATE_RECORDED | lst_001 | `770a88bf05fe` |


## Runbook

### Settings

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | 5173, loopback | Listening port and interface (`0.0.0.0` to accept other machines) |
| `AHAAR_MODE` or `--live` | demo | Live mode: empty database, real clock, no simulation, no demo accounts |
| `AHAAR_DATA_DIR` | ./data | Where the database files live (`ahaar-demo.db`, `ahaar-live.db`) |
| `AHAAR_ADMIN_EMAIL`, `AHAAR_ADMIN_PASSWORD` | admin@ahaar.local, random | First ops account in live mode (a random password is printed once if unset) |
| `AHAAR_SECURE_COOKIES` | off | `1` marks the session cookie Secure and sends HSTS. Also automatic behind a trusted proxy that reports HTTPS |
| `AHAAR_TRUST_PROXY`, `AHAAR_PROXY_HOPS` | off, 1 | Take the client address from `X-Forwarded-For`, counting this many proxies from the right |
| `AHAAR_OPEN_REGISTRATION` | on | `0` closes public sign-up |
| `AHAAR_SESSION_DAYS` | 14 | Session lifetime |
| `AHAAR_RATE_USER`, `AHAAR_RATE_IP` | 900, 6000 | Requests per minute per account and per address |
| `AHAAR_SCRYPT_N` | 32768 | Password hashing cost (power of two, 16384 to 1048576) |
| `AHAAR_BACKUP_DIR`, `AHAAR_BACKUP_EVERY_MIN`, `AHAAR_BACKUP_KEEP` | ./data/backups, 60 live and 0 demo, 24 | Backup folder, interval (0 = off) and how many to keep |
| `AHAAR_ACCESS_LOG` | off | `1` writes one JSON line per request (contains addresses) |
| `AHAAR_OPERATOR_NAME`, `AHAAR_CONTACT_EMAIL` | none | Who runs the site: named on the privacy notice, the terms and the footer |
| `AHAAR_LEGAL_REVIEWED` | off | `1` hides the template-text notice once a lawyer has reviewed the privacy and terms pages |
| `AHAAR_PHOTO_DAYS` | 90 | Evidence photos older than this are deleted (the audit log keeps their hashes) |


### Starting for real

1. Run behind HTTPS (Caddy, nginx or the host's proxy) and set `AHAAR_SECURE_COOKIES=1` and `AHAAR_TRUST_PROXY=1`.
2. `npm run start:live` with `AHAAR_ADMIN_EMAIL` and `AHAAR_ADMIN_PASSWORD` set (12 or more characters; the server refuses a weak one). Sign in as ops and change the password.
3. Follow the checklist on the ops Live page (Ops, More, Setup): organisation name and address, a real diversion partner and removing the placeholders, approving couriers with a type, verifying hubs, issuing containers to licensed kitchens. Full steps for each host are in `docs/DEPLOY.md`.
4. Read the start-up lines: any `[config]` warning names something to fix.

### Backups and restore

Backups are in `AHAAR_BACKUP_DIR`, named `ahaar-<mode>-<timestamp>-<reason>.db` (reason: `auto`, `manual`, `before-reset`). To restore: stop the server, copy the chosen file over `ahaar-live.db`, delete `ahaar-live.db-wal` and `ahaar-live.db-shm` if present, start the server. The tests open a backup as a database and read its state, so the file is known to be self-contained. Copy the backup folder off the machine too: a backup on the same disk does not survive the disk.

### Watching it

* `GET /api/health` for a load balancer or uptime probe (503 means the database is unreachable).
* `GET /api/admin/metrics` (ops) for everything else. Alert on: `counters.persistFailures` or `tickFailures` above 0, `counters.unhandledErrors` or `engineCrashes` rising, `gauges.lastBackupAt` older than twice the interval, `timers.persist.p95Ms` above 250, `state.bytes` above 50 MB, `counters.rateLimited` climbing fast.
* `AHAAR_ACCESS_LOG=1` and the request id when a person reports a problem.

### When something goes wrong

| Symptom | Do this |
|---|---|
| Ops shows the audit chain broken | In demo mode, press Undo in the tamper demo. Otherwise do not edit anything: export `GET /api/admin/audit/export` and read `mirrorChain` and `memoryEntriesDifferingFromMirror`. A restart restores differing entries from the append-only table. |
| Forgot the ops password | `node scripts/admin.mjs reset-password <email> --live` (add `--db <file>` for another database). It signs the person out everywhere. |
| A person is locked out of sign-in | Wait for the `Retry-After` shown (up to 10 minutes) or restart the server (limits are in memory). |
| Server will not start in live mode: "Refusing to start" | The stored state is unreadable or does not match this version. A copy was saved to the backup folder first. Restore a backup, or move the database aside to start empty. |
| Saves slow, the page feels sticky | Check `state.bytes` and `timers.persist`. Past about 1,000 listings, move finished work out of the live state (roadmap item 1). |
| Disk full | Saves and backups fail loudly (`persistFailures`, `backupFailures`); the server keeps serving from memory. Free space, then it recovers by itself. |

