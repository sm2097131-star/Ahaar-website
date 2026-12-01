// Role-based API facade. The UI talks to the engine only through `request(...)`, so role checks and ownership
// rules are enforced exactly as a real HTTP backend would. Swap this module for fetch() calls to move to a server.
//   request(state, ctx, 'METHOD /path', body, now) -> { status, data } | { status, error:{code,message,...} }
import { CFG } from './config.js';
import { MIN, hubQrPayload, hubToken, uid } from './util.js';
import { ApiError, LS, AS, AS_LIVE } from './engine/statemachine.js';
import { verifyChain, forListing } from './engine/audit.js';
import { buildLabel, buildScheduleII, scheduleIICsv } from './engine/records.js';
import * as W from './engine/workflow.js';
import * as Dsp from './engine/dispatch.js';
import * as Acc from './engine/accounts.js';

const routes = [];
function route(spec, roles, summary, handler, status = 200) {
  const [method, path] = spec.split(' ');
  const keys = [];
  const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ spec, method, path, re, keys, roles, summary, handler, status });
}

export function request(s, ctx, spec, body, now) {
  const [method, path] = spec.split(' ');
  const r = routes.find((x) => x.method === method && x.re.test(path));
  if (!r) return { status: 404, error: { code: 'NO_ROUTE', message: `No route ${spec}` } };
  if (!r.roles.includes(ctx.role)) return { status: 403, error: { code: 'FORBIDDEN', message: `Role "${ctx.role}" cannot call ${r.spec}` } };
  const m = path.match(r.re);
  const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
  try {
    const data = r.handler({ s, ctx, now, params, body: body || {} });
    return { status: r.status, data };
  } catch (e) {
    if (e instanceof ApiError) return { status: e.status, error: { code: e.code, message: e.message, ...(e.extra || {}) } };
    throw e;
  }
}

export const ROUTE_TABLE = () => routes.map((r) => ({ spec: r.spec, roles: r.roles, summary: r.summary }));

// ---------- ownership helpers ----------
const own = (s, ctx, id) => {
  const l = s.listings[id];
  if (!l || l.donorId !== ctx.id) throw new ApiError(404, 'NOT_FOUND', 'Listing not found');
  return l;
};
const mine = (s, ctx, id) => {
  const a = s.assignments[id];
  if (!a || a.courierId !== ctx.id) throw new ApiError(a ? 403 : 404, a ? 'NOT_YOUR_JOB' : 'NOT_FOUND', a ? 'This job belongs to another courier.' : 'Assignment not found');
  return a;
};
const hubOf = (s, ctx, id) => {
  const a = s.assignments[id];
  if (!a) throw new ApiError(404, 'NOT_FOUND', 'Delivery not found');
  if (a.hubId !== ctx.id) throw new ApiError(403, 'NOT_YOUR_DELIVERY', 'This delivery is not addressed to your hub.');
  return a;
};

// ============ donor ============
route('POST /donor/listings/preview', ['donor'], 'Dry-run triage for a draft listing (no state change)', ({ s, ctx, now, body }) => {
  const { listing, triage, ai } = W.buildDraft(s, ctx.id, body, now);
  return { triage, ai, label: buildLabel(listing, s.donors[ctx.id]) };
});
route('POST /donor/listings', ['donor'], 'Create a listing: attest, triage, queue for dispatch', ({ s, ctx, now, body }) => W.createListing(s, ctx.id, body, now), 201);
route('GET /donor/listings', ['donor'], 'List own listings', ({ s, ctx }) => Object.values(s.listings).filter((l) => l.donorId === ctx.id).sort((a, b) => b.createdAt - a.createdAt));
route('GET /donor/listings/:id', ['donor'], 'One own listing + its audit trail', ({ s, ctx, params }) => ({ listing: own(s, ctx, params.id), audit: forListing(s, params.id) }));
route('POST /donor/listings/:id/cancel', ['donor'], 'Cancel before custody transfers', ({ s, ctx, now, params }) => W.cancelListing(s, params.id, ctx.id, now));
route('GET /donor/listings/:id/otp', ['donor'], 'Handover OTP; only revealed while the courier is at the pickup point', ({ s, ctx, params }) => {
  const l = own(s, ctx, params.id);
  const a = Dsp.activeAssignment(s, l);
  if (!a || a.state !== AS.AT_PICKUP) throw new ApiError(409, 'COURIER_NOT_AT_PICKUP', 'The OTP is shown once the courier arrives and completes the safety scan.');
  return { otp: Dsp.donorOtp(s, a), courier: s.couriers[a.courierId].name, step: a.gate.done };
});
route('GET /donor/listings/:id/records', ['donor'], 'Reg 6(3) label + Schedule-II record', ({ s, ctx, params }) => {
  const l = own(s, ctx, params.id);
  const a = s.assignments[l.activeAssignmentId];
  return { label: l.label, scheduleII: buildScheduleII(s, l, a, s.hubs[l.currentHubId]) };
});
route('POST /donor/templates', ['donor'], 'Add a dish to the saved menu (Tier 1 quick listing)', ({ s, ctx, body }) => Acc.addTemplate(s, ctx.id, body), 201);
route('POST /donor/templates/:id/delete', ['donor'], 'Remove a saved dish', ({ s, ctx, params }) => Acc.removeTemplate(s, ctx.id, params.id));

// ============ courier ============
route('POST /courier/availability', ['courier'], 'Go online / offline', ({ s, ctx, body }) => {
  const c = s.couriers[ctx.id];
  if (c.banned) throw new ApiError(403, 'COURIER_BANNED', 'Account is banned.');
  if (c.currentAssignmentId) throw new ApiError(409, 'ON_A_JOB', 'Finish your current job first.');
  c.status = body.available ? 'available' : 'offline';
  return c;
});
route('GET /courier/offers', ['courier'], 'Live offers for this courier', ({ s, ctx, now }) => Object.values(s.assignments).filter((a) => a.courierId === ctx.id && a.state === AS.OFFERED && now < a.expiresAt));
route('POST /courier/assignments/:id/accept', ['courier'], 'Accept an offer', ({ s, ctx, now, params }) => { mine(s, ctx, params.id); return Dsp.acceptOffer(s, params.id, now); });
route('POST /courier/assignments/:id/decline', ['courier'], 'Decline an offer', ({ s, ctx, now, params }) => { mine(s, ctx, params.id); return Dsp.declineOffer(s, params.id, now); });
route('POST /courier/assignments/:id/depart', ['courier'], 'Start the trip to the donor', ({ s, ctx, now, params }) => { mine(s, ctx, params.id); return Dsp.departPickup(s, params.id, now); });
route('POST /courier/assignments/:id/arrive', ['courier'], 'Arrive at the pickup (geofenced)', ({ s, ctx, now, params }) => { mine(s, ctx, params.id); return Dsp.arrivePickup(s, params.id, now); });
route('POST /courier/assignments/:id/cancel', ['courier'], 'Cancel before custody (penalised if mid-route)', ({ s, ctx, now, params, body }) => { mine(s, ctx, params.id); return Dsp.courierCancel(s, params.id, body.reason || 'unspecified', now); });
route('POST /courier/assignments/:id/gate/:step', ['courier'], 'Submit one step of the 5-step safety gate (ordered, non-skippable)', ({ s, ctx, now, params, body }) => { mine(s, ctx, params.id); return W.gateSubmit(s, params.id, Number(params.step), body, now); });
route('POST /courier/assignments/:id/thermometer-failure', ['courier'], 'Report a failed IR thermometer (opens an ops ticket)', ({ s, ctx, now, params }) => { mine(s, ctx, params.id); return W.reportThermometerFailure(s, params.id, now); });
route('POST /courier/assignments/:id/reject-pickup', ['courier'], 'Refuse an unsafe pickup (diverts the food)', ({ s, ctx, now, params, body }) => { mine(s, ctx, params.id); return W.rejectAtPickup(s, params.id, body.code || 'red_flag', now); });
route('POST /courier/assignments/:id/incident', ['courier'], 'Report a problem while holding custody (ops ticket + diversion)', ({ s, ctx, now, params, body }) => { mine(s, ctx, params.id); return W.reportIncident(s, params.id, body.text || 'incident', now); });
route('POST /courier/assignments/:id/hub/checkin', ['courier'], 'Geofence + rotating hub QR check-in', ({ s, ctx, now, params, body }) => { mine(s, ctx, params.id); return W.hubCheckin(s, params.id, body, now); });
route('POST /courier/assignments/:id/hub/confirm', ['courier'], 'Hub OTP + live photo of sealed containers', ({ s, ctx, now, params, body }) => { mine(s, ctx, params.id); return W.hubConfirm(s, params.id, body, now); });
route('POST /courier/assignments/:id/diverted', ['courier'], 'Confirm hand-over to the valorisation partner after an abort', ({ s, ctx, now, params }) => { mine(s, ctx, params.id); return Dsp.confirmDiverted(s, params.id, now); });
route('POST /courier/sync', ['courier'], 'Flush the offline outbox (ordered; stops at the first conflict)', ({ s, ctx, now, body }) => W.syncOutbox(s, ctx.id, body.ops || [], now));

// ============ hub ============
route('GET /hub/qr', ['hub'], 'Current rotating hub QR payload', ({ s, ctx, now }) => {
  const h = s.hubs[ctx.id];
  const slot = CFG.qr.slotSec * 1000;
  return { payload: hubQrPayload(h, now), token: hubToken(h, now), expiresAt: (Math.floor(now / slot) + 1) * slot };
});
route('POST /hub/status', ['hub'], 'Set open / full / closed', ({ s, ctx, now, body }) => {
  if (body.status !== 'closed' && !s.hubs[ctx.id]?.registration?.verified) throw new ApiError(403, 'HUB_NOT_VERIFIED', 'Ops must verify your registrations and visit your site before you can open for deliveries.');
  return W.hubSetStatus(s, ctx.id, body.status, now);
});
route('GET /hub/inbound', ['hub'], 'Deliveries heading to this hub', ({ s, ctx }) => Object.values(s.assignments).filter((a) => a.hubId === ctx.id && [AS.ACCEPTED, AS.EN_ROUTE, AS.AT_PICKUP, AS.IN_TRANSIT, AS.AT_HUB].includes(a.state)));
route('POST /hub/deliveries/:id/inspect', ['hub'], 'Inspect seals + arrival temperature; accept or reject', ({ s, ctx, now, params, body }) => { hubOf(s, ctx, params.id); return W.hubInspect(s, ctx.id, params.id, body, now); });
route('POST /hub/deliveries/:id/otp', ['hub'], 'Issue the single-use receipt OTP (shown only to the hub manager)', ({ s, ctx, now, params }) => { hubOf(s, ctx, params.id); return W.hubIssueOtp(s, ctx.id, params.id, now); });
route('POST /hub/listings/:id/served', ['hub'], 'Record aggregate portions served (no beneficiary data)', ({ s, ctx, now, params, body }) => W.hubRecordServed(s, ctx.id, params.id, body.count, now));
route('POST /hub/containers/:id/:action', ['hub'], 'Container lifecycle at the hub: emptied, washed', ({ s, ctx, now, params, body }) => {
  const c = s.containers[params.id];
  if (!c || c.holder.id !== ctx.id) throw new ApiError(403, 'NOT_YOUR_CONTAINER', 'Container is not at your hub.');
  return W.containerAction(s, params.id, params.action, body, 'hub:' + ctx.id, now);
});

// ============ ops ============
route('GET /ops/overview', ['ops'], 'KPIs, queues and flags', ({ s }) => overview(s));
route('GET /ops/audit', ['ops'], 'Hash-chained safety audit log (one listing, or the latest `limit` entries)', ({ s, body }) => (body.listingId ? forListing(s, body.listingId) : s.audit.slice(-(Math.min(2000, Number(body.limit)) || 500))));
route('POST /ops/audit/verify', ['ops'], 'Verify the audit hash chain', ({ s }) => verifyChain(s.audit));
route('POST /ops/listings/:id/review', ['ops'], 'Human review of a Tier 2 listing', ({ s, now, params, body }) => W.reviewListing(s, params.id, body.decision, 'ops', body.note, now));
route('POST /ops/couriers/:id/ban', ['ops'], 'Ban or unban a courier', ({ s, now, params, body }) => W.banCourier(s, params.id, body.ban !== false, 'ops', now));
route('POST /ops/couriers/:id/approve', ['ops'], 'Approve (or revoke) a self-registered courier after the hygiene module', ({ s, now, params, body }) => Acc.approveCourier(s, params.id, body.approve !== false, 'ops', now, body.class));
route('POST /ops/hubs/:id/verify', ['ops'], 'Verify (or revoke) a hub after registrations check and site visit', ({ s, now, params, body }) => Acc.verifyHub(s, params.id, body.verified !== false, 'ops', now, body.siteVisit));
route('POST /ops/donors/:id/tier', ['ops'], 'Set a donor to Tier 1 (licensed kitchen, FSSAI licence number) or back to Tier 2', ({ s, now, params, body }) => Acc.setDonorTier(s, params.id, body, 'ops', now));
route('POST /ops/partners', ['ops'], 'Add a composting / biogas diversion partner', ({ s, now, body }) => Acc.addPartner(s, body, 'ops', now), 201);
route('POST /ops/partners/:id/delete', ['ops'], 'Remove a diversion partner (at least one must remain)', ({ s, now, params }) => Acc.removePartner(s, params.id, 'ops', now));
route('POST /ops/containers/issue', ['ops'], 'Issue returnable containers to a donor', ({ s, now, body }) => Acc.issueContainers(s, body, 'ops', now), 201);
route('POST /ops/org', ['ops'], 'Set the registered organisation name and address printed on the records', ({ s, now, body }) => Acc.setOrg(s, body, 'ops', now));
route('POST /ops/tickets/:id/resolve', ['ops'], 'Resolve a ticket', ({ s, now, params, body }) => W.resolveTicket(s, params.id, body.resolution, 'ops', now));
route('POST /ops/containers/:id/:action', ['ops'], 'Container actions: return_to_donor, lost', ({ s, now, params, body }) => W.containerAction(s, params.id, params.action, body, 'ops:ops', now));
route('GET /ops/reports/schedule-ii', ['ops'], 'Schedule-II records (CSV text)', ({ s }) => scheduleIICsv(Object.values(s.listings).filter((l) => l.scheduleII?.lockedAt).map((l) => buildScheduleII(s, l, s.assignments[l.activeAssignmentId] || Object.values(s.assignments).find((a) => a.listingId === l.id && a.custody), s.hubs[l.currentHubId]))));
route('GET /ops/reports/esg', ['ops'], 'ESG / waste-diversion summary for subscribers', ({ s }) => esgReport(s));
route('GET /meta/routes', ['donor', 'courier', 'hub', 'ops'], 'This route table', () => ROUTE_TABLE());

export function overview(s) {
  const L = Object.values(s.listings);
  const by = (st) => L.filter((l) => l.status === st).length;
  return {
    live: L.filter((l) => [LS.QUEUED, LS.OFFERED, LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP, LS.IN_TRANSIT, LS.AT_HUB].includes(l.status)).length,
    review: by(LS.REVIEW),
    delivered: by(LS.DELIVERED) + by(LS.CLOSED),
    aborted: by(LS.ABORTED),
    openTickets: s.tickets.filter((t) => t.status === 'open').length,
    chain: s.auditMeta || verifyChain(s.audit), // the server sends a pre-verified summary instead of the whole log
  };
}

export function esgReport(s) {
  const done = Object.values(s.listings).filter((l) => [LS.DELIVERED, LS.CLOSED].includes(l.status));
  const containers = Object.values(s.containers);
  return {
    period: 'demo session + seeded history',
    portionsRescued: s.stats.mealsTotal,
    kgRescued: s.stats.kgTotal,
    rescues: s.stats.rescues,
    abortedAndDiverted: s.stats.abortedDiverted,
    thisSession: { rescues: done.length, portions: done.reduce((n, l) => n + l.portions, 0), kg: Math.round(done.reduce((n, l) => n + l.qtyKg, 0) * 10) / 10 },
    containerCycles: containers.reduce((n, c) => n + c.cycles, 0),
    complianceRecords: Object.values(s.listings).filter((l) => l.scheduleII?.lockedAt).length,
    auditChainHead: (s.auditMeta || verifyChain(s.audit)).head || null,
    note: 'Diversion data for documentation. Donation is not recognised as compliance under the Solid Waste Management Rules 2026. CO2e is not computed: it needs an approved emission factor.',
  };
}
