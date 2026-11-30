# Ahaar: surplus food rescue prototype

A working, no-build prototype of a hyperlocal surplus-food dispatch platform for Indian cities, plus the technical blueprint. Everything runs in the browser: the "backend" is a role-based API facade over a pure engine, so it can be swapped for a real server without touching the screens.

**Name** Ahaar (Hindi for food; not trademark- or domain-checked). **All businesses, hubs, people, licence numbers and history are fictional.**

## Run it

```bash
python3 serve.py          # from this folder; opens on http://localhost:5173
```

Any static server works (ES modules need `http://`, not `file://`). `serve.py` just disables caching so edits show on reload.

- App: <http://localhost:5173/>
- Engine tests (44, run in the browser): <http://localhost:5173/tests/index.html>

## Try it in 2 minutes

1. **Overview -> "Run the main demo".** A banquet donates 90 portions of hot biryani. Dispatch offers it to the best paid/NGO courier, autopilot actors run the 5-step safety scan, custody transfers, the hub inspects and issues its OTP, delivery closes. Watch it in **Ops -> Live**; read every event in **Ops -> Audit**.
2. **Other scenarios** (Overview): courier ignores the offer (auto re-assignment), hub closes mid-route (re-route), shelf-life decay guard (aborts to composting), Tier 2 household with sealed goods, heatwave (the same dish is refused at 38 C).
3. **Drive it yourself.** Use "Acting as" in the top bar: list food as a donor, accept as a courier (pause the clock or use x1 so the 2-minute offer timer does not outrun you; "+5 min" skips travel), then switch to the hub.
4. **Break it on purpose.** As the courier: type 64 C but let the demo camera show 58 C (rejected), pick "Choose from gallery" (rejected), skip a step (the server refuses), give a wrong OTP three times (locked). Tick "Network down" in the clock bar and complete the scan offline; untick it to watch the outbox sync. In **Ops -> Audit** press "Tamper demo" and see the hash chain break at that entry.

## What is in the box

| Path | Purpose |
|---|---|
| `docs/BLUEPRINT.md` | The five deliverables: architecture and state machine, data model, dispatch algorithm (pseudocode), role-based API + failure handling, phased rollout. Read section 0 first: where the build deliberately differs from the brief and why. |
| `docs/schemas/*.schema.json` | JSON Schemas for Donor, SurplusListing, SafetyAuditLog, CourierAssignment, VerifiedHub, ContainerAsset (validated against live objects in the tests). |
| `js/engine/risk.js` | Rule-based triage, safety clocks, temperature checks (food-safety rules as code). |
| `js/engine/dispatch.js` | Matching, offers, timeouts, paid fallback, no-show, hub re-route, decay guard. |
| `js/engine/workflow.js` | Listing intake, 5-step gate, custody, hub receipt, containers, flags, offline sync. |
| `js/engine/audit.js` | SHA-256 hash-chained audit log. |
| `js/api.js` | Role-based routes with ownership checks (the seam to a real backend). |
| `js/sim.js` | Sped-up clock, courier movement, autopilot actors, demo scenarios. |
| `js/views/*` | Donor, Courier, Hub, Ops screens. |
| `tests/` | 44 engine/API/schema tests. |

## Principles baked in

- **Custody record, not a liability shield.** Under the 2019 Surplus Food Regulations the donor (Reg 4(3)) and the distribution organisation (Reg 5) both keep their duties after handover. The log is an evidence trail and the UI says so.
- **Time, temperature, source, seal.** There is no "poison check". Carriers can refuse food; they never certify it.
- **AI can only reject or flag.** Never approve.
- **No beneficiary data.** No recipient camera, QR or ID. Proof of delivery is at the hub; hubs report an aggregate headcount.
- **Paid logistics for time-critical food;** volunteers only for sealed or dry goods.

## What is simulated

AI photo triage (image quality is measured for real; seal/label/banned-item detection is a demo selector), the paid-fleet API, messaging, payments, GPS, the camera and OTP issuance. Costs and prices are planning estimates. See `docs/BLUEPRINT.md` section 6 for the production gap list.

## Before any real pickup

Get an Indian food-law and labour-law lawyer to review the declaration text, SFDO registration, platform liability, courier classification and insurance, and have a food-safety professional review `js/config.js` (numbers marked "design" are product choices, not regulations).
