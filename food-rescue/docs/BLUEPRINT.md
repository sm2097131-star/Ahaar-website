# Ahaar: technical blueprint

A hyperlocal surplus-food redistribution platform for Indian cities. This document covers the five requested deliverables and is kept in sync with the running prototype in this folder (the schemas are checked against real engine objects by `tests/engine.test.js`; the API table is generated from `js/api.js`).

Name: Ahaar (Hindi for food; not trademark- or domain-checked). All data in the prototype is fictional.

---

## 0. Where this build differs from the brief, and why

| Brief | What the build does | Why |
|---|---|---|
| "FSSAI Split-Responsibility Handover Shield: custody transitions cleanly" | Built as a **Digital Handover Record**: attestation, timestamped safety scan, donor OTP, hash-chained log, auto-generated Schedule-II. The UI says in plain words that it is an evidence trail and **does not transfer legal liability**. | Read from the Gazette text of the FSS (Recovery and Distribution of Surplus Food) Regulations 2019: Schedule-II is a 12-item **record list**; preparation date and veg/non-veg are **Reg 6(3) label** fields; there is **no handover liability-transfer clause**. Reg 4(3) (donor must not distribute unsafe food) and Reg 5 (distribution organisation duties) both continue after handover. The record still has real value: it proves compliance, speeds investigations and deters bad-faith declarations. |
| Tier 2 may list "bakery items, wrapped snacks, packaged surplus" | Allowed: factory-sealed, labelled packaged food (incl. packaged bakery, wrapped snacks, dry staples) with an intact label and manufacturer FSSAI number. Home-baked / home-cooked food is refused. | Reg 5(1): food must come from "reliable sources having valid registration or license". Home kitchens are not registered sources. |
| Questionnaire asks for cooking timestamp and ingredients from every Tier 2 donor | Asks for pack/use-by date, manufacturer licence no., ingredients (copied from the label), allergens, storage, handling. A cooking timestamp is not asked because cooked food is not allowed in this tier. | Keeps the questionnaire relevant and short. |
| Sequential reassignment, 2-minute timeout | Implemented exactly (1 offer at a time, 120 s). When under 60 minutes of safe window remain, it widens to a wave of 3 offers. A paid-fleet fallback is booked after 3 offers or 15 minutes. | Pure sequential queues burn 15-25 minutes of a 2-hour window; even mature volunteer platforms leave about 15% of rescues unclaimed. |
| Chilled threshold "7 C or below" | Accept at **5 C or below**. 5-7 C is accepted only if the hub is reached within 60 minutes. | FSSAI/FoSTaC define cold holding at 5 C; Schedule I allows fridges below 7 C. |
| Danger-zone limit "2 hours" | Implemented (120 min), cut to 90 min when air is at or above 30 C. A 30-minute serving buffer means the food must reach a hub 30 minutes before the limit. | Indian summers; the food still has to be served. |
| "AI Pre-Screening Triage" | Implemented as a **reject / flag-only** layer. It can never approve. Image quality (brightness, sharpness) is measured for real; seal, label OCR and banned-item detection are **simulated** by a demo selector until a real model is wired in. | Photos cannot detect pathogens or toxins, and users over-trust an "approved" badge. The UI label is: "Passed listing checks. This is not a food-safety test." |
| Secondary discounted resale (revenue stream 2) | Present as a feature flag, **off**. Not routed in code. | A sale is not free distribution under the 2019 regulations, must stop before use-by/expiry, may trigger FSSAI e-commerce licensing and the 30%/45-day shelf-life advisory, and competes with donation. Separate entity + legal review first. |
| "Smart community fridges" as hubs | Only **staffed** fridges count as hubs. | Unstaffed public fridges decay (e.g. 7 of 35 working in one city audit). |

---

## 1. System architecture and state machine

### 1.1 Components

```mermaid
flowchart LR
  subgraph Clients
    D[Donor web/PWA]:::c --- C[Courier PWA, offline outbox]:::c
    H[Hub web/PWA + rotating QR]:::c --- O[Ops console]:::c
  end
  Clients -->|HTTPS, role-scoped JWT| API[API gateway: RBAC, rate limits, idempotency keys]
  API --> WF[Workflow service: intake, safety gate, custody, hub receipt]
  API --> DSP[Dispatch service: match, offers, timeouts, fallback, decay guard, hub guard]
  WF --> RISK[Risk engine: rules, clocks, temperature checks]
  WF --> VIS[Vision triage adapter: reject/flag only]
  WF --> LOG[(Audit log: append-only, hash-chained)]
  DSP --> DB[(PostgreSQL + PostGIS)]
  WF --> DB
  DSP --> FLEET[Paid fleet APIs]
  WF --> MSG[WhatsApp utility templates, SMS OTP via DLT]
  LOG --> ANCHOR[Daily head-hash anchor]
  classDef c fill:#dcf0e4,stroke:#1e7a4c
```

Prototype mapping: `js/api.js` (gateway), `js/engine/workflow.js`, `js/engine/dispatch.js`, `js/engine/risk.js`, `js/engine/vision.js`, `js/engine/audit.js`, `js/store.js` (state), `js/sim.js` (clock, movement, autopilot actors).

### 1.2 Listing state machine

`Listing -> AI/Rule Triage -> Dispatch Queue -> Pickup Handover -> Hub Delivery -> Waste Diversion fallback`

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> TRIAGE_REJECTED: rules or AI reject
  DRAFT --> PENDING_REVIEW: Tier 2 low score / AI flag
  DRAFT --> QUEUED: accept
  PENDING_REVIEW --> QUEUED: ops approves
  PENDING_REVIEW --> TRIAGE_REJECTED
  QUEUED --> OFFERED: offer(s) sent
  OFFERED --> QUEUED: timeout / decline (next in queue)
  OFFERED --> ASSIGNED: courier accepts
  ASSIGNED --> EN_ROUTE_PICKUP: courier departs
  EN_ROUTE_PICKUP --> AT_PICKUP: inside 150 m geofence
  AT_PICKUP --> IN_TRANSIT: 5-step gate + donor OTP (custody)
  IN_TRANSIT --> AT_HUB: geofence + rotating QR
  AT_HUB --> DELIVERED: hub inspection + hub OTP + sealed-container photo
  AT_HUB --> IN_TRANSIT: hub at capacity, re-route
  DELIVERED --> CLOSED: aggregate portions served recorded
  QUEUED --> ABORTED_DIVERTED: decay guard
  OFFERED --> ABORTED_DIVERTED
  ASSIGNED --> ABORTED_DIVERTED
  EN_ROUTE_PICKUP --> ABORTED_DIVERTED
  AT_PICKUP --> ABORTED_DIVERTED: unsafe at door
  IN_TRANSIT --> ABORTED_DIVERTED: late / hub unsafe / incident
  AT_HUB --> ABORTED_DIVERTED: hub rejects unsafe food
  QUEUED --> EXPIRED: non-critical, pickup window passed
  EXPIRED --> [*]
  CLOSED --> [*]
  ABORTED_DIVERTED --> [*]
  TRIAGE_REJECTED --> [*]
```

Illegal transitions throw `409 ILLEGAL_TRANSITION` (`js/engine/statemachine.js`). After custody the only exits are the hub or diversion: the listing can never be re-queued.

Assignment states (one per offer/attempt): `OFFERED, ACCEPTED, EN_ROUTE, AT_PICKUP, IN_TRANSIT, AT_HUB, DELIVERED` plus terminal `DECLINED, EXPIRED, SUPERSEDED, FAILED`.

### 1.3 Pickup handover and hub delivery

```mermaid
sequenceDiagram
  participant Dn as Donor
  participant Co as Courier app
  participant Sv as Server
  participant Hb as Hub manager
  Dn->>Sv: list (attest, prep time, holding, ingredients)
  Sv-->>Dn: triage verdict, safety clock, containers reserved
  Sv->>Co: offer (120 s)
  Co->>Sv: accept
  Note over Co,Sv: depart, geofence 150 m
  Co->>Sv: gate 1 hygiene + kit
  Co->>Sv: gate 2 label time / use-by seen
  Co->>Sv: gate 3 IR reading + LIVE photo (must match, fresh, not gallery)
  Co->>Sv: gate 4 odour/visual + veg/non-veg segregation
  Dn->>Co: 4-digit OTP (shown only now)
  Co->>Sv: gate 5 OTP + custody sticker
  Sv-->>Sv: lock Schedule-II hash, seal containers, log CUSTODY_TRANSFERRED
  Co->>Sv: hub check-in (150 m geofence + rotating QR)
  Hb->>Sv: inspect seals + arrival temp (accept/reject)
  Hb->>Sv: issue receipt OTP (hub device only)
  Hb-->>Co: tells OTP in person
  Co->>Sv: OTP + live photo of sealed containers
  Sv-->>Co: payout unlocks after geofence + QR + OTP/photo
  Hb->>Sv: aggregate portions served (a number, nothing else)
```

---

## 2. Core data model

Full JSON Schemas (draft 2020-12) live in `docs/schemas/` and are validated against real engine objects in the test suite.

| Entity | Schema file | Notes |
|---|---|---|
| `Donor` | [Donor.schema.json](schemas/Donor.schema.json) | Tier 1/2, FSSAI licence, reliability score, strikes, templates. |
| `SurplusListing` | [SurplusListing.schema.json](schemas/SurplusListing.schema.json) | Attestation (hash of the declaration text), prep/holding facts, triage result + safety clock, containers, lot no., Schedule-II lock hash. |
| `SafetyAuditLog` | [SafetyAuditLog.schema.json](schemas/SafetyAuditLog.schema.json) | Hash chain: `hash = SHA-256(prevHash + canonicalJSON(entry))`. |
| `CourierAssignment` | [CourierAssignment.schema.json](schemas/CourierAssignment.schema.json) | One per offer; gate progress, custody, hub check-in/inspection/receipt, payout state. |
| `VerifiedHub` | [VerifiedHub.schema.json](schemas/VerifiedHub.schema.json) | Capabilities (reheat, cold room, sealed-only, diet), capacity, verification (Darpan, 12A/80G, FSSAI reg, site visit). **No beneficiary entity exists.** |
| `ContainerAsset` | [ContainerAsset.schema.json](schemas/ContainerAsset.schema.json) | QR-tracked lifecycle with wash log and deposit. |

Storage notes for production:
- PostgreSQL + PostGIS (geofence/distance queries). `listings(status, deliver_by)` and `assignments(state, expires_at)` indexes drive the dispatch tick.
- The audit table is **append-only** (revoke UPDATE/DELETE; write via a single service role). Anchor the head hash daily to an external immutable store so the operator cannot silently rewrite the whole chain.
- Secrets (`Donor.secret`, `VerifiedHub.secret`) live in a KMS; handover OTPs are server-issued, single-use and time-boxed (the prototype derives them deterministically so that tests are reproducible).

Lifecycle of `ContainerAsset.state`: `clean_with_donor -> filled_at_donor -> in_transit (sealed, seal no.) -> at_hub_full -> needs_wash -> clean_at_hub -> clean_with_donor`, with `lost` forfeiting the deposit.

---

## 3. Dispatch and re-assignment algorithm

Code: `js/engine/dispatch.js` (`dispatchTick`). Config: `js/config.js`.

```text
EVERY TICK (10 s sim steps):
  1. paid-fleet API offers whose response time elapsed -> auto-accept + depart
  2. expire offers (now >= expiresAt):
       state=EXPIRED; courier.reliability -= timeout; listing.declinedBy += courier
       if no other live offer: listing OFFERED -> QUEUED; log REASSIGN_NEXT_IN_QUEUE
  3. no-show guards:
       ACCEPTED and not departed after 6 min          -> FAILED, penalty, reassign
       EN_ROUTE and now > expectedArrival + 0.5*eta + 10 min -> FAILED, penalty, reassign
  4. for each live listing (QUEUED..IN_TRANSIT):
       hubGuard(l): if current hub not open or at capacity -> rerouteHub(l)
       decayGuard(l)
  5. queue = QUEUED/OFFERED listings sorted by priority desc
     for l in queue: maybeFallback(l); makeOffers(l)

priority(l) = (tier==1 ? 25 : 0)
            + (timeCritical ? min(60, 3600 / max(remainingMin + 10, 1)) : 5)   // grows as the window closes
            + min(15, 0.5 * ageMin)

effectiveDeliverBy(l) = min(clock.deliverBy, l.deliverByOverride)               // overrides: borderline-cold, backup thermometer

makeOffers(l):
  K = (timeCritical and remainingMin < 60) ? 3 : 1
  candidates = eligibleCouriers(l) filtered ok, class != aggregator, top (K - liveOffers)
  for c in candidates: create assignment OFFERED, expiresAt = now + 120 s, payout estimate
  listing QUEUED -> OFFERED

eligibleCouriers(l), per courier c:
  reject if: banned | not available | has a job | in l.declinedBy | hygiene module not done
          | high-risk food and class not in {paid_fleet, ngo_team, aggregator}
          | needs thermometer and no kit | needs insulated box and none
          | c.capacityKg < l.qtyKg
          | no open hub (veg/non-veg, reheat/cold-room, capacity) reachable inside the window
          | now + pickupETA + 8 min handling + donor->hub ETA > effectiveDeliverBy(l)    (time-critical only)
  score = 100 - 1.5*min(pickupETA, 40) + 0.25*reliability + classBonus + min(10, slackMin/10)
  classBonus: high-risk -> ngo 12, paid 10 ; medium -> ngo 8, paid 6, volunteer 5 ;
              low-risk -> volunteer 14 if slack > 90 min (cheap) else paid 8 / ngo 6

pickHub(l, from):
  keep hubs that are: open, capacity left today, accept cooked food (if cooked), can reheat (hot/warm),
  have a cold room (chilled), veg/non-veg compatible, and reachable inside the window
  rank by ETA + (1 - acceptRate)*20 + (utilisation > 80% ? 8 : 0)

maybeFallback(l):
  if offerCount >= 3 or queueAge >= 15 min (and not yet booked): book a paid fleet courier
  (virtual courier from the aggregator API; auto-accepts after its response time)

decayGuard(l):                       // runs every tick AND inside every re-assignment
  non-critical (sealed/dry): if queued/offered and now > pickupBy -> EXPIRED
  critical:
    projected arrival =
      QUEUED/OFFERED : now + 10 + handling + ETA(donor -> best open hub)
      ASSIGNED/EN_ROUTE : now + ETA(courier -> donor) + handling + ETA(donor -> hub)
      AT_PICKUP : now + handling + ETA(donor -> hub)
      IN_TRANSIT : now + ETA(courier -> hub)
    if projected > effectiveDeliverBy(l) or now > clock.safeUntil:
        abort: listing -> ABORTED_DIVERTED, partner = nearest composting/biogas partner,
               courier (if holding custody) keeps it and is told to hand it to the partner,
               containers marked needs_wash, donor notified, log DECAY_GUARD_ABORT

reassign(l, reason):
  free the courier; l.declinedBy += courier; l -> QUEUED; log REASSIGNED
  run decayGuard(l) FIRST (recomputes remaining safe time); only then makeOffers(l)

rerouteHub(l):
  exclude current hub; pickHub from courier position (or donor); none -> abort + divert; else update hub, notify courier + donor
```

Safety clock (`js/engine/risk.js: computeClock`):
- **Hot-held:** deliver-by = cooked + 240 min - 30 min buffer (probe at pickup must be at or above 60 C).
- **Warm / room temperature:** dzStart + limit (120 min, 90 min if air >= 30 C), minus 30 min.
- **Chilled:** within 24 h of cooking; hub within the pickup window + 120 min; probe at or below 5 C (up to 7 C only with a 60-minute transit limit).
- **Medium risk (rotis, dry snacks):** 6 h from cooking. **Sealed / dry:** not time-critical (use-by is the limit).

---

## 4. Role-based API and failure handling

### 4.1 Endpoints (generated from `js/api.js`)

Every route below is served by the Node server as `METHOD /api<path>` (for example `POST /api/donor/listings`). Besides these engine routes the server adds `/api/auth/*` (login, register, logout, password), `/api/state` (the caller's role-scoped snapshot), `/api/courier/location` (phone GPS), `/api/admin/*` (accounts) and, in demo mode only, `/api/sim/*` (clock, scenarios, faults).

All routes require a role-scoped session. Ownership is enforced server-side (a donor can only read their own listings; a courier can only act on their own assignments; a hub can only inspect deliveries addressed to it). Mutating calls should carry an `Idempotency-Key` in production.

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
| `POST /ops/org` | ops | Set the registered organisation name and address printed on the records |
| `POST /ops/containers/issue` | ops | Issue returnable containers to a donor |
| `POST /photos` | courier, hub | Upload an in-app camera photo (JPEG); the server stamps and hashes it |
| `GET /photos/:id` | ops, the person who took it | Read a stored evidence photo |
| `POST /ops/tickets/:id/resolve` | ops | Resolve a ticket |
| `POST /ops/containers/:id/:action` | ops | Container actions: return_to_donor, lost |
| `GET /ops/reports/schedule-ii` | ops | Schedule-II records (CSV text) |
| `GET /ops/reports/esg` | ops | ESG / waste-diversion summary for subscribers |
| `GET /meta/routes` | donor, courier, hub, ops | This route table |

Error shape: `{ status, error: { code, message, ...context } }`. Common codes: `FORBIDDEN 403`, `NOT_FOUND 404`, `ILLEGAL_TRANSITION 409`, `GATE_ORDER 409`, `OFFER_NOT_ACTIVE 409`, `OUTSIDE_GEOFENCE 422`, `PHOTO_NOT_LIVE / PHOTO_STALE / PHOTO_READING_MISMATCH 422`, `OTP_WRONG 422`, `OTP_LOCKED 423`, `QR_INVALID 422`, `HUB_UNAVAILABLE 409`, `NO_CONTAINERS 422`, `QUESTIONNAIRE_INCOMPLETE 400`, `ATTESTATION_REQUIRED 400`.

### 4.2 Failure-handling edge cases

| Situation | Behaviour (implemented in the prototype unless marked *prod*) |
|---|---|
| **Network drops at pickup** | Gate steps are validated **on the device** with the same rules (thermometer evaluation, OTP checked against a hash committed at accept time), queued in a local outbox with a client timestamp, and shown as "saved offline". On reconnect `POST /courier/sync` applies them in order; client time is clamped to [now - 45 min, now]; the first conflict stops the batch and is logged (`OFFLINE_SYNC_CONFLICT`). Custody from an offline OTP is marked `provisional`. Hub check-in and delivery require connectivity. *Prod:* signed, time-boxed OTPs with attempt caps and device attestation; sample offline events for audit. |
| **IR thermometer fails** | Courier taps "Thermometer failed": an ops ticket is opened. For sealed/dry goods the step is waived automatically (no temperature rule). For cooked food ops can **approve a backup instrument** (second device + photo; the delivery window is cut to 45 min) or **deny** (job returns to the queue). Nothing cooked moves without a reading. |
| **Hub full or closed mid-route** | `hubGuard` runs every tick for assigned and in-transit listings. It re-routes to the best other open hub that can still be reached inside the safe window and notifies courier and donor (`HUB_REROUTED`). If none exists the batch is diverted. If the hub closes while the courier is at the door, check-in returns `409 HUB_UNAVAILABLE` and re-routes. A hub that rejects for capacity triggers a re-route; one that rejects for unsafe food triggers diversion. |
| **Courier ignores the offer** | 120 s timeout, small reliability penalty, next courier. After 3 offers or 15 min a paid-fleet courier is booked. |
| **Courier accepts but never departs / is late** | 6 min depart grace; arrival deadline = ETA x 1.5 + 10 min; failure penalty and re-assignment (decay guard re-runs first). |
| **Courier cancels** | Pre-custody only. Mid-route cancel costs reliability. With custody: `409 CUSTODY_HELD`; use "Report a problem" (ops ticket + diversion). |
| **Thermometer photo mismatch / stale / gallery** | Rejected with a specific code; each mismatch is logged; the 3rd mismatch flags the courier and freezes the job's payout. |
| **Wrong donor OTP** | 3 attempts, then lock and an ops ticket. |
| **Unsafe temperature or red flag at the door** | Courier refuses the pickup (no penalty): listing is diverted, containers marked for wash, donor gets a strike if the declaration did not match (`HOT_CHAIN_BROKEN`, `COLD_CHAIN_BROKEN`, `DECLARATION_MISMATCH`, prep time mismatch). 2 strikes suspend, 3 blacklist. |
| **Hub finds a broken seal or unsafe temperature** | Rejection logged; unsafe food is diverted to the nearest composting/biogas partner while the courier keeps custody until hand-over; seal breaks flag the courier and freeze payout. |
| **Faked pickup reading** | Pickup and hub temperatures are compared against the physics of the carrier (insulated: about 10 C/h; bare: about 30 C/h, with margin). An implausible change flags the courier, freezes the payout and opens a ticket. |
| **Two couriers accept at once** | Second accept gets `409 OFFER_NOT_ACTIVE`; other offers are `SUPERSEDED`. *Prod:* compare-and-set on `state='OFFERED'`. |
| **Donor cancels after dispatch** | Allowed before custody; courier is notified. After custody: `409`. |
| **No containers on hand** | `422 NO_CONTAINERS`; donor can use their own certified food-grade containers or list a smaller batch. |
| **Heatwave** | Air >= 30 C cuts the danger-zone limit for high-risk food from 120 to 90 min; listings that no longer fit are refused at triage. |
| **GPS spoofing / collusion** | Geofence + rotating QR (a photographed QR is useless) + hub-issued OTP + live photo + payout delay. *Prod:* mock-location detection and Play Integrity; weigh-in on arrival and random audits to catch courier/hub collusion. |
| **Clock skew** | Server time is authoritative. Photo freshness is a wall-clock rule (the demo clock can run faster than real time, so the check divides by the speed-up). |
| **Duplicate submissions** | *Prod:* `Idempotency-Key` on every POST; the gate is already order-enforced so replays fail with `GATE_ORDER`. |

---

## 5. Phased MVP rollout

Cost and volume figures are **planning estimates**, not verified.

### Phase 0: foundations (weeks 0-6, before any pickup)
- Legal vehicle: Section 8 company or trust for the rescue arm; partner with an already-registered NGO for the pilot city.
- Register as a **surplus food distribution organisation** on FoSCoS (Reg 5(1)); get an Indian food-law lawyer's opinion on: whether pure transporters need registration, the platform's own liability, the aggregator status of paid couriers, and the donor declaration text.
- Public/product liability insurance quotes (availability and price unverified).
- FoSTaC Basic Catering for ops lead and hub shift leads; the 15-minute platform module for couriers.
- Sign MoUs with 3-5 hubs (night shelters, NGO kitchens): capacity calendars, right to reject, handling fees. Do **not** use children's homes for cooked food.
- Pick the pilot cluster; shortlist 10 Tier 1 donors with FSSAI licences.

### Phase 1: single-cluster pilot (weeks 6-18)
- Cluster: one campus / hotel district within roughly 5 km; 8-12 Tier 1 donors (hostel messes, corporate canteens, 1-2 banquet halls), 3-5 hubs, 6-10 paid couriers (aggregator API) + 1 NGO van, a staffed on-call dispatcher.
- **In:** listing + triage, dispatch (sequential + paid fallback), 5-step gate, hub QR/OTP, containers, Schedule-II records, audit chain verified daily, WhatsApp-first comms, Ops console.
- **Out:** Tier 2 households (sealed goods only, behind a flag), volunteers, resale, payments beyond a manual ledger.
- Weigh every lot. Measure claim rate, completion rate, cost per meal, hub acceptance, listing-to-hub time, rejection reasons.
- **Exit criteria:** completion at or above 90%; zero food-safety incidents; hub acceptance at or above 95%; median listing-to-hub time within the safe window with margin; all-in cost trending to roughly Rs 5-8 per meal (estimate) for large lots; audit chain verified clean for every day of the pilot.
- **Stop / pivot signals:** any incident traced to a gate failure; donors do not repeat; hubs cannot absorb the evening peak; cost per meal above the cost of buying fresh meals.

### Phase 2: city-wide hub network (months 5-9)
- 40-60 donors, 12-15 hubs across the city, regional aggregator coverage, dispatcher tooling and alerting, container pool with wash hubs and swap runs.
- Tier 2 **sealed-goods** channel with staffed drop points; volunteer class for packaged/dry goods only.
- Subscription pricing for Tier 1 sites; per-km courier cost sponsored through an established partner NGO (CSR); ESG/diversion reports. Sell documented diversion, not "compliance".
- Regional-language UI, WhatsApp templates in the approved categories, DPDP notices and consent flows ready before the main obligations apply (about May 2027).

### Phase 3: multi-city
- Playbook for tier-2/3 cities around banquet halls and caterers; municipal/ULB integration; advocacy for conditional donor immunity; resale only after a separate-entity legal review.

---

## 6. Production gaps (what the prototype does not do)

| Area | Prototype | Needs |
|---|---|---|
| Auth | Done: email + password (scrypt), HttpOnly session cookies, sign-up for donors / couriers / hubs, ops approval, per-IP and per-account rate limits | Phone-OTP login, device binding, MFA for ops; KYC via DigiLocker/PAN/UPI name match (avoid storing Aadhaar numbers) |
| Backend | Done: one Node.js process owns the state, the clock and the dispatch loop; SQLite snapshots; role-scoped state; same engine code as the browser | PostgreSQL/PostGIS, several instances behind a queue, idempotency keys, a proper job runner instead of a 1 s timer |
| Audit | Hash chain in memory, mirrored row by row into an insert-only SQLite table; the server restores from the mirror after a restart | External anchoring of the chain head (so the operator cannot rewrite both copies), retention policy |
| OTPs | Derived on the server from per-donor / per-hub keys; the donor OTP is shown only on the donor's screen and never sent to the courier | Server-issued, single-use, time-boxed codes, SMS via TRAI DLT or WhatsApp utility template |
| Vision | Quality measured; semantics simulated | Real model behind the same reject/flag-only contract |
| Camera integrity | Demo camera | In-app capture with signed metadata and device attestation |
| Maps/ETAs | Straight line x 1.35 | Routing API (Google Maps free tier / Ola Maps / Mappls), traffic |
| Fleet | Simulated paid fleet | Aggregator API integrations (Porter, Borzo and similar); confirm they allow cooked food and their liability terms |
| Payments | Ledger only | UPI payouts, TDS (new Income-tax Act s.393), state gig-worker fees, aggregator registration |
| Privacy | No beneficiary data by design | DPDP notices/consent for donors and couriers; retention and erasure; children's data rules |
| Languages | English | Hindi + regional languages, low-end Android, offline PWA |
| Hardware | Photo of thermometer | Calibrated probes, ice-point checks, hub temperature loggers |
| Legal | Notes in UI | Lawyer-reviewed declaration text, SOPs, insurance, SFDO registration |

---

## 7. Guardrail traceability

| Guardrail (from the brief) | Where it is enforced | Test (`tests/engine.test.js`) |
|---|---|---|
| No blanket liability waiver; truthful declaration up to handover | `createListing` (mandatory attestation, text hash logged) | attestation is mandatory |
| Custody record, not a liability shield | Schedule-II lock + UI/audit wording | happy path: custody transfers... |
| Non-skippable 5-step gate | `gateSubmit` enforces order server-side | gate steps cannot be skipped |
| Live thermometer photo next to the container | `PHOTO_NOT_LIVE / STALE / MISMATCH` | thermometer photo must be live, fresh... |
| Accountability for bad checks | `flagCourier`, `flagDonor`, bans, payout freeze | three flags ban...; implausible temperature change... |
| Zero beneficiary filming / hub-level proof | No beneficiary entity; hub QR + OTP + sealed-container photo; aggregate headcount only | full delivery...; schemas match real objects |
| Tier 1 fast listing (< 30 s) | Templates + 3 inputs in the donor UI | manual flow in the browser |
| Tier 2 restrictions, questionnaire, AI triage, reliability | `triageListing`, `analyzePhotos`, `donorScore` | Tier 2 cannot list cooked food; AI triage can reject or review but never approve |
| Auto-reassignment (2 min) | `expireOffers` + `makeOffers` | offer timeout after 2 minutes... |
| Shelf-life decay guard on every reassignment | `reassign` -> `decayGuard` first | re-assignment recomputes the safe window; decay guard aborts... |
| Returnable containers with QR IDs | `ContainerAsset` lifecycle | containers follow the wash loop... |
| Hub fraud proofing (geofence, rotating QR, OTP, photo; payout only after all) | `hubCheckin`, `hubConfirm` | hub check-in needs geofence and a valid, unexpired rotating QR |
| Paid vs volunteer separation | Courier class rules + payout kinds | volunteers without a kit are never offered cooked food |
