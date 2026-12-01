// Builds the JSON the browser receives: the engine state, cut down to what one signed-in user may see.
// The shapes match the full engine state, so the existing screens read it unchanged. Secrets (donor / hub keys that
// derive OTPs and QR tokens), password material, other people's private records and photo bytes are never included.
import { AS, LS } from './engine/statemachine.js';
import { forListing } from './engine/audit.js';
import { activeAssignment, donorOtp } from './engine/dispatch.js';
import { hubToken, otp4 } from './util.js';

// Never let engine objects leak server-only material into an API response.
export function scrub(data) {
  return JSON.parse(JSON.stringify(data ?? null, (k, v) => {
    if (k === 'secret' || k === 'otpCommit' || k === 'otpCode') return undefined;
    if (k === 'hubOtp' && v && typeof v === 'object' && 'hash' in v) return { issuedAt: v.issuedAt, attempts: v.attempts };
    return v;
  }));
}

const LIST_CAP = 150;
const ASSIGN_CAP = 150;
const AUDIT_TAIL = 300;
const byNewest = (a, b) => (b.createdAt ?? b.offeredAt ?? 0) - (a.createdAt ?? a.offeredAt ?? 0);
const isLive = (l) => ![LS.REJECTED, LS.CLOSED, LS.EXPIRED, LS.CANCELLED, LS.ABORTED, LS.DELIVERED].includes(l.status);

// ----- per-entity redaction -----
const donorPublic = (d) => ({ id: d.id, code: d.code, name: d.name, type: d.type, tier: d.tier, locality: d.locality, address: d.address, loc: d.loc, status: d.status });
const donorOwn = (d) => ({ ...d, secret: undefined });
const hubPublic = (h) => ({ ...h, secret: undefined, stats: { servedTotal: h.stats?.servedTotal ?? 0, coldChainLog: [] } });
const hubOwn = (h) => ({ ...h, secret: undefined }); // the hub key never leaves the server: the rotating code comes from GET /hub/qr and the receipt code from derived.otps
const courierPublic = (c) => ({ id: c.id, name: c.name, class: c.class, vehicle: c.vehicle, capacityKg: c.capacityKg, hasKit: c.hasKit, hasInsulated: c.hasInsulated, loc: c.loc, speedKmph: c.speedKmph, status: c.status, currentAssignmentId: c.currentAssignmentId, virtual: c.virtual });
const assignmentSafe = (a) => ({
  ...a,
  otpCommit: undefined,
  otpCode: undefined, // the donor's handover code: only the donor is ever shown it
  hubOtp: a.hubOtp ? { issuedAt: a.hubOtp.issuedAt, attempts: a.hubOtp.attempts } : undefined,
});

const pick = (obj, ids) => {
  const out = {};
  for (const id of ids) if (obj[id]) out[id] = obj[id];
  return out;
};
const byId = (arr) => Object.fromEntries(arr.map((x) => [x.id, x]));

export function buildSnapshot(rt, user, { demo, auditListing = null } = {}) {
  const s = rt.state;
  const role = user.role;
  const actor = user.actorId;
  const now = s.clock.now;

  let listings;
  let assignments;
  let donors;
  let couriers;
  let hubs;
  let containers;
  let audit;
  let notices;
  let ledger = [];
  let tickets = [];
  let billing = { subscriptions: {}, csrPool: { name: s.billing.csrPool.name, balance: 0, spent: 0 }, depositForfeitedInr: 0 };
  const derived = {};

  const visibleListings = (arr) => arr.sort(byNewest).slice(0, LIST_CAP);

  if (role === 'ops') {
    const all = Object.values(s.listings).sort(byNewest);
    const keep = new Set([...all.slice(0, 300), ...all.filter(isLive)].map((l) => l.id));
    listings = byId(all.filter((l) => keep.has(l.id)));
    assignments = byId(Object.values(s.assignments).filter((a) => keep.has(a.listingId)).map(assignmentSafe));
    donors = Object.fromEntries(Object.values(s.donors).map((d) => [d.id, donorOwn(d)]));
    couriers = s.couriers;
    hubs = Object.fromEntries(Object.values(s.hubs).map((h) => [h.id, { ...h, secret: undefined }]));
    containers = s.containers;
    const tail = s.audit.slice(-AUDIT_TAIL);
    const extra = auditListing && s.listings[auditListing] ? forListing(s, auditListing).filter((e) => e.seq < (tail[0]?.seq ?? Infinity)) : [];
    audit = [...extra, ...tail];
    notices = s.notices;
    ledger = s.ledger.slice(-300);
    tickets = s.tickets;
    billing = s.billing;
  } else if (role === 'donor') {
    const d = s.donors[actor];
    const mine = visibleListings(Object.values(s.listings).filter((l) => l.donorId === actor));
    const ids = new Set(mine.map((l) => l.id));
    const asg = Object.values(s.assignments).filter((a) => ids.has(a.listingId));
    listings = byId(mine);
    assignments = byId(asg.map(assignmentSafe));
    donors = { [d.id]: donorOwn(d) };
    couriers = Object.fromEntries(asg.map((a) => s.couriers[a.courierId]).filter(Boolean).map((c) => [c.id, courierPublic(c)]));
    hubs = Object.fromEntries(Object.values(s.hubs).map((h) => [h.id, hubPublic(h)]));
    const cids = new Set(mine.flatMap((l) => l.container?.containerIds || []));
    containers = Object.fromEntries(Object.values(s.containers).filter((c) => c.holder.id === actor || cids.has(c.id)).map((c) => [c.id, c]));
    audit = s.audit.filter((e) => e.listingId && ids.has(e.listingId)).slice(-600);
    notices = s.notices.filter((n) => n.role === 'donor' && n.id === actor);
    if (s.billing.subscriptions[actor]) billing.subscriptions[actor] = s.billing.subscriptions[actor];
    derived.otp = {};
    for (const l of mine) {
      const a = activeAssignment(s, l);
      if (a && a.state === AS.AT_PICKUP) derived.otp[l.id] = { otp: donorOtp(s, a), courier: s.couriers[a.courierId].name, step: a.gate.done };
    }
  } else if (role === 'courier') {
    const c = s.couriers[actor];
    const asg = Object.values(s.assignments).filter((a) => a.courierId === actor).sort((x, y) => (y.offeredAt ?? 0) - (x.offeredAt ?? 0)).slice(0, ASSIGN_CAP);
    const ids = new Set(asg.map((a) => a.listingId));
    assignments = byId(asg.map(assignmentSafe));
    listings = pick(s.listings, ids);
    donors = Object.fromEntries([...ids].map((id) => s.donors[s.listings[id].donorId]).filter(Boolean).map((d) => [d.id, donorPublic(d)]));
    couriers = { [c.id]: c };
    hubs = Object.fromEntries(Object.values(s.hubs).map((h) => [h.id, hubPublic(h)]));
    containers = {};
    audit = s.audit.filter((e) => e.listingId && ids.has(e.listingId)).slice(-600);
    notices = s.notices.filter((n) => n.role === 'courier' && n.id === actor);
    ledger = s.ledger.filter((x) => x.courierId === actor);
    if (demo) {
      derived.hubQr = {};
      derived.heardOtp = {};
      for (const a of asg) {
        if (a.state === AS.IN_TRANSIT && s.hubs[a.hubId]) derived.hubQr[a.hubId] = hubToken(s.hubs[a.hubId], now);
        const b = s.bots[a.id];
        if (a.state === AS.AT_HUB && (b?.hubOtp || b?.heardOtp)) derived.heardOtp[a.id] = b.hubOtp || b.heardOtp;
      }
    }
  } else {
    // hub
    const h = s.hubs[actor];
    const asg = Object.values(s.assignments).filter((a) => a.hubId === actor).sort((x, y) => (y.offeredAt ?? 0) - (x.offeredAt ?? 0)).slice(0, ASSIGN_CAP);
    const ids = new Set(asg.map((a) => a.listingId));
    assignments = byId(asg.map(assignmentSafe));
    listings = pick(s.listings, ids);
    donors = Object.fromEntries([...ids].map((id) => s.donors[s.listings[id].donorId]).filter(Boolean).map((d) => [d.id, donorPublic(d)]));
    couriers = Object.fromEntries(asg.map((a) => s.couriers[a.courierId]).filter(Boolean).map((c) => [c.id, courierPublic(c)]));
    hubs = Object.fromEntries(Object.values(s.hubs).map((x) => [x.id, x.id === actor ? hubOwn(x) : hubPublic(x)]));
    const cids = new Set(Object.values(listings).flatMap((l) => l.container?.containerIds || []));
    containers = Object.fromEntries(Object.values(s.containers).filter((c) => (c.holder.kind === 'hub' && c.holder.id === actor) || cids.has(c.id)).map((c) => [c.id, c]));
    audit = s.audit.filter((e) => e.listingId && ids.has(e.listingId)).slice(-600);
    notices = s.notices.filter((n) => n.role === 'hub' && n.id === actor);
    derived.otps = {};
    for (const a of asg) if (a.state === AS.AT_HUB && a.hubOtp) derived.otps[a.id] = a.hubOtp.code ?? otp4(h.secret, a.id + ':' + a.hubOtp.issuedAt);
  }

  const pipeline = {};
  for (const l of Object.values(s.listings)) pipeline[l.status] = (pipeline[l.status] || 0) + 1;

  const snap = {
    meta: { version: s.meta.version, mode: rt.mode },
    clock: { ...s.clock },
    serverTime: Date.now(),
    env: {
      ambientC: s.env.ambientC,
      autopilot: s.env.autopilot,
      faults: { thermometerFails: !!s.env.faults?.thermometerFails, ignoreCouriers: s.env.faults?.ignoreCouriers || [] },
      tamper: s.env.tamper ? { seq: s.env.tamper.seq } : null,
    },
    org: s.org,
    cityName: s.cityName,
    partners: s.partners,
    donors, couriers, hubs, containers, listings, assignments,
    audit, notices, tickets, ledger, billing,
    stats: s.stats,
    pipeline,
    derived,
    photos: {}, bots: {}, outbox: {},
  };
  if (role === 'ops') snap.auditMeta = rt.chain();
  return snap;
}
