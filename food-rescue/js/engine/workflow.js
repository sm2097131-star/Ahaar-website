// Business workflows: listing intake + triage, the 5-step pickup safety gate, custody transfer,
// hub inspection + receipt, containers, flags/bans, tickets, offline sync.
// Every state change writes the hash-chained audit log. Failures throw ApiError (status + code).
import { CFG } from '../config.js';
import { MIN, HOUR, uid, sha256, stableStringify, distM, hubToken, clamp, round1, roadKm, randomDigits } from '../util.js';
import { append } from './audit.js';
import { ApiError, LS, AS, AS_LIVE, transition } from './statemachine.js';
import { CATEGORIES, triageListing, evaluatePickupTemp, hubArrivalVerdict, tempConsistency } from './risk.js';
import { analyzePhotos } from './vision.js';
import { courierAdjust, donorStrike, recordDonorInspection, recordDonorTriage, donorScore } from './reliability.js';
import { buildLabel, buildScheduleII } from './records.js';
import {
  abortListing, activeAssignment, assignmentsOf, donorOtp, effectiveDeliverBy, failAssignment, notify, reassign, releaseContainers, rerouteHub,
  makeOffers, arrivePickup, departPickup, decayGuard,
} from './dispatch.js';

export const ATTEST_VERSION = '2026.1';
export const ATTEST_T1 =
  'I attest that, up to the moment of handover: the food was prepared at the time stated; it has been stored as stated (hot at 60 C or above, chilled at 5 C or below, or room temperature); it is correctly marked vegetarian / non-vegetarian; the ingredients and allergens listed are complete; and it has not been served to customers, reheated before, or exposed to contamination. This is a truthful-declaration record (Reg 4(3)). It is not a liability waiver, and it does not remove my duties under the FSS Act.';
export const ATTEST_T2 =
  'I confirm this is factory-sealed, labelled packaged food, in date, stored dry and unopened, and the details and photos I provided are true. This is a truthful-declaration record, not a waiver. I understand I cannot donate cooked or perishable food through this channel.';

const D = CFG.dispatch;
const S = CFG.safety;

// ============ listing intake ============
function ymd(ts) {
  const d = new Date(ts + 5.5 * HOUR);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

const T2_FIELDS = ['storage', 'ingredients', 'quantityNote', 'handlingNote', 'sourceFssaiNo', 'allergens', 'packedOrUseBy', 'photos'];
export function questionnaireCompleteness(q = {}) {
  const filled = T2_FIELDS.filter((k) => (Array.isArray(q[k]) ? q[k].length : q[k] != null && String(q[k]).trim() !== '')).length;
  return filled / T2_FIELDS.length;
}

export function buildDraft(s, donorId, input, now) {
  const donor = s.donors[donorId];
  if (!donor) throw new ApiError(404, 'DONOR_NOT_FOUND', 'Donor not found');
  const cat = CATEGORIES[input.category];
  if (!cat) throw new ApiError(400, 'BAD_CATEGORY', 'Choose a food category.');
  const portions = Math.max(1, Math.round(Number(input.portions) || 0));
  if (!(portions >= 1)) throw new ApiError(400, 'BAD_QUANTITY', 'Enter a quantity.');
  const kgPer = Number(input.kgPerPortion) || (cat.cooked ? 0.35 : 0.5);
  const prep = {
    cookedAt: input.cookedAt ?? null,
    holding: input.holding || 'ambient',
    dzStartedAt: input.dzStartedAt ?? null,
    coolingLogOk: !!input.coolingLogOk,
    donorProbeC: input.donorProbeC ?? null,
    sealIntact: input.sealIntact ?? true,
    labelIntact: input.labelIntact ?? true,
    useBy: input.useBy ?? null,
    packagedAt: input.packagedAt ?? null,
    sourceFssaiNo: input.sourceFssaiNo || null,
  };
  const photos = (input.photos || []).map((p) => ({ id: p.id, name: p.name, scenario: p.scenario || 'clean', quality: p.quality || null }));
  const listing = {
    id: null,
    donorId,
    tier: donor.tier,
    status: LS.DRAFT,
    statusHistory: [],
    createdAt: now,
    pickupBy: now + (Number(input.pickupWithinMin) || 60) * MIN,
    category: input.category,
    title: input.title || cat.label,
    portions,
    qtyKg: round1(portions * kgPer),
    vegStatus: input.vegStatus || (cat.cooked ? null : 'na'),
    allergens: input.allergens || [],
    ingredients: input.ingredients || [],
    flags: { ...(input.flags || {}) },
    prep,
    container: { mode: input.containerMode || (cat.cooked ? 'platform' : 'none'), containerIds: [] },
    questionnaire: input.questionnaire || null,
    photos: photos.map((p) => p.id),
    attestation: null,
    triage: null,
    declinedBy: [],
    offerCount: 0,
    reassignCount: 0,
    activeAssignmentId: null,
    currentHubId: null,
    queuedAt: null,
  };
  const ai = donor.tier === 2 ? analyzePhotos(listing, photos) : null;
  const triage = triageListing(listing, donor, { now, ambientC: s.env.ambientC, ai });
  triage.ai = ai;
  listing.triage = triage;
  return { listing, triage, ai, photos };
}

function allocateContainers(s, donorId, qtyKg) {
  const free = Object.values(s.containers)
    .filter((c) => c.state === 'clean_with_donor' && c.holder.id === donorId)
    .sort((a, b) => b.capacityKg - a.capacityKg);
  const ids = [];
  let cap = 0;
  for (const c of free) {
    if (cap >= qtyKg) break;
    ids.push(c.id);
    cap += c.capacityKg;
  }
  return cap >= qtyKg ? ids : null;
}

function reserveContainers(s, l, now) {
  for (const cid of l.container.containerIds) {
    const c = s.containers[cid];
    c.state = 'filled_at_donor';
    c.listingId = l.id;
    c.history.push({ at: now, event: 'reserved', listingId: l.id });
  }
}

export function createListing(s, donorId, input, now) {
  const donor = s.donors[donorId];
  if (!donor) throw new ApiError(404, 'DONOR_NOT_FOUND', 'Donor not found');
  if (donor.status !== 'active') throw new ApiError(403, 'DONOR_BLOCKED', `Your account is ${donor.status}. Contact the platform.`);
  if (!input.attest) throw new ApiError(400, 'ATTESTATION_REQUIRED', 'You must accept the truthful-declaration before listing.');
  const cat = CATEGORIES[input.category];
  if (donor.tier === 2) {
    const q = input.questionnaire || {};
    const comp = questionnaireCompleteness({ ...q, photos: input.photos || [] });
    const required = ['storage', 'quantityNote', 'packedOrUseBy'];
    const missing = required.filter((k) => !q[k] || !String(q[k]).trim());
    if (missing.length || !(input.photos || []).length) throw new ApiError(400, 'QUESTIONNAIRE_INCOMPLETE', 'The screening questionnaire and at least one photo are mandatory for Tier 2 donors.', { missing: [...missing, ...((input.photos || []).length ? [] : ['photos'])] });
    donor.reliability.questionnaireCompleteness = comp;
  }
  const { listing, triage } = buildDraft(s, donorId, input, now);
  const needsReserve = ['accept', 'accept_conditions'].includes(triage.verdict) && listing.container.mode === 'platform' && cat?.cooked;
  let reserved = [];
  if (needsReserve) {
    reserved = allocateContainers(s, donorId, listing.qtyKg);
    if (!reserved) throw new ApiError(422, 'NO_CONTAINERS', 'Not enough platform containers on hand for this quantity. Use your own certified food-grade containers or list a smaller batch.');
  }
  listing.id = uid(s, 'lst');
  donor.lotSeq = (donor.lotSeq || 0) + 1;
  listing.lotNo = `LOT-${donor.code}-${ymd(now)}-${String(donor.lotSeq).padStart(2, '0')}`;
  const text = donor.tier === 2 ? ATTEST_T2 : ATTEST_T1;
  listing.attestation = { at: now, byDonorId: donorId, version: ATTEST_VERSION, textHash: sha256(text), tier: donor.tier };
  listing.container.containerIds = reserved;
  for (const p of input.photos || []) s.photos[p.id] = { id: p.id, name: p.name, scenario: p.scenario, quality: p.quality, thumb: p.thumb || null, by: donorId, at: now };
  s.listings[listing.id] = listing;
  listing.label = buildLabel(listing, donor);

  append(s, { type: 'LISTING_CREATED', actor: { role: 'donor', id: donorId }, listingId: listing.id, data: { tier: donor.tier, category: listing.category, portions: listing.portions, qtyKg: listing.qtyKg, lotNo: listing.lotNo } }, now);
  append(s, { type: 'DECLARATION_ATTESTED', actor: { role: 'donor', id: donorId }, listingId: listing.id, data: { version: ATTEST_VERSION, textHash: listing.attestation.textHash, prep: { cookedAt: listing.prep.cookedAt, holding: listing.prep.holding, vegStatus: listing.vegStatus, useBy: listing.prep.useBy } } }, now);
  append(s, { type: 'TRIAGE_RESULT', actor: { role: 'system', id: 'risk-engine' }, listingId: listing.id, data: { verdict: triage.verdict, risk: triage.risk, reasons: triage.reasons.filter((r) => r.level !== 'info').map((r) => r.code), clock: triage.clock?.kind, deliverBy: triage.clock?.deliverBy, safeUntil: triage.clock?.safeUntil, ai: triage.ai?.overall || null } }, now);
  recordDonorTriage(donor, triage.verdict !== 'reject');

  if (triage.verdict === 'reject') transition(listing, LS.REJECTED, now);
  else if (triage.verdict === 'review') {
    transition(listing, LS.REVIEW, now);
    if (reserved.length) reserveContainers(s, listing, now);
  } else {
    if (reserved.length) reserveContainers(s, listing, now);
    listing.queuedAt = now;
    transition(listing, LS.QUEUED, now);
    makeOffers(s, listing, now);
  }
  return listing;
}

export function reviewListing(s, listingId, decision, by, note, now) {
  const l = s.listings[listingId];
  if (!l || l.status !== LS.REVIEW) throw new ApiError(409, 'NOT_IN_REVIEW', 'Listing is not waiting for review.');
  append(s, { type: 'HUMAN_REVIEW', actor: { role: 'ops', id: by }, listingId, data: { decision, note } }, now);
  if (decision === 'approve') {
    l.queuedAt = now;
    transition(l, LS.QUEUED, now);
    makeOffers(s, l, now);
  } else {
    transition(l, LS.REJECTED, now);
    releaseContainers(s, l, false);
    notify(s, 'donor', l.donorId, `"${l.title}" was not approved after review. ${note || ''}`, now, 'warn');
  }
  return l;
}

export function cancelListing(s, listingId, donorId, now) {
  const l = s.listings[listingId];
  if (!l || l.donorId !== donorId) throw new ApiError(404, 'NOT_FOUND', 'Listing not found');
  if ([LS.IN_TRANSIT, LS.AT_HUB, LS.DELIVERED, LS.CLOSED].includes(l.status)) throw new ApiError(409, 'CUSTODY_TRANSFERRED', 'Custody has already moved to the courier. Contact ops.');
  if ([LS.REJECTED, LS.CANCELLED, LS.EXPIRED, LS.ABORTED].includes(l.status)) throw new ApiError(409, 'ALREADY_FINAL', 'Listing is already closed.');
  for (const a of assignmentsOf(s, l.id)) if (a.state === AS.OFFERED || AS_LIVE.has(a.state)) {
    failAssignment(s, a, 'donor_cancelled', now);
    notify(s, 'courier', a.courierId, `Pickup cancelled by the donor: ${l.title}.`, now, 'warn');
  }
  transition(l, LS.CANCELLED, now);
  releaseContainers(s, l, false);
  append(s, { type: 'LISTING_CANCELLED', actor: { role: 'donor', id: donorId }, listingId: l.id, data: {} }, now);
  return l;
}

// ============ tickets / flags ============
export function openTicket(s, type, ref, text, now) {
  const t = { id: uid(s, 'tkt'), type, ref, text, status: 'open', openedAt: now };
  s.tickets.push(t);
  return t;
}

export function flagCourier(s, courierId, code, listingId, aid, now, text) {
  const c = s.couriers[courierId];
  const r = courierAdjust(c, 'flag');
  const a = aid ? s.assignments[aid] : null;
  if (a) a.payout.status = 'frozen';
  append(s, { type: 'COURIER_FLAGGED', actor: { role: 'system', id: 'accountability' }, listingId, assignmentId: aid, data: { courierId, code, text, payoutFrozen: !!a, scoreAfter: c.reliability.score } }, now);
  openTicket(s, 'COURIER_FLAG', { listingId, assignmentId: aid, courierId }, `${code}: ${text}`, now);
  if (r === 'banned') {
    append(s, { type: 'COURIER_BANNED', actor: { role: 'system', id: 'accountability' }, data: { courierId, reason: 'repeat flags or score below threshold' } }, now);
    notify(s, 'courier', courierId, 'Your account was banned after repeated safety flags.', now, 'warn');
  }
  return r;
}

export function flagDonor(s, donorId, code, listingId, now, text) {
  const d = s.donors[donorId];
  const before = d.status;
  const status = donorStrike(d);
  append(s, { type: 'DONOR_STRIKE', actor: { role: 'system', id: 'accountability' }, listingId, data: { donorId, code, text, strikes: d.strikes, status } }, now);
  if (status !== before) append(s, { type: status === 'blacklisted' ? 'DONOR_BLACKLISTED' : 'DONOR_SUSPENDED', actor: { role: 'system', id: 'accountability' }, data: { donorId } }, now);
  notify(s, 'donor', donorId, `Strike recorded (${code}). Account status: ${status}.`, now, 'warn');
  return status;
}

export function resolveTicket(s, tid, resolution, by, now) {
  const t = s.tickets.find((x) => x.id === tid);
  if (!t || t.status !== 'open') throw new ApiError(404, 'TICKET_NOT_OPEN', 'Ticket not found or already resolved.');
  t.status = 'resolved';
  t.resolution = resolution;
  t.resolvedAt = now;
  t.resolvedBy = by;
  const a = t.ref?.assignmentId ? s.assignments[t.ref.assignmentId] : null;
  const l = t.ref?.listingId ? s.listings[t.ref.listingId] : null;
  if (t.type === 'THERMOMETER_FAILURE' && a && l) {
    if (resolution === 'approve_backup') {
      a.gate.backupApproved = true;
      a.gate.thermometerFailure.status = 'approved';
      l.deliverByOverride = Math.min(effectiveDeliverBy(l), now + 45 * MIN);
      notify(s, 'courier', a.courierId, 'Backup thermometer approved. Enter the reading + photo of the second device. The delivery window was shortened by ops.', now, 'action');
    } else {
      a.gate.thermometerFailure.status = 'denied';
      failAssignment(s, a, 'thermometer_failed', now);
      l.declinedBy.push(a.courierId);
      reassign(s, l, 'thermometer_failed', now);
    }
  }
  if (t.type === 'COURIER_FLAG' && resolution === 'release_payout' && a) a.payout.status = 'locked';
  append(s, { type: 'TICKET_RESOLVED', actor: { role: 'ops', id: by }, listingId: t.ref?.listingId, data: { ticketId: tid, type: t.type, resolution } }, now);
  return t;
}

export function banCourier(s, courierId, ban, by, now) {
  const c = s.couriers[courierId];
  if (!c) throw new ApiError(404, 'NOT_FOUND', 'Courier not found');
  c.banned = !!ban;
  if (ban) c.status = 'offline';
  append(s, { type: ban ? 'COURIER_BANNED' : 'COURIER_UNBANNED', actor: { role: 'ops', id: by }, data: { courierId } }, now);
  return c;
}

// ============ pickup safety gate (non-skippable) ============
// Photo freshness is a wall-clock rule (seconds between capture and upload). The demo clock can run faster than
// real time, so divide by the speed-up while it is running.
export const photoAgeSec = (s, ph, now) => Math.abs(now - ph.capturedAt) / 1000 / (s.clock.running ? Math.max(1, s.clock.speed) : 1);

function storePhoto(s, p, by, now) {
  s.photos[p.id] = { id: p.id, source: p.source, capturedAt: p.capturedAt, readingC: p.readingC ?? null, subject: p.subject, thumb: p.thumb || null, stored: !!p.stored, sha256: p.sha256 || null, by, at: now };
  const ids = Object.keys(s.photos);
  if (ids.length > 36) for (const id of ids.slice(0, ids.length - 36)) s.photos[id].thumb = null;
}

function gateLog(s, a, l, step, pass, data, now, opts = {}) {
  const c = s.couriers[a.courierId];
  append(s, { type: 'SAFETY_GATE_STEP', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, offline: opts.offline || undefined, data: { step, pass, ...data } }, now);
}

export function gateSubmit(s, aid, step, p, now, opts = {}) {
  const a = s.assignments[aid];
  if (!a) throw new ApiError(404, 'NOT_FOUND', 'Assignment not found');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  if (c.banned) throw new ApiError(403, 'COURIER_BANNED', 'Account is banned.');
  if (a.state !== AS.AT_PICKUP) throw new ApiError(409, 'NOT_AT_PICKUP', 'Safety checks start when you arrive at the pickup point.');
  const g = a.gate;
  if (!Number.isInteger(step) || step < 1 || step > 5) throw new ApiError(400, 'BAD_STEP', 'Unknown step.');
  if (step !== g.done + 1) throw new ApiError(409, 'GATE_ORDER', `Complete step ${g.done + 1} first. Steps cannot be skipped.`, { next: g.done + 1 });
  const req = l.triage.requirements;
  const fail = (code, msg, extra = {}) => {
    gateLog(s, a, l, step, false, { code, ...extra.log }, now, opts);
    throw new ApiError(422, code, msg, extra.public);
  };

  if (step === 1) {
    const missing = [];
    if (!p.hygiene) missing.push('hygiene (clean hands/gloves, clean clothing)');
    if (req.needsInsulated && !(p.boxReady && c.hasInsulated)) missing.push('insulated box ready');
    if (req.needsThermometer && !(p.kit && c.hasKit)) missing.push('thermometer kit');
    if (missing.length) fail('GATE1_INCOMPLETE', `Cannot start: ${missing.join(', ')}.`, { log: { missing }, public: { canReject: false } });
    g.step1 = { pass: true, at: now };
  } else if (step === 2) {
    const cat = CATEGORIES[l.category];
    if (!p.labelSeen || !p.unmasked) fail('GATE2_LABEL', 'The label / prep timestamp must be seen unmasked on the container.');
    if (cat.cooked) {
      const diff = Math.abs((p.observedTime ?? 0) - l.prep.cookedAt) / MIN;
      if (diff > 10) fail('PREP_TIME_MISMATCH', `Container label shows a prep time ${Math.round(diff)} min away from the declared time. Refuse pickup.`, { log: { diffMin: Math.round(diff) }, public: { canReject: true, rejectCode: 'prep_mismatch' } });
    } else {
      if (!p.observedUseBy || Math.abs(p.observedUseBy - l.prep.useBy) > 24 * HOUR) fail('USEBY_MISMATCH', 'Use-by date on the pack does not match the listing.', { public: { canReject: true, rejectCode: 'prep_mismatch' } });
      if (p.observedUseBy - now < S.minShelfLifeH * HOUR) fail('SHELF_LIFE_SHORT', 'Less than 24 h to use-by. Refuse.', { public: { canReject: true, rejectCode: 'prep_mismatch' } });
    }
    g.step2 = { pass: true, at: now };
  } else if (step === 3) {
    if (!req.needsThermometer) {
      g.step3 = { pass: true, waived: 'not_required', at: now };
    } else {
      if (g.thermometerFailure?.status === 'pending') throw new ApiError(409, 'THERMOMETER_FAILURE_PENDING', 'Waiting for ops to approve a backup thermometer.');
      if (p.instrument === 'backup' && !g.backupApproved) throw new ApiError(403, 'BACKUP_NOT_APPROVED', 'A backup thermometer must be approved by ops first.');
      const tempC = Number(p.tempC);
      if (!Number.isFinite(tempC)) fail('TEMP_REQUIRED', 'Enter the numeric reading from the thermometer.');
      const ph = p.photo;
      // Live mode takes only photos the server received from the in-app camera (ph.stored); the demo camera's drawn photos are for demo mode.
      if (!ph || ph.source !== 'live' || (s.meta?.mode === 'live' && !ph.stored)) fail('PHOTO_NOT_LIVE', 'A live in-app photo of the thermometer next to the sealed container is required. Gallery uploads are rejected.', { log: { source: ph?.source, stored: !!ph?.stored } });
      if (photoAgeSec(s, ph, now) > S.photoMaxAgeSec) fail('PHOTO_STALE', 'The photo is too old. Take a new one.', { log: { ageSec: Math.round(photoAgeSec(s, ph, now)) } });
      // A camera photo kept by the server cannot be read by a machine: the typed reading stands, the photo is kept as evidence, and the hub measures again on arrival.
      if (!ph.stored && (ph.readingC == null || Math.abs(ph.readingC - tempC) > 0.2)) {
        g.mismatches += 1;
        gateLog(s, a, l, step, false, { code: 'PHOTO_READING_MISMATCH', typed: tempC, inPhoto: ph.readingC, n: g.mismatches }, now, opts);
        if (g.mismatches >= 3) flagCourier(s, c.id, 'PHOTO_READING_MISMATCH', l.id, a.id, now, `Typed ${tempC} C but the photo shows ${ph.readingC} C (3rd time).`);
        throw new ApiError(422, 'PHOTO_READING_MISMATCH', `You typed ${tempC} C but the photo shows ${ph.readingC} C.`, { mismatches: g.mismatches });
      }
      storePhoto(s, { ...ph, subject: 'thermometer' }, c.id, now);
      const ev = evaluatePickupTemp(l, tempC, s.env.ambientC);
      g.step3 = { pass: ev.result !== 'fail', tempC, evaluation: ev, photoId: ph.id, photoSha256: ph.sha256 || undefined, readingChecked: ph.stored ? 'typed_only' : 'photo', instrument: p.instrument || 'ir', at: now };
      if (ev.outlier) openTicket(s, 'TEMP_OUTLIER', { listingId: l.id, assignmentId: a.id, courierId: c.id }, `Reading ${tempC} C is far from the donor's declared probe (${l.prep.donorProbeC ?? 'n/a'} C).`, now);
      if (ev.result === 'fail') {
        gateLog(s, a, l, step, false, { code: ev.code, tempC }, now, opts);
        throw new ApiError(422, ev.code, ev.text, { evaluation: ev, canReject: true, rejectCode: 'temperature' });
      }
      if (ev.result === 'conditional') {
        l.deliverByOverride = Math.min(effectiveDeliverBy(l), now + ev.transitLimitMin * MIN);
        g.step3.conditional = ev.text;
      }
      a.pickupTempC = tempC;
    }
  } else if (step === 4) {
    const bad = [];
    if (!p.noOffOdour) bad.push('off-odour');
    if (!p.noVisibleSpoilage) bad.push('visible spoilage, mould, slime or fizz');
    if (!p.segregationOk) bad.push('veg / non-veg segregation not confirmed');
    if (!p.vegMatches) bad.push('veg / non-veg tag does not match the food');
    if (bad.length) fail('RED_FLAG', `Red flag: ${bad.join('; ')}. Refuse pickup.`, { log: { bad }, public: { canReject: true, rejectCode: 'red_flag' } });
    g.step4 = { pass: true, at: now };
  } else if (step === 5) {
    if (a.otp.locked) throw new ApiError(423, 'OTP_LOCKED', 'Too many wrong OTPs. Ops has been alerted.');
    if (!p.stickerPlaced) throw new ApiError(422, 'STICKER_REQUIRED', 'Place the pickup / consume-by custody sticker on every container.');
    if (String(p.otp) !== donorOtp(s, a)) {
      a.otp.attempts += 1;
      gateLog(s, a, l, step, false, { code: 'OTP_WRONG', attempts: a.otp.attempts }, now, opts);
      if (a.otp.attempts >= CFG.otp.maxAttempts) {
        a.otp.locked = true;
        openTicket(s, 'OTP_LOCK', { listingId: l.id, assignmentId: a.id, courierId: c.id }, 'Three wrong handover OTPs at pickup.', now);
        throw new ApiError(423, 'OTP_LOCKED', 'Too many wrong OTPs. Ops has been alerted.');
      }
      throw new ApiError(422, 'OTP_WRONG', `Wrong OTP (${CFG.otp.maxAttempts - a.otp.attempts} tries left).`);
    }
    return completeCustody(s, a, l, c, now, opts);
  }
  g.done = step;
  gateLog(s, a, l, step, true, step === 3 ? { tempC: g.step3.tempC, waived: g.step3.waived, conditional: g.step3.conditional, photoId: g.step3.photoId, photoSha256: g.step3.photoSha256, readingChecked: g.step3.readingChecked } : {}, now, opts);
  return { step, done: g.done, gate: g };
}

function completeCustody(s, a, l, c, now, opts) {
  const donor = s.donors[l.donorId];
  const hub = s.hubs[a.hubId];
  a.gate.done = 5;
  a.gate.step5 = { pass: true, at: now };
  a.stickerId = `STK-${a.id}`;
  a.custody = { transferredAt: now, from: donor.id, to: c.id, stickerId: a.stickerId, provisional: !!opts.offline };
  a.state = AS.IN_TRANSIT;
  a.payout.status = a.payout.status === 'frozen' ? 'frozen' : 'pending_checks';
  transition(l, LS.IN_TRANSIT, now);
  let n = 0;
  for (const cid of l.container.containerIds) {
    const ct = s.containers[cid];
    ct.state = 'in_transit';
    ct.sealNo = `SEAL-${l.id.slice(-3).toUpperCase()}-${++n}`;
    ct.holder = { kind: 'courier', id: c.id };
    ct.history.push({ at: now, event: 'custody_to_courier', listingId: l.id, sealNo: ct.sealNo });
  }
  const rec = buildScheduleII(s, l, a, hub);
  const hash = sha256(stableStringify({ ...rec, status: 'locked' }));
  l.scheduleII = { lockedAt: now, lockedHash: hash };
  recordDonorInspection(donor, true);
  gateLog(s, a, l, 5, true, { stickerId: a.stickerId }, now, opts);
  append(s, { type: 'CUSTODY_TRANSFERRED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, offline: opts.offline || undefined, data: { from: donor.id, to: c.id, tempC: a.pickupTempC ?? null, scheduleIIHash: hash, seals: l.container.containerIds.map((id) => s.containers[id].sealNo), note: 'Custody record. Does not transfer legal liability.' } }, now);
  notify(s, 'donor', l.donorId, `Custody handed to ${c.name}. Schedule-II record locked.`, now);
  return { step: 5, done: 5, custody: a.custody, gate: a.gate };
}

export function reportThermometerFailure(s, aid, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.AT_PICKUP) throw new ApiError(409, 'NOT_AT_PICKUP', 'Only at the pickup point.');
  const l = s.listings[a.listingId];
  if (!l.triage.requirements.needsThermometer) {
    a.gate.step3 = { pass: true, waived: 'not_required', at: now };
    return { waived: true };
  }
  if (a.gate.done !== 2) throw new ApiError(409, 'GATE_ORDER', 'Report this on step 3.');
  const t = openTicket(s, 'THERMOMETER_FAILURE', { listingId: l.id, assignmentId: a.id, courierId: a.courierId }, 'IR thermometer failed at pickup.', now);
  a.gate.thermometerFailure = { ticketId: t.id, status: 'pending', at: now };
  append(s, { type: 'THERMOMETER_FAILURE', actor: { role: 'courier', id: a.courierId }, listingId: l.id, assignmentId: a.id, data: { ticketId: t.id } }, now);
  return { ticket: t };
}

export function rejectAtPickup(s, aid, code, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.AT_PICKUP) throw new ApiError(409, 'NOT_AT_PICKUP', 'Only at the pickup point.');
  const l = s.listings[a.listingId];
  const donor = s.donors[l.donorId];
  const c = s.couriers[a.courierId];
  append(s, { type: 'PICKUP_REFUSED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, data: { code, step: a.gate.done + 1, evaluation: a.gate.step3?.evaluation?.code } }, now);
  if (code === 'courier_equipment') {
    failAssignment(s, a, 'courier_equipment', now, 'decline');
    l.declinedBy.push(c.id);
    reassign(s, l, 'courier_equipment', now);
    return { reassigned: true };
  }
  failAssignment(s, a, 'pickup_refused_' + code, now);
  recordDonorInspection(donor, false);
  const evCode = a.gate.step3?.evaluation?.code;
  if (['HOT_CHAIN_BROKEN', 'COLD_CHAIN_BROKEN', 'DECLARATION_MISMATCH'].includes(evCode) || code === 'prep_mismatch') flagDonor(s, donor.id, evCode || 'PREP_MISMATCH', l.id, now, 'Declaration did not match the on-site check.');
  abortListing(s, l, 'pickup_refused_' + code, now, { evaluation: evCode });
  return { aborted: true };
}

export function reportIncident(s, aid, text, now) {
  const a = s.assignments[aid];
  if (!a || ![AS.IN_TRANSIT, AS.AT_HUB].includes(a.state)) throw new ApiError(409, 'BAD_STATE', 'Only while carrying the food.');
  const l = s.listings[a.listingId];
  openTicket(s, 'CUSTODY_INCIDENT', { listingId: l.id, assignmentId: a.id, courierId: a.courierId }, text, now);
  append(s, { type: 'INCIDENT_REPORTED', actor: { role: 'courier', id: a.courierId }, listingId: l.id, assignmentId: a.id, data: { text } }, now);
  abortListing(s, l, 'courier_incident', now, { text });
  return { diverted: true };
}

// ============ hub side ============
export function hubSetStatus(s, hubId, status, now) {
  const h = s.hubs[hubId];
  if (!h) throw new ApiError(404, 'NOT_FOUND', 'Hub not found');
  if (!['open', 'full', 'closed'].includes(status)) throw new ApiError(400, 'BAD_STATUS', 'Status must be open, full or closed.');
  h.status = status;
  append(s, { type: 'HUB_STATUS', actor: { role: 'hub', id: hubId }, data: { status } }, now);
  return h;
}

function parseQr(payload) {
  const [v, hubId, token] = String(payload || '').split('|');
  return v === 'AHR1' ? { hubId, token } : null;
}

export function hubCheckin(s, aid, p, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.IN_TRANSIT) throw new ApiError(409, 'BAD_STATE', 'You are not in transit with custody.');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  const hub = s.hubs[a.hubId];
  if (hub.status !== 'open') {
    const nh = rerouteHub(s, l, now, `hub ${hub.status}`);
    throw new ApiError(409, 'HUB_UNAVAILABLE', `${hub.name} is ${hub.status}.` + (nh ? ` Re-routed to ${nh.name}.` : ' Diverted.'), { rerouted: nh?.id || null });
  }
  const dist = distM(c.loc, hub.loc);
  if (dist > hub.geofenceM) throw new ApiError(422, 'OUTSIDE_GEOFENCE', `You are ${Math.round(dist)} m from the hub. Move within ${hub.geofenceM} m.`, { dist: Math.round(dist) });
  const q = parseQr(p.qrPayload);
  const ok = q && q.hubId === hub.id && [hubToken(hub, now, 0), hubToken(hub, now, 1)].includes(q.token);
  if (!ok) {
    append(s, { type: 'HUB_QR_REJECTED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, data: { hubId: hub.id } }, now);
    throw new ApiError(422, 'QR_INVALID', 'That QR code is wrong or expired. Scan the code shown on the hub screen.');
  }
  a.state = AS.AT_HUB;
  a.hubCheckin = { at: now, geofenceOk: true, qrOk: true, distM: Math.round(dist) };
  a.hubArrivedAt = now;
  transition(l, LS.AT_HUB, now);
  append(s, { type: 'HUB_CHECKIN', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, data: { hubId: hub.id, distM: Math.round(dist), geofence: true, qr: true } }, now);
  notify(s, 'hub', hub.id, `${c.name} is at the door with ${l.title}. Inspect the seals.`, now, 'action');
  return a;
}

export function hubInspect(s, hubId, aid, p, now) {
  const a = s.assignments[aid];
  if (!a || a.hubId !== hubId) throw new ApiError(403, 'NOT_YOUR_DELIVERY', 'This delivery is not addressed to your hub.');
  if (a.state !== AS.AT_HUB) throw new ApiError(409, 'BAD_STATE', 'Courier has not checked in.');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  const hub = s.hubs[hubId];
  const cooked = !!CATEGORIES[l.category].cooked;
  const reasons = [];
  let unsafe = false;
  let courierFault = false;
  let accept = p.accept !== false;
  let verdict = null;
  if (!p.sealOk) { accept = false; unsafe = true; courierFault = true; reasons.push('Seals broken or missing'); }
  if (cooked && (Number.isFinite(Number(p.tempC)) || accept)) {
    if (!Number.isFinite(Number(p.tempC))) throw new ApiError(400, 'TEMP_REQUIRED', 'Enter the arrival temperature.');
    const t = Number(p.tempC);
    verdict = hubArrivalVerdict(l, t, hub, now);
    if (verdict.result === 'fail') { accept = false; unsafe = true; reasons.push(verdict.text); }
    const cons = tempConsistency(a.pickupTempC, t, (now - a.custody.transferredAt) / MIN, s.couriers[a.courierId].hasInsulated);
    if (!cons.ok) { courierFault = true; reasons.push(cons.text); a.tempInconsistent = cons; }
  }
  if (p.reason === 'capacity_full') { accept = false; unsafe = false; reasons.push('Hub is at capacity'); }
  if (!accept && !reasons.length) reasons.push(p.reason || 'Rejected by hub manager');
  a.hubInspection = { at: now, sealOk: !!p.sealOk, tempC: p.tempC ?? null, accept, verdict, reasons };
  append(s, { type: accept ? 'HUB_INSPECTION_ACCEPTED' : 'HUB_INSPECTION_REJECTED', actor: { role: 'hub', id: hubId }, listingId: l.id, assignmentId: a.id, data: { sealOk: !!p.sealOk, tempC: p.tempC ?? null, verdict: verdict?.result, reasons, courierFault } }, now);
  if (courierFault) flagCourier(s, c.id, a.tempInconsistent ? 'TEMP_INCONSISTENT' : 'SEAL_BROKEN', l.id, a.id, now, reasons.join('; '));
  if (accept) {
    if (cooked) hub.stats.coldChainLog.push({ at: now, listingId: l.id, tempC: Number(p.tempC) });
    return a;
  }
  recordDonorInspection(s.donors[l.donorId], !unsafe || courierFault);
  if (unsafe) {
    abortListing(s, l, 'hub_rejected_unsafe', now, { hubId, reasons });
  } else {
    a.state = AS.IN_TRANSIT;
    a.hubCheckin = null;
    transition(l, LS.IN_TRANSIT, now);
    rerouteHub(s, l, now, 'rejected by ' + hub.name);
  }
  return a;
}

export function hubIssueOtp(s, hubId, aid, now) {
  const a = s.assignments[aid];
  if (!a || a.hubId !== hubId || a.state !== AS.AT_HUB) throw new ApiError(409, 'BAD_STATE', 'Nothing to confirm.');
  if (!a.hubInspection?.accept) throw new ApiError(409, 'NOT_INSPECTED', 'Inspect and accept the containers first.');
  const hub = s.hubs[hubId];
  const code = randomDigits(4);
  a.hubOtp = { hash: sha256(code + ':' + a.id), code, issuedAt: now, attempts: 0 }; // the code stays in server state so the hub manager can re-read it after a reload
  append(s, { type: 'HUB_OTP_ISSUED', actor: { role: 'hub', id: hubId }, listingId: a.listingId, assignmentId: a.id, data: {} }, now);
  return { otp: code };
}

export function hubConfirm(s, aid, p, now) {
  const a = s.assignments[aid];
  if (!a || a.state !== AS.AT_HUB) throw new ApiError(409, 'BAD_STATE', 'You are not at a hub.');
  if (!a.hubOtp) throw new ApiError(409, 'NO_OTP', 'The hub manager has not issued the receipt OTP yet.');
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  const hub = s.hubs[a.hubId];
  if (a.hubOtp.attempts >= CFG.otp.maxAttempts) throw new ApiError(423, 'OTP_LOCKED', 'Too many wrong OTPs.');
  const ph = p.photo;
  if (!ph || ph.source !== 'live' || (s.meta?.mode === 'live' && !ph.stored)) throw new ApiError(422, 'PHOTO_NOT_LIVE', 'A live photo of the sealed containers placed at the hub is required.');
  if (photoAgeSec(s, ph, now) > S.photoMaxAgeSec) throw new ApiError(422, 'PHOTO_STALE', 'Photo is too old. Take a new one.');
  if (sha256(String(p.otp) + ':' + a.id) !== a.hubOtp.hash) {
    a.hubOtp.attempts += 1;
    append(s, { type: 'HUB_OTP_WRONG', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, data: { attempts: a.hubOtp.attempts } }, now);
    throw new ApiError(422, 'OTP_WRONG', 'Wrong hub OTP.');
  }
  storePhoto(s, { ...ph, subject: 'sealed_containers_at_hub' }, c.id, now);
  a.hubReceipt = { at: now, otpOk: true, photoId: ph.id };
  a.state = AS.DELIVERED;
  a.deliveredAt = now;
  transition(l, LS.DELIVERED, now);
  l.deliveredAt = now;
  for (const cid of l.container.containerIds) {
    const ct = s.containers[cid];
    ct.state = 'at_hub_full';
    ct.holder = { kind: 'hub', id: hub.id };
    ct.history.push({ at: now, event: 'delivered_to_hub', hubId: hub.id });
  }
  hub.capacity.used += l.portions;
  c.currentAssignmentId = null;
  if (!c.banned) c.status = 'available';
  s.stats.mealsTotal += l.portions;
  s.stats.kgTotal = round1(s.stats.kgTotal + l.qtyKg);
  s.stats.rescues += 1;
  courierAdjust(c, 'delivered');
  const checks = { geofence: !!a.hubCheckin?.geofenceOk, qr: !!a.hubCheckin?.qrOk, receipt: true };
  a.payout.checks = checks;
  if (checks.geofence && checks.qr && checks.receipt && a.payout.status !== 'frozen') {
    a.payout.status = 'released';
    a.payout.releasedAt = now;
    s.ledger.push({ id: uid(s, 'led'), at: now, courierId: c.id, assignmentId: a.id, kind: a.payout.kind, amount: a.payout.amount });
    const km = a.payout.kind === 'inr' ? Math.max(0, (a.payout.amount - CFG.payout.paidBaseInr) / CFG.payout.paidPerKmInr) : 0;
    const csr = Math.min(s.billing.csrPool.balance, Math.round(km * CFG.billing.csrPerKmInr));
    s.billing.csrPool.balance -= csr;
    s.billing.csrPool.spent += csr;
  }
  const rec = buildScheduleII(s, l, a, hub);
  append(s, { type: 'DELIVERED', actor: { role: 'courier', id: c.id }, listingId: l.id, assignmentId: a.id, geo: { ...c.loc }, data: { hubId: hub.id, checks, payout: a.payout.status, portions: l.portions, scheduleII: rec.distributionDate, receiptPhotoId: ph.id, receiptPhotoSha256: ph.sha256 || undefined } }, now);
  notify(s, 'donor', l.donorId, `Delivered to ${hub.name}: ${l.portions} portions of ${l.title}.`, now);
  return a;
}

export function hubRecordServed(s, hubId, listingId, count, now) {
  const l = s.listings[listingId];
  const a = l && s.assignments[l.activeAssignmentId];
  if (!l || !a || a.hubId !== hubId || l.status !== LS.DELIVERED) throw new ApiError(409, 'BAD_STATE', 'Nothing to record.');
  const n = clamp(Math.round(Number(count)), 0, l.portions);
  l.servedAggregate = n;
  s.hubs[hubId].stats.servedTotal += n;
  transition(l, LS.CLOSED, now);
  append(s, { type: 'SERVED_AGGREGATE_RECORDED', actor: { role: 'hub', id: hubId }, listingId, data: { portionsServed: n, note: 'Aggregate headcount only. No beneficiary data is collected.' } }, now);
  return l;
}

// ============ containers ============
export function containerAction(s, id, action, p, by, now) {
  const c = s.containers[id];
  if (!c) throw new ApiError(404, 'NOT_FOUND', 'Container not found');
  const log = (event, extra = {}) => c.history.push({ at: now, event, by, ...extra });
  if (action === 'emptied' && c.state === 'at_hub_full') { c.state = 'needs_wash'; log('emptied'); }
  else if (action === 'washed' && c.state === 'needs_wash') {
    c.state = 'clean_at_hub';
    c.cycles += 1;
    c.lastWash = { at: now, by, method: p.method || 'Rinse, detergent wash, hot rinse, sanitise, air-dry' };
    log('washed', { method: c.lastWash.method });
  } else if (action === 'return_to_donor' && c.state === 'clean_at_hub') {
    c.state = 'clean_with_donor';
    c.holder = { kind: 'donor', id: p.donorId };
    log('returned_to_donor', { donorId: p.donorId });
  } else if (action === 'lost') {
    c.state = 'lost';
    log('lost');
    s.billing.depositForfeitedInr += CFG.billing.depositPerContainerInr;
  } else throw new ApiError(409, 'BAD_CONTAINER_STATE', `Cannot ${action} a container that is ${c.state}.`);
  append(s, { type: 'CONTAINER_' + action.toUpperCase(), actor: { role: by.split(':')[0] || 'system', id: by }, data: { containerId: id, state: c.state } }, now);
  return c;
}

// ============ offline outbox ============
export function syncOutbox(s, courierId, ops, now) {
  const results = [];
  for (const op of ops) {
    const at = clamp(op.clientTs ?? now, now - 45 * MIN, now);
    try {
      let r;
      if (op.kind === 'depart') r = departPickup(s, op.aid, at);
      else if (op.kind === 'arrive') r = arrivePickup(s, op.aid, at);
      else if (op.kind === 'gate') r = gateSubmit(s, op.aid, op.step, op.body, at, { offline: true });
      else throw new ApiError(400, 'BAD_OP', 'Unknown offline operation');
      results.push({ ok: true, kind: op.kind, step: op.step, clientTs: op.clientTs, appliedAt: at });
    } catch (e) {
      results.push({ ok: false, kind: op.kind, step: op.step, code: e.code || 'ERROR', message: e.message });
      append(s, { type: 'OFFLINE_SYNC_CONFLICT', actor: { role: 'courier', id: courierId }, data: { op: { kind: op.kind, step: op.step }, code: e.code, message: e.message } }, now);
      break; // later steps depend on earlier ones
    }
  }
  append(s, { type: 'OFFLINE_SYNC', actor: { role: 'courier', id: courierId }, data: { applied: results.filter((r) => r.ok).length, total: ops.length } }, now);
  return results;
}

export { donorScore, roadKm, decayGuard };
