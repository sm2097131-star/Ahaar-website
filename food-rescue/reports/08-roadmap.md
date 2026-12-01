# Roadmap

Ordered by what a first real deployment would run into. Each item says why it is where it is.

1. **Archive finished work out of the live state.** Move closed listings and old audit entries (older than a month, say) into their own SQLite tables, keep only a summary and the chain head in memory, and serve history from the tables on demand. *Why first:* saving is the first thing to degrade (737 ms at 4,001 listings, measured) and it blocks every request while it runs. It also shrinks backups and start-up time.
2. **Stronger evidence.** Photos are taken in-app and stored with a server timestamp and hash, but a machine cannot read the thermometer in them and a modified phone could still send a faked image. Options: a Bluetooth thermometer that reports its reading itself, device attestation, or routine spot checks by ops against the stored photos. *Why:* every other control assumes the safety gate's evidence is true. This cannot be fixed on the server alone.
3. **Compute the hub's QR and receipt codes on the server,** as the donor's handover code already is, so a hub manager's browser never holds the hub key. *Why:* it removes the one place a key is handed to a person's device; the cost is carrying the rotating code in the polling response.
4. **Anchor the audit chain's head outside the operator's control.** Publish the head hash daily to a public transparency log or a second account. *Why:* turns "tamper-evident against everyone but the operator" into "against everyone". The export endpoint already produces the value.
5. **Email or SMS.** Password reset, sign-in alerts, courier offers and receipts when the app is closed (courier offers need push or SMS to be useful at all outside demo). *Why:* the operator tool is the only recovery path today.
6. **Second factor for ops accounts.** TOTP is enough. *Why:* the ops account can approve hubs and couriers and disable others.
7. **Move rate-limit state and sessions' hot path out of process memory** (or to a small shared store) only if a second server process is ever needed. *Why last among the hardening items:* a single process is the design; this matters only if that changes.
8. **Camera scanning of the hub QR** (today it is typed from under the code), a real routing service instead of straight lines times 1.35, and a real vision model for seal and label checks.
9. **Run the browser end-to-end against the real server in CI,** and publish the report from every build. *Why:* the screens are the one layer without automated tests.

## Deliberately not planned

* A database server and several processes. One process and SQLite suit a single city cluster; the cost is a hard ceiling that item 1 raises, and a restart gap of a second or two.
* Storing any data about the people who eat the food. There is no recipient camera, QR or ID by design; proof of delivery is at the hub and hubs report an aggregate headcount.
* Treating the static (Vercel) copy as a product. It is a showable demo.
