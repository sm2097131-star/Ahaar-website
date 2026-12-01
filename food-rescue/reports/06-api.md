# API reference

Everything is JSON under `/api`. Reads are `GET`; every change is a `POST` with `Content-Type: application/json`. The session is an `HttpOnly` cookie, so there is no token to manage in client code.

## Responses

Every reply carries `X-Request-Id`. Successful engine calls look like `{"ok":true,"status":200,"rev":42,"data":…,"snapshot":…}`; a state-changing call also returns a fresh `snapshot` scoped to the caller. Errors look like:

```json
{ "ok": false, "status": 429, "error": { "code": "TOO_MANY_ATTEMPTS", "message": "…", "retryAfterSec": 540 } }
```

| Status | Meaning |
|---|---|
| 400 | Invalid input (`BAD_JSON`, `BAD_PATH`, `BAD_URL`, `BAD_PASSWORD`, engine validation errors) |
| 401 | Not signed in, or wrong credentials |
| 403 | Wrong role, cross-origin request, or a demo-only or ops-only action |
| 404 | Not found (or a demo-only route in live mode) |
| 405 | Method other than GET, HEAD, POST |
| 409 | Conflict (email taken, already tampered, engine state conflicts) |
| 413 | Body too large |
| 415 | Not `application/json` |
| 429 | Rate limited; see `Retry-After` |
| 500 | Server fault; the message carries a request id to look up in the log |
| 503 | Health check failed (database unreachable) |


## Server routes

| Route | Who | Notes |
|---|---|---|
| `GET /health` | public |  |
| `GET /config` | public |  |
| `GET /stats` | public |  |
| `GET /me` | public |  |
| `POST /auth/login` | public |  |
| `POST /auth/demo` | public |  |
| `POST /auth/register` | public |  |
| `POST /auth/logout` | public |  |
| `POST /auth/password` | any signed-in role |  |
| `POST /auth/totp/setup` | ops |  |
| `POST /auth/totp/enable` | ops |  |
| `POST /auth/totp/disable` | ops |  |
| `GET /admin/anchors` | ops |  |
| `POST /admin/anchors/run` | ops |  |
| `GET /events` | any signed-in role |  |
| `GET /state` | any signed-in role |  |
| `POST /courier/location` | courier |  |
| `POST /photos` | courier, hub |  |
| `GET /photos/:id` | any signed-in role |  |
| `POST /sim/clock` | any signed-in role | demo mode only |
| `POST /sim/step` | any signed-in role | demo mode only |
| `POST /sim/env` | any signed-in role | demo mode only |
| `POST /sim/scenario` | any signed-in role | demo mode only |
| `POST /sim/reset` | ops | demo mode only |
| `POST /sim/tamper` | ops | demo mode only |
| `POST /sim/untamper` | ops | demo mode only |
| `GET /admin/users` | ops |  |
| `POST /admin/users/:id/disabled` | ops |  |
| `GET /admin/metrics` | ops |  |
| `POST /admin/backup` | ops |  |
| `GET /admin/audit/export` | ops |  |


## Engine routes (role and ownership checked in `js/api.js`)

48 routes. Any route not matched above is looked up here; the caller's role comes from the session, never from the request.

| Route | Roles | What it does |
|---|---|---|
| `POST /donor/listings/preview` | donor | Dry-run triage for a draft listing (no state change) |
| `POST /donor/listings` | donor | Create a listing: attest, triage, queue for dispatch |
| `GET /donor/listings` | donor | List own listings |
| `GET /donor/listings/:id` | donor | One own listing + its audit trail |
| `POST /donor/listings/:id/cancel` | donor | Cancel before custody transfers |
| `GET /donor/listings/:id/otp` | donor | Handover OTP; only revealed while the courier is at the pickup point |
| `GET /donor/listings/:id/records` | donor | Reg 6(3) label + Schedule-II record |
| `POST /donor/templates` | donor | Add a dish to the saved menu (Tier 1 quick listing) |
| `POST /donor/templates/:id/delete` | donor | Remove a saved dish |
| `POST /courier/availability` | courier | Go online / offline |
| `GET /courier/offers` | courier | Live offers for this courier |
| `POST /courier/assignments/:id/accept` | courier | Accept an offer |
| `POST /courier/assignments/:id/decline` | courier | Decline an offer |
| `POST /courier/assignments/:id/depart` | courier | Start the trip to the donor |
| `POST /courier/assignments/:id/arrive` | courier | Arrive at the pickup (geofenced) |
| `POST /courier/assignments/:id/cancel` | courier | Cancel before custody (penalised if mid-route) |
| `POST /courier/assignments/:id/gate/:step` | courier | Submit one step of the 5-step safety gate (ordered, non-skippable) |
| `POST /courier/assignments/:id/thermometer-failure` | courier | Report a failed IR thermometer (opens an ops ticket) |
| `POST /courier/assignments/:id/reject-pickup` | courier | Refuse an unsafe pickup (diverts the food) |
| `POST /courier/assignments/:id/incident` | courier | Report a problem while holding custody (ops ticket + diversion) |
| `POST /courier/assignments/:id/hub/checkin` | courier | Geofence + rotating hub QR check-in |
| `POST /courier/assignments/:id/hub/confirm` | courier | Hub OTP + live photo of sealed containers |
| `POST /courier/assignments/:id/diverted` | courier | Confirm hand-over to the valorisation partner after an abort |
| `POST /courier/sync` | courier | Flush the offline outbox (ordered; stops at the first conflict) |
| `GET /hub/qr` | hub | Current rotating hub QR payload |
| `POST /hub/status` | hub | Set open / full / closed |
| `GET /hub/inbound` | hub | Deliveries heading to this hub |
| `POST /hub/deliveries/:id/inspect` | hub | Inspect seals + arrival temperature; accept or reject |
| `POST /hub/deliveries/:id/otp` | hub | Issue the single-use receipt OTP (shown only to the hub manager) |
| `POST /hub/listings/:id/served` | hub | Record aggregate portions served (no beneficiary data) |
| `POST /hub/containers/:id/:action` | hub | Container lifecycle at the hub: emptied, washed |
| `GET /ops/overview` | ops | KPIs, queues and flags |
| `GET /ops/audit` | ops | Hash-chained safety audit log (one listing, or the latest `limit` entries) |
| `POST /ops/audit/verify` | ops | Verify the audit hash chain |
| `POST /ops/listings/:id/review` | ops | Human review of a Tier 2 listing |
| `POST /ops/couriers/:id/ban` | ops | Ban or unban a courier |
| `POST /ops/couriers/:id/approve` | ops | Approve (or revoke) a self-registered courier after the hygiene module |
| `POST /ops/hubs/:id/verify` | ops | Verify (or revoke) a hub after registrations check and site visit |
| `POST /ops/donors/:id/tier` | ops | Set a donor to Tier 1 (licensed kitchen, FSSAI licence number) or back to Tier 2 |
| `POST /ops/partners` | ops | Add a composting / biogas diversion partner |
| `POST /ops/partners/:id/delete` | ops | Remove a diversion partner (at least one must remain) |
| `POST /ops/containers/issue` | ops | Issue returnable containers to a donor |
| `POST /ops/org` | ops | Set the registered organisation name and address printed on the records |
| `POST /ops/tickets/:id/resolve` | ops | Resolve a ticket |
| `POST /ops/containers/:id/:action` | ops | Container actions: return_to_donor, lost |
| `GET /ops/reports/schedule-ii` | ops | Schedule-II records (CSV text) |
| `GET /ops/reports/esg` | ops | ESG / waste-diversion summary for subscribers |
| `GET /meta/routes` | donor, courier, hub, ops | This route table |


## State polling

`GET /api/state?rev=N` returns the full role-scoped snapshot, or `{"unchanged":true,"rev":N,"clock":…,"serverTime":…}` when the revision has not moved. Ops may add `&al=<listingId>` to include the full audit trail of one listing beyond the latest 300 entries. The client extrapolates the clock between polls from `clock` and `serverTime`.
