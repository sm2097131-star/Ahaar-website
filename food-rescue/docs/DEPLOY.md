# Putting Ahaar on the internet

The site has two parts: static pages and a server that holds data and dispatch state. Render and a VPS run the existing long-lived SQLite server. Vercel can run the API as short-lived functions with PostgreSQL. Its serverless mode has different limits; see Option D.

## What you need first

* A host from the list below (about 15 minutes).
* A domain name is optional: every host gives you an address like `https://ahaar.onrender.com`. Phones can use the camera only over `https`, which all the hosts below provide.
* An email address for the first ops account and for the contact line on the privacy notice.

## Option A: Render (simplest)

1. Sign in at render.com and connect your GitHub account.
2. **New, then Blueprint**, pick this repository. Render reads `render.yaml` at the repository root and creates one web service with a 2 GB disk (needs the Starter plan or above; Render does not give free instances a disk).
3. When asked, enter the four values:
   * `AHAAR_ADMIN_EMAIL`: the email you will sign in with as ops.
   * `AHAAR_ADMIN_PASSWORD`: 12 or more characters. The server refuses to start with a weak one.
   * `AHAAR_OPERATOR_NAME`: your organisation, named on the privacy notice and terms.
   * `AHAAR_CONTACT_EMAIL`: where people send questions about their data.
   * `AHAAR_SECRET_KEY` is generated for you by the blueprint. Keep it: changing it makes existing two-step secrets unreadable.
4. Wait for the deploy to finish, then open the address Render shows you.

For a free throw-away demo instead, choose **Blueprint**, and set "Blueprint file path" to `render-demo.yaml`. Its data resets whenever the service restarts or sleeps.

## Option B: any server with Docker (VPS, Fly.io, Railway)

```
docker build -t ahaar food-rescue
docker run -d --name ahaar --restart unless-stopped -p 127.0.0.1:8080:8080 -v ahaar-data:/data \
  -e AHAAR_ADMIN_EMAIL=you@example.com -e AHAAR_ADMIN_PASSWORD='a-long-password' \
  -e AHAAR_OPERATOR_NAME='Your organisation' -e AHAAR_CONTACT_EMAIL=help@example.com \
  -e AHAAR_SECURE_COOKIES=1 -e AHAAR_TRUST_PROXY=1 ahaar
```

Put HTTPS in front. With Caddy the whole configuration is:

```
ahaar.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

`.env.example` lists every setting. Back up the `ahaar-data` volume (the server also writes hourly backups into it, and you should copy those off the machine).

## Option C: a PC at your office (small trial)

Double-click `start-live.cmd` in the `food-rescue` folder, answer the two questions, and open `http://localhost:5173`. Other devices on the same network can reach it only if you start it with `HOST=0.0.0.0`, and phones cannot use the camera over plain `http`. For phones, put an HTTPS tunnel in front (for example a Cloudflare Tunnel or Tailscale Funnel) and set `AHAAR_SECURE_COOKIES=1` and `AHAAR_TRUST_PROXY=1`.

## Option D: Vercel + Neon (shared serverless trial)

1. In Vercel, connect this GitHub repository. Set the project root to `food-rescue` if Vercel opens the parent repository folder. The project runs `npm run build` and publishes only `dist/` plus the API function.
2. Add Neon from Vercel Marketplace. Choose Singapore to match `vercel.json`. Disable Managed Better Auth and Realtime; Ahaar already has accounts and uses polling.
3. Add these environment variables to Vercel Production and Preview. Use Vercel's encrypted environment-variable form. Never commit them or paste them into chat:
   * `DATABASE_URL`: Neon pooled PostgreSQL connection string.
   * `AHAAR_ADMIN_EMAIL`: your ops sign-in email.
   * `AHAAR_ADMIN_PASSWORD`: a strong password of at least 12 characters.
   * `AHAAR_SECRET_KEY`: a random secret of at least 32 bytes. Keep it stable; changing it breaks existing ops authenticator secrets.
   * `AHAAR_OPERATOR_NAME` and `AHAAR_CONTACT_EMAIL`: real service contact details.
4. Deploy. Check `https://your-site/api/health`; `ok` must be `true`. Sign in as ops, enable two-step sign-in, then approve accounts and hubs.

To rehearse locally against an isolated database, set `DATABASE_URL`, `AHAAR_ADMIN_PASSWORD`, and `AHAAR_SECRET_KEY`, then run `npm run rehearse:vercel` and open `http://127.0.0.1:5173`. Do not point this rehearsal at production data.

To copy an existing **live** SQLite database, set `AHAAR_MODE=live` and `DATABASE_URL`, then run `npm run migrate:postgres -- "path-to-ahaar-live.db"` once. The script refuses a non-empty PostgreSQL target or a state from the wrong mode. It leaves the SQLite source untouched. Do not copy demo data into a live deployment.

Vercel requests use a PostgreSQL transaction and a shared advisory lock, so simultaneous requests cannot overwrite the same state. The lock serializes API work for one city. The app polls every five seconds, and `/api/events` is disabled because functions do not hold long-lived streams. Clock checks and stale-record cleanup run when requests arrive, so no work runs while the site is idle. Photos remain in PostgreSQL and are removed after the configured retention period. Vercel filesystem backups do not apply; use Neon backups and point-in-time recovery. The ops backup button is disabled on this hosting mode.

## First sign-in: set the site up (about 10 minutes)

Sign in as ops with the admin email and password. **First, open the account page and turn on two-step sign-in** (scan the code with an authenticator app, enter the 6-digit code). Until it is on, ops cannot change anything. Then the Live page shows a checklist titled "Before the first pickup":

1. **Setup:** your organisation's name and registered address. They are printed on every record.
2. **Setup:** add your real composting or biogas partner, then remove the two placeholders. This is where unsafe food goes.
3. **Accounts:** approve couriers as they register. Choose their type: *NGO team* or *Paid fleet* can carry cooked food; *Volunteer* carries sealed and dry food only.
4. **Accounts:** verify hubs after you have checked their registrations and visited. A hub cannot open for deliveries before that.
5. **More, People:** when a kitchen registers, check its FSSAI licence and make it Tier 1. Then **Setup**, "Containers for donors": issue it some returnable containers (or the kitchen can list in its own certified packaging).

## Anchoring the record

The audit record can be checked against copies of its head kept outside the server. Set `AHAAR_ANCHOR_URL` to a service that keeps what it is sent (add `AHAAR_ANCHOR_SECRET` and the service can verify the `X-Ahaar-Signature` header), or `AHAAR_ANCHOR_DIR` to a folder that is synced somewhere the operator cannot edit. The server sends the head once a day in live mode; the ops Audit tab lists each anchor and whether it still matches the log.

## Getting people on

Send people the site address. Kitchens, couriers and hubs each choose "Create an account". On a phone, "Add to home screen" installs it like an app and keeps it open full screen. Couriers should allow the camera and location when asked.

## Keeping it running

* **Health:** `GET /api/health` for an uptime monitor. `GET /api/admin/metrics` (ops) shows traffic, timings, state size and memory.
* **Backups:** SQLite hosting backs up every hour (`AHAAR_BACKUP_EVERY_MIN`), 24 kept. Ops can also take one on demand: `POST /api/admin/backup`. Vercel hosting uses Neon backups and point-in-time recovery instead.
* **Forgot the ops password:** on SQLite hosting, run `node scripts/admin.mjs reset-password you@example.com --live`. On PostgreSQL, set `DATABASE_URL` and run `npm run admin:postgres -- reset-password you@example.com` in a trusted terminal; it asks for the password without echoing it.
* **Updating:** Render and most hosts redeploy when you push to GitHub. The data stays on the disk.
* **Photos:** evidence photos are deleted after 90 days (`AHAAR_PHOTO_DAYS`); the record keeps their hashes.

## Limits to know about

* One shared city state is protected by a database lock. This is a small-trial design, not a high-throughput multi-city architecture; the reports in `reports/` give measured figures and the point at which finished work should be archived.
* There is no email or SMS yet: couriers see offers while the app is open, and the offer lasts two minutes. Passwords cannot be reset by email; use the recovery tool above.
* The privacy notice and terms are template text. Have a lawyer review them, then set `AHAAR_LEGAL_REVIEWED=1`.
* A photo from the in-app camera is stored with the server's timestamp and hash, but a machine cannot read the thermometer in it. The reading is typed by the courier and checked again by the hub on arrival.
