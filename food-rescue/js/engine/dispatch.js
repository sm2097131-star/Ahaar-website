// Hyperlocal dispatch + auto-reassignment engine.
//   * proximity / capacity / safe-window matching of couriers and hubs
//   * sequential offers (2-minute timeout) that widen to a wave when the safety window is tight
//   * paid-fleet fallback, no-show detection, mid-route hub re-routing
//   * shelf-life decay guard: every (re)assignment recomputes remaining safe time and aborts to a
//     waste-valorisation partner if the food can no longer reach a hub in time
// All functions mutate the plain-JSON `state` and write the audit chain; `now` is always passed in.
import { CFG } from '../config.js';
import { MIN, uid, etaMin, roadKm, distM, sha256, otp4, round1, randomDigits } from '../util.js';
import { append } from './audit.js';
import { LS, AS, AS_LIVE, ApiError, transition } from './statemachine.js';
import { CATEGORIES } from './risk.js';
import { courierAdjust, donorStrike } from './reliability.js';

const D = CFG.dispatch;

// ---------- helpers ----------
export const effectiveDeliverBy = (l) => Math.min(l.triage.clock.deliverBy, l.deliverByOverride ?? Infinity);
export const isTimeCritical = (l) => l.triage?.clock?.kind && l.triage.clock.kind !== 'none';
export const activeAssignment = (s, l) => {
  const a = s.assignments[l.activeAssignmentId];
  return a && AS_LIVE.has(a.state) ? a : null;
};
export const assignmentsOf = (s, listingId) => Object.values(s.assignments).filter((a) => a.listingId === listingId);
// The handover code is random and kept only in server state (a.otpCode). Older assignments have none: they fall back to the old derivation.
export const donorOtp = (s, a) => a.otpCode ?? otp4(s.donors[s.listings[a.listingId].donorId].secret, a.id);

export function notify(s, role, id, text, now, level = 'info') {
  s.notices.push({ at: now, role, id, text, level });
  if (s.notices.length > 120) s.notices.shift();
}

function freeCourier(s, a) {
  const c = s.couriers[a.courierId];
  if (c && c.currentAssignmentId === a.id) {
    c.currentAssignmentId = null;
    if (!c.banned && c.status === 'busy') c.status = 'available';
  }
}

export function releaseContainers(s, l, dirty) {
  for (const cid of l.container?.containerIds || []) {
    const c = s.containers[cid];
    if (!c) continue;
    c.state = dirty ? 'needs_wash' : 'clean_with_donor';
    if (!dirty) c.holder = { kind: 'donor', id: l.donorId };
    c.listingId = null;
    c.sealNo = null;
  }
}

// ---------- hubs ----------
export function pickHub(s, l, from, now, opts = {}) {
  const { exclude = [], lead = 0, speedKmph = D.defaultSpeedKmph } = opts;
  const req = l.triage.requirements;
  const cat = CATEGORIES[l.category];
  const deliverBy = effectiveDeliverBy(l);
  const critical = isTimeCritical(l);
  const rows = [];
  for (const hub of Object.values(s.hubs)) {
    if (exclude.includes(hub.id)) continue;
    const why = [];
    if (hub.status !== 'open') why.push(`hub is ${hub.status}`);
    if (hub.capacity.used + l.portions > hub.capacity.portionsPerDay) why.push('not enough capacity today');
    if (cat?.cooked && !hub.caps.acceptsCooked) why.push('does not accept cooked food');
    if (req.hub.canReheat && !hub.caps.canReheat) why.push('cannot reheat');
    if (req.hub.coldRoom && !hub.caps.coldRoom) why.push('no cold room');
    if (l.vegStatus && l.vegStatus !== 'veg' && !hub.caps.diet.includes('nonveg')) why.push('vegetarian-only hub');
    const eta = etaMin(from, hub.loc, speedKmph);
    if (critical && now + (lead + eta) * MIN > deliverBy) why.push('cannot arrive inside the safe window');
    const util = (hub.capacity.used + l.portions) / hub.capacity.portionsPerDay;
    rows.push({ hub, eta, why, score: eta + (1 - hub.acceptRate) * 20 + (util > 0.8 ? 8 : 0) });
  }
  const ok = rows.filter((r) => !r.why.length).sort((a, b) => a.score - b.score);
  return { best: ok[0]?.hub ?? null, eta: ok[0]?.eta ?? null, ranked: ok, rejected: rows.filter((r) => r.why.length) };
}

// ---------- couriers ----------
export function eligibleCouriers(s, l, now) {
  const donor = s.donors[l.donorId];
  const req = l.triage.requirements;
  const deliverBy = effectiveDeliverBy(l);
  const rows = [];
  for (const c of Object.values(s.couriers)) {
    if (c.class === 'aggregator' && !c.virtual) continue; // templates are only cloned by the fallback
    const why = [];
    if (c.banned) why.push('banned');
    if (c.status !== 'available' || c.currentAssignmentId) why.push('not available');
    if (l.declinedBy.includes(c.id)) why.push('declined or timed out earlier');
    if (!c.trainingDone) why.push('hygiene module not completed');
    if (req.courierClass === 'paid_or_ngo' && !['paid_fleet', 'ngo_team', 'aggregator'].includes(c.class)) why.push('high-risk food needs a paid or NGO courier');
    if (req.needsThermometer && !c.hasKit) why.push('no thermometer kit');
    if (req.needsInsulated && !c.hasInsulated) why.push('no insulated box');
    if (c.capacityKg < l.qtyKg) why.push(`capacity ${c.capacityKg} kg < ${l.qtyKg} kg`);
    const pickupEta = etaMin(c.loc, donor.loc, c.speedKmph);
    const hs = pickHub(s, l, donor.loc, now, { lead: pickupEta + D.handlingMin, speedKmph: c.speedKmph });
    let total = null;
    if (!hs.best) why.push('no hub reachable inside the window');
    else {
      total = pickupEta + D.handlingMin + hs.eta;
      if (isTimeCritical(l) && now + total * MIN > deliverBy) why.push('too slow for the safe window');
    }
    let score = 0;
    if (!why.length) {
      const slack = (deliverBy - (now + total * MIN)) / MIN;
      const bonus = { paid_or_ngo: { paid_fleet: 10, ngo_team: 12 }, kit: { paid_fleet: 6, ngo_team: 8, volunteer: 5 }, any: { volunteer: slack > 90 ? 14 : 3, paid_fleet: slack > 90 ? 2 : 8, ngo_team: 6 } }[req.courierClass]?.[c.class] ?? 0;
      score = 100 - Math.min(pickupEta, 40) * 1.5 + c.reliability.score * 0.25 + bonus + Math.min(10, slack / 10);
    }
    rows.push({ courier: c, ok: !why.length, why, pickupEta, total, hub: hs.best, score });
  }
  return rows.sort((a, b) => b.score - a.score);
}

export function payoutEstimate(c, km) {
  if (c.class === 'paid_fleet' || c.class === 'aggregator') return { kind: 'inr', amount: Math.round(CFG.payout.paidBaseInr + CFG.payout.paidPerKmInr * km), status: 'locked' };
  if (c.class === 'ngo_team') return { kind: 'credits', amount: CFG.payout.ngoCredits, status: 'locked' };
  return { kind: 'credits', amount: CFG.payout.volunteerCredits, status: 'locked' };
}

export function priorityOf(l, now) {
  const remain = (effectiveDeliverBy(l) - now) / MIN;
  const urgency = isTimeCritical(l) ? Math.min(60, 3600 / Math.max(remain + 10, 1)) : 5;
  const tierBoost = l.tier === 1 ? 25 : 0;
  const age = (now - (l.queuedAt ?? now)) / MIN;
  return tierBoost + urgency + Math.min(15, age * 0.5);
}

// ---------- offers ----------
export function makeOffers(s, l, now) {
  if (![LS.QUEUED, LS.OFFERED].includes(l.status)) return [];
  const live = assignmentsOf(s, l.id).filter((a) => a.state === AS.OFFERED);
  const remainingMin = (effectiveDeliverBy(l) - now) / MIN;
  const K = isTimeCritical(l) && remainingMin < D.criticalWindowMin ? D.topKCritical : D.topKNormal;
  if (live.length >= K) return [];
  const donor = s.donors[l.donorId];
  const cands = eligibleCouriers(s, l, now).filter((r) => r.ok && r.courier.class !== 'aggregator');
  const picks = cands.slice(0, K - live.length);
  const made = [];
  for (const r of picks) {
    const c = r.courier;
    const a = {
      id: uid(s, 'asg'),
      listingId: l.id,
      courierId: c.id,
      state: AS.OFFERED,
      offeredAt: now,
      expiresAt: now + D.offerTimeoutSec * 1000,
      pickupEtaMin: round1(r.pickupEta),
      totalEtaMin: round1(r.total),
      hubId: r.hub.id,
      payout: payoutEstimate(c, roadKm(c.loc, donor.loc) + roadKm(donor.loc, r.hub.loc)),
      gate: { done: 0, mismatches: 0 },
      otp: { attempts: 0 },
      events: [],
    };
    s.assignments[a.id] = a;
    l.offerCount += 1;
    made.push(a);
    append(s, { type: 'OFFER_SENT', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, assignmentId: a.id, data: { courierId: c.id, score: Math.round(r.score), pickupEtaMin: a.pickupEtaMin, hubId: a.hubId, timeoutSec: D.offerTimeoutSec, wave: K } }, now);
    notify(s, 'courier', c.id, `New pickup offer: ${l.title} (${l.portions} portions)`, now);
  }
  if (made.length && l.status === LS.QUEUED) transition(l, LS.OFFERED, now);
  if (!made.length && !live.length && (!l.noCourierLoggedAt || now - l.noCourierLoggedAt > 5 * MIN)) {
    l.noCourierLoggedAt = now;
    append(s, { type: 'NO_ELIGIBLE_COURIER', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, data: { considered: eligibleCouriers(s, l, now).map((r) => ({ id: r.courier.id, why: r.why })).slice(0, 8) } }, now);
  }
  return made;
}

function expireOffers(s, now) {
  const out = [];
  for (const a of Object.values(s.assignments)) {
    if (a.state !== AS.OFFERED || now < a.expiresAt) continue;
    const l = s.listings[a.listingId];
    a.state = AS.EXPIRED;
    const c = s.couriers[a.courierId];
    if (!c.virtual) courierAdjust(c, 'timeout');
    l.declinedBy.push(c.id);
    append(s, { type: 'OFFER_TIMEOUT', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, assignmentId: a.id, data: { courierId: c.id, afterSec: D.offerTimeoutSec } }, now);
    const stillLive = assignmentsOf(s, l.id).some((x) => x.state === AS.OFFERED);
    if (!stillLive && l.status === LS.OFFERED) {
      transition(l, LS.QUEUED, now);
      append(s, { type: 'REASSIGN_NEXT_IN_QUEUE', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, data: { reason: 'offer_timeout', attempts: l.offerCount } }, now);
    }
    out.push(a.id);
  }
  return out;
}

export function declineOffer(s, aid, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.OFFERED) throw new ApiError(409, 'OFFER_NOT_ACTIVE', 'This offer is no longer active.');
  const l = s.listings[a.listingId];
  a.state = AS.DECLINED;
  const c = s.couriers[a.courierId];
  courierAdjust(c, 'decline');
  l.declinedBy.push(c.id);
  append(s, { type: 'OFFER_DECLINED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, data: {} }, now);
  if (!assignmentsOf(s, l.id).some((x) => x.state === AS.OFFERED) && l.status === LS.OFFERED) transition(l, LS.QUEUED, now);
  return a;
}

export function acceptOffer(s, aid, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.OFFERED || now >= a.expiresAt) throw new ApiError(409, 'OFFER_NOT_ACTIVE', 'This offer expired or was taken by another courier.');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  if (![LS.QUEUED, LS.OFFERED].includes(l.status)) throw new ApiError(409, 'LISTING_NOT_AVAILABLE', `Listing is ${l.status}.`);
  if (c.banned) throw new ApiError(403, 'COURIER_BANNED', 'Account is banned.');
  if (c.currentAssignmentId) throw new ApiError(409, 'COURIER_BUSY', 'Finish your current job first.');
  const donor = s.donors[l.donorId];
  const hs = pickHub(s, l, donor.loc, now, { lead: a.pickupEtaMin + D.handlingMin, speedKmph: c.speedKmph });
  if (!hs.best) throw new ApiError(409, 'NO_HUB', 'No hub can take this food inside the safe window right now.');
  for (const o of assignmentsOf(s, l.id)) if (o.id !== a.id && o.state === AS.OFFERED) o.state = AS.SUPERSEDED;
  a.state = AS.ACCEPTED;
  a.acceptedAt = now;
  a.hubId = hs.best.id;
  a.otpCode = randomDigits(4); // single-use handover code; shown only to the donor, only while the courier is at the door
  l.currentHubId = hs.best.id;
  l.activeAssignmentId = a.id;
  if (l.status === LS.QUEUED) transition(l, LS.OFFERED, now);
  transition(l, LS.ASSIGNED, now);
  c.status = 'busy';
  c.currentAssignmentId = a.id;
  append(s, { type: 'OFFER_ACCEPTED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, data: { hubId: hs.best.id, etaMin: round1(a.totalEtaMin) } }, now);
  notify(s, 'donor', l.donorId, `${c.name} accepted your pickup (${l.title}).`, now);
  return a;
}

export function departPickup(s, aid, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.ACCEPTED) throw new ApiError(409, 'BAD_STATE', 'Accept the job first.');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  const donor = s.donors[l.donorId];
  a.state = AS.EN_ROUTE;
  a.departedAt = now;
  const eta = etaMin(c.loc, donor.loc, c.speedKmph);
  a.expectedArrivalAt = now + eta * MIN;
  a.etaPickupMin = round1(eta);
  transition(l, LS.EN_ROUTE, now);
  append(s, { type: 'COURIER_DEPARTED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, data: { etaMin: a.etaPickupMin } }, now);
  return a;
}

export function arrivePickup(s, aid, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.EN_ROUTE) throw new ApiError(409, 'BAD_STATE', 'Not en route.');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  const donor = s.donors[l.donorId];
  if (distM(c.loc, donor.loc) > D.geofenceM) throw new ApiError(422, 'OUTSIDE_GEOFENCE', `You must be within ${D.geofenceM} m of the pickup point.`);
  a.state = AS.AT_PICKUP;
  a.arrivedAt = now;
  transition(l, LS.AT_PICKUP, now);
  append(s, { type: 'COURIER_AT_PICKUP', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, data: {} }, now);
  notify(s, 'donor', l.donorId, `${c.name} has arrived. Share the handover OTP once they finish the safety scan.`, now, 'action');
  return a;
}

// ---------- failures -> re-assignment ----------
export function failAssignment(s, a, reason, now, penalty) {
  if (!AS_LIVE.has(a.state) && a.state !== AS.OFFERED) return;
  a.state = AS.FAILED;
  a.failReason = reason;
  const c = s.couriers[a.courierId];
  if (penalty && !c.virtual) {
    const r = courierAdjust(c, penalty);
    if (r === 'banned') append(s, { type: 'COURIER_BANNED', actor: { role: 'system', id: 'reliability' }, data: { courierId: c.id, reason: penalty } }, now);
  }
  freeCourier(s, a);
}

export function reassign(s, l, reason, now) {
  l.reassignCount += 1;
  l.activeAssignmentId = null;
  l.currentHubId = null;
  if (l.status !== LS.QUEUED) transition(l, LS.QUEUED, now);
  append(s, { type: 'REASSIGNED', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, data: { reason, reassignCount: l.reassignCount } }, now);
  const g = decayGuard(s, l, now);
  if (g.aborted) return null;
  return makeOffers(s, l, now);
}

export function courierCancel(s, aid, reason, now) {
  const a = s.assignments[aid];
  if (!a) throw new ApiError(404, 'NOT_FOUND', 'Assignment not found');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  if ([AS.IN_TRANSIT, AS.AT_HUB].includes(a.state)) throw new ApiError(409, 'CUSTODY_HELD', 'You hold custody. Use "Report a problem" so ops can divert the food safely.');
  if (![AS.ACCEPTED, AS.EN_ROUTE, AS.AT_PICKUP].includes(a.state)) throw new ApiError(409, 'BAD_STATE', 'Nothing to cancel.');
  const mid = a.state !== AS.ACCEPTED;
  failAssignment(s, a, 'courier_cancelled: ' + reason, now, mid ? 'cancel_midroute' : 'decline');
  l.declinedBy.push(c.id);
  append(s, { type: 'COURIER_CANCELLED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, data: { reason, midRoute: mid } }, now);
  reassign(s, l, 'courier_cancelled', now);
  return a;
}

// ---------- decay guard ----------
export function projectArrival(s, l, now) {
  const donor = s.donors[l.donorId];
  const a = activeAssignment(s, l);
  const hub = s.hubs[l.currentHubId];
  const c = a ? s.couriers[a.courierId] : null;
  switch (l.status) {
    case LS.QUEUED:
    case LS.OFFERED: {
      const hs = pickHub(s, l, donor.loc, now, { lead: 10 });
      if (!hs.best) return { arrival: Infinity, why: 'no hub can take it inside the window' };
      return { arrival: now + (10 + D.handlingMin + hs.eta) * MIN };
    }
    case LS.ASSIGNED:
    case LS.EN_ROUTE:
      if (!hub || !c) return { arrival: now };
      return { arrival: now + (etaMin(c.loc, donor.loc, c.speedKmph) + D.handlingMin + etaMin(donor.loc, hub.loc, c.speedKmph)) * MIN };
    case LS.AT_PICKUP:
      if (!hub || !c) return { arrival: now };
      return { arrival: now + (D.handlingMin + etaMin(donor.loc, hub.loc, c.speedKmph)) * MIN };
    case LS.IN_TRANSIT:
      if (!hub || !c) return { arrival: now };
      return { arrival: now + etaMin(c.loc, hub.loc, c.speedKmph) * MIN };
    default:
      return { arrival: now };
  }
}

export function decayGuard(s, l, now) {
  if (![LS.QUEUED, LS.OFFERED, LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP, LS.IN_TRANSIT].includes(l.status)) return { aborted: false };
  if (!isTimeCritical(l)) {
    if ([LS.QUEUED, LS.OFFERED].includes(l.status) && now > l.pickupBy) {
      expireListing(s, l, now);
      return { aborted: true, expired: true };
    }
    return { aborted: false };
  }
  const deliverBy = effectiveDeliverBy(l);
  const p = projectArrival(s, l, now);
  const late = p.arrival > deliverBy || now > l.triage.clock.safeUntil;
  if (!late) return { aborted: false, projectedArrival: p.arrival, deliverBy, slackMin: round1((deliverBy - p.arrival) / MIN) };
  abortListing(s, l, 'decay_guard', now, {
    projectedArrival: p.arrival === Infinity ? null : p.arrival,
    deliverBy,
    safeUntil: l.triage.clock.safeUntil,
    why: p.why || 'projected arrival is after the safe delivery deadline',
  });
  return { aborted: true };
}

export function expireListing(s, l, now) {
  for (const a of assignmentsOf(s, l.id)) if ([AS.OFFERED, ...AS_LIVE].includes(a.state)) failAssignment(s, a, 'listing_expired', now);
  transition(l, LS.EXPIRED, now);
  releaseContainers(s, l, false);
  append(s, { type: 'LISTING_EXPIRED', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, data: { pickupBy: l.pickupBy } }, now);
  notify(s, 'donor', l.donorId, `Listing "${l.title}" expired: no courier was available in time.`, now, 'warn');
}

export function nearestPartner(s, from) {
  return Object.values(s.partners).sort((a, b) => roadKm(from, a.loc) - roadKm(from, b.loc))[0];
}

export function abortListing(s, l, reason, now, details = {}) {
  const live = assignmentsOf(s, l.id).filter((a) => a.state === AS.OFFERED || AS_LIVE.has(a.state));
  const withCustody = live.find((a) => [AS.IN_TRANSIT, AS.AT_HUB].includes(a.state));
  const c = withCustody ? s.couriers[withCustody.courierId] : null;
  const from = c ? c.loc : s.donors[l.donorId].loc;
  const partner = nearestPartner(s, from);
  for (const a of live) {
    if (a === withCustody) {
      a.state = AS.FAILED;
      a.failReason = 'aborted: ' + reason;
      a.divertTo = partner.id; // courier keeps custody until the food is handed to the partner
    } else {
      failAssignment(s, a, 'aborted: ' + reason, now);
    }
  }
  const prevStatus = l.status;
  transition(l, LS.ABORTED, now);
  l.abortReason = reason;
  l.diversion = { partnerId: partner.id, at: now, reason, withCourierId: c?.id || null };
  l.activeAssignmentId = null;
  releaseContainers(s, l, [LS.AT_PICKUP, LS.IN_TRANSIT, LS.AT_HUB].includes(prevStatus));
  s.stats.abortedDiverted += 1;
  append(s, { type: reason === 'decay_guard' ? 'DECAY_GUARD_ABORT' : 'LISTING_ABORTED', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, data: { reason, partner: partner.name, ...details } }, now);
  notify(s, 'donor', l.donorId, `"${l.title}" could not be delivered safely and was diverted to ${partner.name}.`, now, 'warn');
  if (c) notify(s, 'courier', c.id, `Do NOT deliver to the hub. Hand the food to ${partner.name} (composting/biogas).`, now, 'action');
  return partner;
}

export function confirmDiverted(s, aid, now) {
  const a = s.assignments[aid];
  if (!a || !a.divertTo) throw new ApiError(409, 'BAD_STATE', 'No diversion pending.');
  a.divertDoneAt = now;
  const c = s.couriers[a.courierId];
  c.currentAssignmentId = null;
  if (!c.banned) c.status = 'available';
  const l = s.listings[a.listingId];
  append(s, { type: 'DIVERSION_CONFIRMED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, data: { partnerId: a.divertTo } }, now);
  return a;
}

// ---------- hubs closing / filling mid-route ----------
export function rerouteHub(s, l, now, why) {
  const a = activeAssignment(s, l);
  const c = a ? s.couriers[a.courierId] : null;
  const donor = s.donors[l.donorId];
  const from = l.status === LS.IN_TRANSIT && c ? c.loc : donor.loc;
  const old = l.currentHubId;
  const hs = pickHub(s, l, from, now, { exclude: [old], lead: l.status === LS.IN_TRANSIT ? 0 : 10, speedKmph: c?.speedKmph });
  if (!hs.best) {
    abortListing(s, l, 'no_hub_available', now, { hubWas: old, why });
    return null;
  }
  l.currentHubId = hs.best.id;
  if (a) a.hubId = hs.best.id;
  if (a) a.reroutes = (a.reroutes || 0) + 1;
  append(s, { type: 'HUB_REROUTED', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, assignmentId: a?.id, data: { from: old, to: hs.best.id, why, etaMin: round1(hs.eta) } }, now);
  if (c) notify(s, 'courier', c.id, `Hub changed to ${hs.best.name} (${why}). Navigate there instead.`, now, 'action');
  notify(s, 'donor', l.donorId, `Destination hub changed to ${hs.best.name}.`, now);
  return hs.best;
}

function hubGuard(s, l, now) {
  if (![LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP, LS.IN_TRANSIT].includes(l.status) || !l.currentHubId) return;
  const hub = s.hubs[l.currentHubId];
  if (hub.status === 'open' && hub.capacity.used + l.portions <= hub.capacity.portionsPerDay) return;
  rerouteHub(s, l, now, hub.status !== 'open' ? `hub ${hub.status}` : 'hub at capacity');
}

// ---------- no-shows ----------
function noShowGuards(s, now) {
  for (const a of Object.values(s.assignments)) {
    const l = s.listings[a.listingId];
    if (a.state === AS.ACCEPTED && now - a.acceptedAt > D.departGraceMin * MIN) {
      failAssignment(s, a, 'did_not_depart', now, 'no_depart');
      l.declinedBy.push(a.courierId);
      append(s, { type: 'COURIER_NO_DEPART', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, assignmentId: a.id, data: { courierId: a.courierId, graceMin: D.departGraceMin } }, now);
      reassign(s, l, 'courier_did_not_depart', now);
    } else if (a.state === AS.EN_ROUTE && now > a.expectedArrivalAt + (a.etaPickupMin * 0.5 + D.lateArrivalGraceMin) * MIN) {
      failAssignment(s, a, 'late_to_pickup', now, 'no_show');
      l.declinedBy.push(a.courierId);
      append(s, { type: 'COURIER_NO_SHOW', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, assignmentId: a.id, data: { courierId: a.courierId } }, now);
      reassign(s, l, 'courier_no_show', now);
    }
  }
}

// ---------- paid fallback ----------
function maybeFallback(s, l, now) {
  if (![LS.QUEUED, LS.OFFERED].includes(l.status) || l.fallbackBooked || s.env.faults?.disableFallback) return;
  const ageMin = (now - (l.queuedAt ?? now)) / MIN;
  if (l.offerCount < D.maxOffersBeforeFallback && ageMin < D.paidFallbackAfterMin) return;
  const tpl = Object.values(s.couriers).find((c) => c.class === 'aggregator' && !c.virtual);
  if (!tpl) return;
  const donor = s.donors[l.donorId];
  const id = uid(s, 'agg');
  const virt = { ...JSON.parse(JSON.stringify(tpl)), id, name: `${tpl.name} #${id.slice(-3)}`, virtual: true, status: 'available', currentAssignmentId: null, loc: { lat: donor.loc.lat + 0.008, lng: donor.loc.lng + 0.006 } };
  s.couriers[id] = virt;
  const hs = pickHub(s, l, donor.loc, now, { lead: 15, speedKmph: virt.speedKmph });
  if (!hs.best) return;
  const pick = etaMin(virt.loc, donor.loc, virt.speedKmph);
  const a = {
    id: uid(s, 'asg'), listingId: l.id, courierId: id, state: AS.OFFERED, offeredAt: now,
    expiresAt: now + 10 * MIN, autoAcceptAt: now + D.aggregatorResponseSec * 1000, auto: true,
    pickupEtaMin: round1(pick), totalEtaMin: round1(pick + D.handlingMin + hs.eta), hubId: hs.best.id,
    payout: payoutEstimate(virt, roadKm(virt.loc, donor.loc) + roadKm(donor.loc, hs.best.loc)),
    gate: { done: 0, mismatches: 0 }, otp: { attempts: 0 }, events: [],
  };
  s.assignments[a.id] = a;
  l.fallbackBooked = true;
  l.offerCount += 1;
  if (l.status === LS.QUEUED) transition(l, LS.OFFERED, now);
  append(s, { type: 'PAID_FALLBACK_BOOKED', actor: { role: 'system', id: 'dispatch' }, listingId: l.id, assignmentId: a.id, data: { reason: l.offerCount >= D.maxOffersBeforeFallback ? 'offers_exhausted' : 'queue_age', ageMin: round1(ageMin), fleet: tpl.name } }, now);
}

// ---------- orchestration ----------
export function dispatchTick(s, now) {
  const summary = { offers: 0, expired: [], aborted: 0 };
  // simulated paid-fleet API auto-accepts
  for (const a of Object.values(s.assignments)) {
    if (a.state === AS.OFFERED && a.auto && now >= a.autoAcceptAt) {
      try { acceptOffer(s, a.id, now); departPickup(s, a.id, now); } catch (e) { a.state = AS.FAILED; }
    }
  }
  summary.expired = expireOffers(s, now);
  noShowGuards(s, now);
  const live = Object.values(s.listings).filter((l) => [LS.QUEUED, LS.OFFERED, LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP, LS.IN_TRANSIT].includes(l.status));
  for (const l of live) {
    hubGuard(s, l, now);
    if (l.status === LS.ABORTED) { summary.aborted++; continue; }
    const g = decayGuard(s, l, now);
    if (g.aborted) summary.aborted++;
  }
  const queue = Object.values(s.listings).filter((l) => [LS.QUEUED, LS.OFFERED].includes(l.status)).sort((a, b) => priorityOf(b, now) - priorityOf(a, now));
  for (const l of queue) {
    maybeFallback(s, l, now);
    summary.offers += makeOffers(s, l, now).length;
  }
  return summary;
}

export { donorStrike };
