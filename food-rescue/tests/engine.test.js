// Browser-run engine tests (no Node in this environment). Open tests/index.html via the dev server.
import { CFG } from '../js/config.js';
import { sha256, stableStringify, MIN, HOUR, hubToken, hubQrPayload, otp4 } from '../js/util.js';
import { append, verifyChain } from '../js/engine/audit.js';
import { LS, AS, transition, canTransition } from '../js/engine/statemachine.js';
import { triageListing, evaluatePickupTemp, hubArrivalVerdict, tempConsistency, computeClock } from '../js/engine/risk.js';
import { analyzePhotos } from '../js/engine/vision.js';
import { buildScheduleII, buildLabel, SCHEDULE_II_FIELDS } from '../js/engine/records.js';
import { createSeed } from '../js/seed.js';
import * as W from '../js/engine/workflow.js';
import * as Dsp from '../js/engine/dispatch.js';
import { request as apiRequest } from '../js/api.js';

const results = [];
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: String(e.stack || e) }); }
}
const eq = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const ok = (c, m = 'assertion failed') => { if (!c) throw new Error(m); };
const throwsCode = (fn, code) => {
  try { fn(); } catch (e) { if (e.code === code) return; throw new Error(`expected ${code}, got ${e.code || e.message}`); }
  throw new Error(`expected throw ${code}`);
};

const T0 = Date.UTC(2026, 10, 30, 16, 0, 0); // 21:30 IST
const fresh = () => createSeed(T0);

// build a Tier-1 cooked listing input from a donor template
function tplInput(s, donorId, tplId, o = {}) {
  const d = s.donors[donorId];
  const t = d.templates.find((x) => x.id === tplId);
  const now = s.clock.now;
  return {
    title: t.title, category: t.category, portions: t.portions, kgPerPortion: t.kgPerPortion, vegStatus: t.vegStatus, holding: t.holding,
    cookedAt: now - 40 * MIN, coolingLogOk: t.holding === 'chilled', containerMode: 'platform', pickupWithinMin: 45, attest: true, ...o,
  };
}
function packagedInput(o = {}, now = T0) {
  return { title: 'Biscuit packs', category: 'packaged_sealed', portions: 20, kgPerPortion: 0.15, vegStatus: 'veg', sealIntact: true, labelIntact: true, useBy: now + 10 * 24 * HOUR, sourceFssaiNo: '10012345678901', containerMode: 'none', attest: true, ...o };
}
const t2Input = (now, o = {}) => ({ ...packagedInput({}, now), questionnaire: { storage: 'dry cupboard', quantityNote: '4 packs', packedOrUseBy: 'use-by on pack', ingredients: 'wheat, sugar', allergens: 'gluten', sourceFssaiNo: '10012345678901', handlingNote: 'unopened' }, photos: [{ id: 'p1', name: 'pack.jpg', scenario: 'clean' }], ...o });

// drive an assignment up to AT_PICKUP
function toPickup(s, a) {
  const now = s.clock.now;
  const l = s.listings[a.listingId];
  Dsp.acceptOffer(s, a.id, now);
  Dsp.departPickup(s, a.id, now);
  s.couriers[a.courierId].loc = { ...s.donors[l.donorId].loc };
  Dsp.arrivePickup(s, a.id, now);
  return s.assignments[a.id];
}
const photoOf = (now, readingC, o = {}) => ({ id: 'ph_' + now, source: 'live', capturedAt: now, readingC, ...o });
function runGate(s, aid, o = {}) {
  const now = s.clock.now;
  const a = s.assignments[aid];
  const l = s.listings[a.listingId];
  const cooked = l.triage.requirements.needsThermometer;
  W.gateSubmit(s, aid, 1, { hygiene: true, boxReady: true, kit: true }, now);
  W.gateSubmit(s, aid, 2, cooked ? { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt } : { labelSeen: true, unmasked: true, observedUseBy: l.prep.useBy }, now);
  W.gateSubmit(s, aid, 3, cooked ? { tempC: o.tempC ?? 64, photo: photoOf(now, o.tempC ?? 64) } : {}, now);
  W.gateSubmit(s, aid, 4, { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true }, now);
  return W.gateSubmit(s, aid, 5, { otp: Dsp.donorOtp(s, s.assignments[aid]), stickerPlaced: true }, now);
}
const firstOffer = (s, lid) => Object.values(s.assignments).find((a) => a.listingId === lid && a.state === AS.OFFERED);
function advance(s, mins) {
  const steps = Math.ceil((mins * 60) / 10);
  for (let i = 0; i < steps; i++) { s.clock.now += 10000; Dsp.dispatchTick(s, s.clock.now); }
}
function fullDelivery(s, donorId = 'don_banquet', tpl = 't1') {
  const l = W.createListing(s, donorId, tplInput(s, donorId, tpl), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  runGate(s, a.id);
  const hub = s.hubs[a.hubId];
  s.couriers[a.courierId].loc = { ...hub.loc };
  W.hubCheckin(s, a.id, { qrPayload: hubQrPayload(hub, s.clock.now) }, s.clock.now);
  return { l, a, hub };
}

// ============ util / audit / state machine ============
test('sha256 known vectors', () => {
  eq(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  eq(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  eq(sha256('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
});
test('stableStringify is key-order independent', () => eq(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] }), stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 })));
test('audit chain verifies and detects edits and deletions', () => {
  const s = fresh();
  for (let i = 0; i < 5; i++) append(s, { type: 'T' + i, actor: { role: 'system', id: 'x' }, data: { i } }, T0 + i);
  ok(verifyChain(s.audit).ok);
  s.audit[2].data.i = 99;
  const r = verifyChain(s.audit);
  ok(!r.ok && r.brokenAt === 2, 'edit detected at 2');
  const s2 = fresh();
  for (let i = 0; i < 5; i++) append(s2, { type: 'T' + i, actor: { role: 'system', id: 'x' }, data: { i } }, T0 + i);
  s2.audit.splice(1, 1);
  ok(!verifyChain(s2.audit).ok, 'deletion detected');
});
test('state machine rejects illegal transitions', () => {
  ok(canTransition(LS.QUEUED, LS.OFFERED));
  ok(!canTransition(LS.IN_TRANSIT, LS.QUEUED), 'cannot re-queue after custody');
  ok(!canTransition(LS.QUEUED, LS.DELIVERED));
  const l = { id: 'x', status: LS.QUEUED, statusHistory: [] };
  throwsCode(() => transition(l, LS.DELIVERED, 1), 'ILLEGAL_TRANSITION');
});

// ============ risk engine ============
const tri = (s, donorId, input, o = {}) => W.buildDraft(s, donorId, input, o.now ?? s.clock.now).triage;
test('Tier 1 hot-held rice 40 min after cooking is accepted with conditions', () => {
  const s = fresh();
  const t = tri(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'));
  eq(t.verdict, 'accept_conditions');
  eq(t.clock.kind, 'hot');
  eq(t.requirements.courierClass, 'paid_or_ngo');
});
test('banned flags always reject', () => {
  const s = fresh();
  for (const f of ['plateLeftover', 'buffetTray', 'rawEggMayo', 'reheatedBefore']) {
    const t = tri(s, 'don_banquet', tplInput(s, 'don_banquet', 't1', { flags: { [f]: true } }));
    eq(t.verdict, 'reject', f);
  }
});
test('Tier 2 donors cannot list cooked food', () => {
  const s = fresh();
  const t = tri(s, 'don_house', { ...tplInput(s, 'don_banquet', 't1'), containerMode: 'none' });
  eq(t.verdict, 'reject');
  ok(t.reasons.some((r) => r.code === 'TIER2_RESTRICTED'));
});
test('cooked food needs a licensed donor', () => {
  const s = fresh();
  s.donors.don_hostel.fssai.valid = false;
  const t = tri(s, 'don_hostel', tplInput(s, 'don_hostel', 't1'));
  ok(t.reasons.some((r) => r.code === 'DONOR_NOT_LICENSED') && t.verdict === 'reject');
});
test('warm (ambient) rice: danger-zone clock and window rules', () => {
  const s = fresh();
  const amb = (minAgo, extra = {}) => tplInput(s, 'don_banquet', 't1', { holding: 'ambient', cookedAt: s.clock.now - minAgo * MIN, ...extra });
  eq(tri(s, 'don_banquet', amb(30)).verdict, 'accept_conditions');
  const c = tri(s, 'don_banquet', amb(30)).clock;
  eq(c.kind, 'warm');
  eq(Math.round((c.deliverBy - (s.clock.now - 30 * MIN)) / MIN), 90, 'deliver by = 120-30 buffer');
  eq(tri(s, 'don_banquet', amb(100)).verdict, 'reject', '100 min is too late for a 20-min viable window');
  s.env.ambientC = 38;
  eq(computeClock({ category: 'rice_dish', prep: { holding: 'ambient', cookedAt: s.clock.now }, pickupBy: s.clock.now }, s.clock.now, 38).limitMin, 90, 'hot weather limit');
  eq(tri(s, 'don_banquet', amb(45)).verdict, 'reject', 'hot weather: 45 min in danger zone leaves <20 min');
});
test('cold-only items need the chilled path + cooling log', () => {
  const s = fresh();
  const base = tplInput(s, 'don_hostel', 't4');
  eq(tri(s, 'don_hostel', { ...base, holding: 'ambient' }).verdict, 'reject');
  eq(tri(s, 'don_hostel', { ...base, coolingLogOk: false }).verdict, 'reject');
  ok(['accept', 'accept_conditions'].includes(tri(s, 'don_hostel', base).verdict));
});
test('packaged food: shelf life, seal and label rules', () => {
  const s = fresh();
  eq(tri(s, 'don_bakery', packagedInput({ category: 'bakery_packaged' })).verdict, 'accept');
  eq(tri(s, 'don_bakery', packagedInput({ useBy: s.clock.now + 5 * HOUR })).verdict, 'reject');
  eq(tri(s, 'don_bakery', packagedInput({ sealIntact: false })).verdict, 'reject');
  eq(tri(s, 'don_bakery', packagedInput({ labelIntact: false })).verdict, 'reject');
});
test('AI triage can reject or send to review but never approve', () => {
  const s = fresh();
  const bad = W.buildDraft(s, 'don_house', t2Input(s.clock.now, { photos: [{ id: 'p', name: 'x', scenario: 'tampered_seal' }] }), s.clock.now);
  eq(bad.triage.verdict, 'reject');
  const clean = W.buildDraft(s, 'don_house', t2Input(s.clock.now), s.clock.now);
  ok(['accept', 'review'].includes(clean.triage.verdict));
  eq(clean.ai.canApprove, false);
  const lowQ = analyzePhotos({}, [{ id: 'q', name: 'dark.jpg', scenario: 'clean', quality: { brightness: 12, sharpness: 2 } }]);
  eq(lowQ.overall, 'flag');
  s.donors.don_house.reliability.score = 30;
  eq(W.buildDraft(s, 'don_house', t2Input(s.clock.now), s.clock.now).triage.verdict, 'review', 'low reliability goes to a human');
});
test('pickup temperature evaluation', () => {
  const s = fresh();
  const mk = (kind) => ({ prep: {}, triage: { clock: { kind } } });
  eq(evaluatePickupTemp(mk('hot'), 62, 24).result, 'pass');
  eq(evaluatePickupTemp(mk('hot'), 41, 24).result, 'fail');
  eq(evaluatePickupTemp(mk('cold'), 4, 24).result, 'pass');
  eq(evaluatePickupTemp(mk('cold'), 6.5, 24).result, 'conditional');
  eq(evaluatePickupTemp(mk('cold'), 9, 24).result, 'fail');
  eq(evaluatePickupTemp(mk('warm'), 30, 24).result, 'pass');
  eq(evaluatePickupTemp(mk('warm'), 70, 24).code, 'DECLARATION_MISMATCH');
  ok(evaluatePickupTemp({ prep: { donorProbeC: 65 }, triage: { clock: { kind: 'hot' } } }, 40, 24).outlier);
});
test('hub arrival verdict + temperature consistency', () => {
  const hubReheat = { caps: { canReheat: true } };
  const l = { triage: { clock: { kind: 'hot', deliverBy: T0 + HOUR } } };
  eq(hubArrivalVerdict(l, 63, hubReheat, T0).result, 'pass');
  eq(hubArrivalVerdict(l, 50, hubReheat, T0).result, 'conditional');
  eq(hubArrivalVerdict(l, 50, { caps: { canReheat: false } }, T0).result, 'fail');
  ok(tempConsistency(70, 69, 30, true).ok);
  ok(!tempConsistency(70, 25, 20, true).ok, 'a 45 C drop in 20 minutes in an insulated box is implausible');
});
test('records: Schedule-II has exactly the 12 gazetted items; label has the Reg 6(3) fields', () => {
  eq(SCHEDULE_II_FIELDS.length, 12);
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const rec = buildScheduleII(s, l, null, null);
  for (const [k] of SCHEDULE_II_FIELDS) ok(k in rec, 'missing ' + k);
  const lab = buildLabel(l, s.donors.don_banquet);
  for (const k of ['nameOfFood', 'source', 'dateOfPreparation', 'lastDateOfConsumption', 'vegNonVeg']) ok(lab[k], 'label ' + k);
});

// ============ listing + dispatch ============
test('creating a listing writes the audit chain and queues offers (paid/NGO couriers only for high-risk food)', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  eq(l.status, LS.OFFERED);
  const offers = Object.values(s.assignments).filter((a) => a.listingId === l.id);
  eq(offers.length, 1, 'sequential: one offer at a time');
  ok(['paid_fleet', 'ngo_team'].includes(s.couriers[offers[0].courierId].class));
  ok(s.audit.some((e) => e.type === 'DECLARATION_ATTESTED') && s.audit.some((e) => e.type === 'TRIAGE_RESULT'));
  ok(verifyChain(s.audit).ok);
  ok(l.container.containerIds.length >= 1, 'containers reserved');
});
test('attestation is mandatory; Tier 2 questionnaire is mandatory', () => {
  const s = fresh();
  throwsCode(() => W.createListing(s, 'don_banquet', { ...tplInput(s, 'don_banquet', 't1'), attest: false }, s.clock.now), 'ATTESTATION_REQUIRED');
  throwsCode(() => W.createListing(s, 'don_house', { ...t2Input(s.clock.now), questionnaire: {} }, s.clock.now), 'QUESTIONNAIRE_INCOMPLETE');
  throwsCode(() => W.createListing(s, 'don_house', { ...t2Input(s.clock.now), photos: [] }, s.clock.now), 'QUESTIONNAIRE_INCOMPLETE');
});
test('no containers on hand blocks a platform-container listing', () => {
  const s = fresh();
  for (const c of Object.values(s.containers)) if (c.holder.id === 'don_banquet') c.state = 'lost';
  throwsCode(() => W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now), 'NO_CONTAINERS');
});
test('volunteers without a kit are never offered cooked food; they can take sealed packaged food', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_bakery', packagedInput({ category: 'bakery_packaged', portions: 10 }), s.clock.now);
  const off = firstOffer(s, l.id);
  ok(off, 'packaged offer made');
  const rows = Dsp.eligibleCouriers(s, W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't2'), s.clock.now), s.clock.now);
  ok(rows.filter((r) => r.courier.class === 'volunteer').every((r) => !r.ok), 'volunteers rejected for high-risk food');
});
test('offer timeout after 2 minutes re-assigns to the next courier and logs it', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const first = firstOffer(s, l.id);
  advance(s, 2.2);
  eq(s.assignments[first.id].state, AS.EXPIRED);
  const second = firstOffer(s, l.id);
  ok(second && second.courierId !== first.courierId, 'a different courier is offered next');
  ok(l.declinedBy.includes(first.courierId));
  ok(s.audit.some((e) => e.type === 'OFFER_TIMEOUT') && s.audit.some((e) => e.type === 'REASSIGN_NEXT_IN_QUEUE'));
  ok(s.couriers[first.courierId].reliability.score < 91 || s.couriers[first.courierId].reliability.score < 90, 'timeout costs reliability');
});
test('paid-fleet fallback is booked after repeated misses', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  advance(s, 8);
  ok(l.fallbackBooked, 'fallback booked');
  ok(s.audit.some((e) => e.type === 'PAID_FALLBACK_BOOKED'));
});
test('decay guard aborts to a valorisation partner when no courier can make the window', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1', { holding: 'ambient', cookedAt: s.clock.now - 30 * MIN }), s.clock.now);
  for (const c of Object.values(s.couriers)) c.status = 'offline'; // nobody available
  const aggTpl = s.couriers.agg_template; aggTpl.status = 'offline';
  s.couriers.agg_template.class = 'none'; // disable fallback for this test
  Object.values(s.assignments).forEach((a) => { if (a.state === AS.OFFERED) a.state = AS.EXPIRED; });
  l.status = LS.QUEUED; // (offers expired)
  advance(s, 70);
  eq(s.listings[l.id].status, LS.ABORTED);
  ok(s.listings[l.id].diversion.partnerId, 'diverted to a partner');
  ok(s.audit.some((e) => e.type === 'DECAY_GUARD_ABORT'));
  ok(s.containers[l.container.containerIds[0]].state === 'clean_with_donor', 'unused containers released');
});
test('re-assignment recomputes the safe window (guard runs inside reassign)', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1', { holding: 'ambient', cookedAt: s.clock.now - 25 * MIN }), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  s.clock.now += 100 * MIN; // courier stalls for a very long time
  Dsp.courierCancel(s, a.id, 'flat tyre', s.clock.now);
  eq(s.listings[l.id].status, LS.ABORTED, 'cancel after the window closed leads to abort, not another offer');
});
test('Tier 1 outranks Tier 2 at equal urgency; urgent listings outrank relaxed ones', () => {
  const s = fresh();
  const l1 = W.createListing(s, 'don_bakery', packagedInput({ category: 'bakery_packaged', portions: 5 }), s.clock.now);
  const l2 = W.createListing(s, 'don_house', t2Input(s.clock.now), s.clock.now);
  ok(Dsp.priorityOf(l1, s.clock.now) > Dsp.priorityOf(l2, s.clock.now));
  const urgent = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1', { holding: 'ambient', cookedAt: s.clock.now - 50 * MIN }), s.clock.now);
  const relaxed = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't2', { holding: 'hot_held', cookedAt: s.clock.now - 5 * MIN }), s.clock.now);
  ok(Dsp.priorityOf(urgent, s.clock.now) > Dsp.priorityOf(relaxed, s.clock.now));
});
test('hub selection respects veg-only, sealed-only and capacity', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_canteen', tplInput(s, 'don_canteen', 't3'), s.clock.now); // egg curry (non-veg tag)
  const hs = Dsp.pickHub(s, l, s.donors.don_canteen.loc, s.clock.now, {});
  ok(hs.best && hs.best.caps.diet.includes('nonveg'));
  ok(hs.rejected.some((r) => r.hub.id === 'hub_stars'), 'children\'s home rejected for cooked food');
  ok(hs.rejected.some((r) => r.hub.id === 'hub_seva' && r.why.some((w) => w.includes('closed'))));
});

// ============ pickup gate ============
test('gate steps cannot be skipped', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 63, photo: photoOf(s.clock.now, 63) }, s.clock.now), 'GATE_ORDER');
  throwsCode(() => W.gateSubmit(s, a.id, 5, { otp: '0000', stickerPlaced: true }, s.clock.now), 'GATE_ORDER');
});
test('thermometer photo must be live, fresh and match the typed reading', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  const now = s.clock.now;
  W.gateSubmit(s, a.id, 1, { hygiene: true, boxReady: true, kit: true }, now);
  W.gateSubmit(s, a.id, 2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt }, now);
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now, 64, { source: 'gallery' }) }, now), 'PHOTO_NOT_LIVE');
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now - 10 * MIN, 64) }, now), 'PHOTO_STALE');
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now, 58) }, now), 'PHOTO_READING_MISMATCH');
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now, 58) }, now), 'PHOTO_READING_MISMATCH');
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now, 58) }, now), 'PHOTO_READING_MISMATCH');
  ok(s.audit.some((e) => e.type === 'COURIER_FLAGGED'), 'third mismatch flags the courier');
  eq(s.assignments[a.id].payout.status, 'frozen');
});
test('wrong OTP three times locks the handover and opens a ticket', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  const now = s.clock.now;
  W.gateSubmit(s, a.id, 1, { hygiene: true, boxReady: true, kit: true }, now);
  W.gateSubmit(s, a.id, 2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt }, now);
  W.gateSubmit(s, a.id, 3, { tempC: 65, photo: photoOf(now, 65) }, now);
  W.gateSubmit(s, a.id, 4, { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true }, now);
  throwsCode(() => W.gateSubmit(s, a.id, 5, { otp: 'xxxx', stickerPlaced: true }, now), 'OTP_WRONG');
  throwsCode(() => W.gateSubmit(s, a.id, 5, { otp: 'xxxx', stickerPlaced: true }, now), 'OTP_WRONG');
  throwsCode(() => W.gateSubmit(s, a.id, 5, { otp: 'xxxx', stickerPlaced: true }, now), 'OTP_LOCKED');
  ok(s.tickets.some((t) => t.type === 'OTP_LOCK'));
});
test('happy path: custody transfers, Schedule-II locks, containers get seals', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  const r = runGate(s, a.id);
  eq(r.done, 5);
  eq(s.listings[l.id].status, LS.IN_TRANSIT);
  eq(s.assignments[a.id].state, AS.IN_TRANSIT);
  ok(s.listings[l.id].scheduleII.lockedHash, 'schedule II hash recorded');
  ok(l.container.containerIds.every((id) => s.containers[id].state === 'in_transit' && s.containers[id].sealNo));
  const ev = s.audit.find((e) => e.type === 'CUSTODY_TRANSFERRED');
  ok(ev && ev.data.note.includes('Does not transfer legal liability'));
  ok(verifyChain(s.audit).ok);
});
test('unsafe temperature: gate fails, courier refuses, listing is diverted and the donor gets a strike', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  const now = s.clock.now;
  W.gateSubmit(s, a.id, 1, { hygiene: true, boxReady: true, kit: true }, now);
  W.gateSubmit(s, a.id, 2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt }, now);
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 38, photo: photoOf(now, 38) }, now), 'HOT_CHAIN_BROKEN');
  W.rejectAtPickup(s, a.id, 'temperature', now);
  eq(s.listings[l.id].status, LS.ABORTED);
  eq(s.donors.don_banquet.strikes, 1);
  eq(s.couriers[a.courierId].currentAssignmentId, null);
});
test('thermometer failure: ticket, ops approval enables a backup reading with a shorter window', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  const now = s.clock.now;
  W.gateSubmit(s, a.id, 1, { hygiene: true, boxReady: true, kit: true }, now);
  W.gateSubmit(s, a.id, 2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt }, now);
  const { ticket } = W.reportThermometerFailure(s, a.id, now);
  throwsCode(() => W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now, 64), instrument: 'backup' }, now), 'THERMOMETER_FAILURE_PENDING');
  const before = Dsp.effectiveDeliverBy(l);
  W.resolveTicket(s, ticket.id, 'approve_backup', 'ops', now);
  ok(Dsp.effectiveDeliverBy(l) <= before);
  W.gateSubmit(s, a.id, 3, { tempC: 64, photo: photoOf(now, 64), instrument: 'backup' }, now);
});

// ============ hub + delivery ============
test('hub check-in needs geofence and a valid, unexpired rotating QR', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  runGate(s, a.id);
  const hub = s.hubs[s.assignments[a.id].hubId];
  throwsCode(() => W.hubCheckin(s, a.id, { qrPayload: hubQrPayload(hub, s.clock.now) }, s.clock.now), 'OUTSIDE_GEOFENCE');
  s.couriers[a.courierId].loc = { ...hub.loc };
  throwsCode(() => W.hubCheckin(s, a.id, { qrPayload: 'AHR1|' + hub.id + '|DEADBEEF' }, s.clock.now), 'QR_INVALID');
  const oldQr = hubQrPayload(hub, s.clock.now);
  s.clock.now += 3 * MIN; // two slots later
  throwsCode(() => W.hubCheckin(s, a.id, { qrPayload: oldQr }, s.clock.now), 'QR_INVALID');
  W.hubCheckin(s, a.id, { qrPayload: hubQrPayload(hub, s.clock.now) }, s.clock.now);
  eq(s.assignments[a.id].state, AS.AT_HUB);
});
test('full delivery: inspect, OTP, photo -> DELIVERED, payout released only after all checks', () => {
  const s = fresh();
  const { l, a, hub } = fullDelivery(s);
  const now = s.clock.now;
  throwsCode(() => W.hubIssueOtp(s, hub.id, a.id, now), 'NOT_INSPECTED');
  W.hubInspect(s, hub.id, a.id, { sealOk: true, tempC: 62, accept: true }, now);
  const { otp } = W.hubIssueOtp(s, hub.id, a.id, now);
  throwsCode(() => W.hubConfirm(s, a.id, { otp: '9999', photo: photoOf(now, null) }, now), 'OTP_WRONG');
  throwsCode(() => W.hubConfirm(s, a.id, { otp, photo: { id: 'g', source: 'gallery', capturedAt: now } }, now), 'PHOTO_NOT_LIVE');
  W.hubConfirm(s, a.id, { otp, photo: photoOf(now, null) }, now);
  eq(s.listings[l.id].status, LS.DELIVERED);
  eq(s.assignments[a.id].payout.status, 'released');
  ok(s.ledger.length === 1);
  ok(s.hubs[hub.id].capacity.used === l.portions);
  W.hubRecordServed(s, hub.id, l.id, 80, now);
  eq(s.listings[l.id].status, LS.CLOSED);
  ok(buildScheduleII(s, s.listings[l.id], s.assignments[a.id], hub).distributionDate !== 'Pending');
});
test('hub rejects broken seal: courier flagged, payout frozen, food diverted', () => {
  const s = fresh();
  const { l, a, hub } = fullDelivery(s);
  W.hubInspect(s, hub.id, a.id, { sealOk: false, tempC: 62, accept: false }, s.clock.now);
  eq(s.listings[l.id].status, LS.ABORTED);
  eq(s.assignments[a.id].payout.status, 'frozen');
  ok(s.couriers[a.courierId].reliability.flags >= 1);
  ok(s.assignments[a.id].divertTo, 'courier is told where to take the food');
});
test('implausible pickup->hub temperature change flags the courier (faked reading)', () => {
  const s = fresh();
  const { l, a, hub } = fullDelivery(s);
  s.clock.now += 20 * MIN;
  W.hubInspect(s, hub.id, a.id, { sealOk: true, tempC: 61, accept: true }, s.clock.now); // 64 -> 61: fine
  ok(!s.assignments[a.id].tempInconsistent);
  const s2 = fresh();
  const f = fullDelivery(s2);
  s2.assignments[f.a.id].pickupTempC = 95; // courier typed a wildly high reading
  s2.clock.now += 10 * MIN;
  W.hubInspect(s2, f.hub.id, f.a.id, { sealOk: true, tempC: 62, accept: true }, s2.clock.now);
  ok(s2.assignments[f.a.id].tempInconsistent, 'inconsistency detected');
  eq(s2.assignments[f.a.id].payout.status, 'frozen');
});
test('hub closing while the courier is in transit re-routes to another hub; no hub left -> abort', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  runGate(s, a.id);
  const old = s.assignments[a.id].hubId;
  W.hubSetStatus(s, old, 'closed', s.clock.now);
  Dsp.dispatchTick(s, s.clock.now);
  const nu = s.listings[l.id].currentHubId;
  ok(nu && nu !== old, 're-routed');
  ok(s.audit.some((e) => e.type === 'HUB_REROUTED'));
  for (const h of Object.values(s.hubs)) h.status = 'closed';
  Dsp.dispatchTick(s, s.clock.now);
  eq(s.listings[l.id].status, LS.ABORTED);
});
test('hub at capacity rejection re-routes (not an unsafe-food abort)', () => {
  const s = fresh();
  const { l, a, hub } = fullDelivery(s);
  W.hubInspect(s, hub.id, a.id, { sealOk: true, tempC: 62, accept: false, reason: 'capacity_full' }, s.clock.now);
  eq(s.listings[l.id].status, LS.IN_TRANSIT);
  ok(s.listings[l.id].currentHubId !== hub.id);
});
test('three flags ban a courier automatically', () => {
  const s = fresh();
  for (let i = 0; i < 3; i++) W.flagCourier(s, 'cou_arjun', 'TEST', null, null, s.clock.now, 'x');
  ok(s.couriers.cou_arjun.banned);
});
test('containers follow the wash loop; lost containers forfeit the deposit', () => {
  const s = fresh();
  const { l, a, hub } = fullDelivery(s);
  W.hubInspect(s, hub.id, a.id, { sealOk: true, tempC: 62, accept: true }, s.clock.now);
  const { otp } = W.hubIssueOtp(s, hub.id, a.id, s.clock.now);
  W.hubConfirm(s, a.id, { otp, photo: photoOf(s.clock.now, null) }, s.clock.now);
  const cid = l.container.containerIds[0];
  eq(s.containers[cid].state, 'at_hub_full');
  W.containerAction(s, cid, 'emptied', {}, 'hub:' + hub.id, s.clock.now);
  W.containerAction(s, cid, 'washed', {}, 'hub:' + hub.id, s.clock.now);
  eq(s.containers[cid].state, 'clean_at_hub');
  W.containerAction(s, cid, 'return_to_donor', { donorId: 'don_banquet' }, 'ops:ops', s.clock.now);
  eq(s.containers[cid].state, 'clean_with_donor');
  W.containerAction(s, cid, 'lost', {}, 'ops:ops', s.clock.now);
  eq(s.billing.depositForfeitedInr, CFG.billing.depositPerContainerInr);
  throwsCode(() => W.containerAction(s, cid, 'washed', {}, 'ops:ops', s.clock.now), 'BAD_CONTAINER_STATE');
});
test('offline outbox: queued gate steps apply in order on sync; a wrong OTP stops the batch', () => {
  const s = fresh();
  const l = W.createListing(s, 'don_banquet', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  const a = toPickup(s, firstOffer(s, l.id));
  const now = s.clock.now;
  const ops = [
    { kind: 'gate', aid: a.id, step: 1, body: { hygiene: true, boxReady: true, kit: true }, clientTs: now },
    { kind: 'gate', aid: a.id, step: 2, body: { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt }, clientTs: now },
    { kind: 'gate', aid: a.id, step: 3, body: { tempC: 64, photo: photoOf(now, 64) }, clientTs: now },
    { kind: 'gate', aid: a.id, step: 4, body: { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true }, clientTs: now },
    { kind: 'gate', aid: a.id, step: 5, body: { otp: 'bad!', stickerPlaced: true }, clientTs: now },
  ];
  const res = W.syncOutbox(s, a.courierId, ops, now + 60000);
  eq(res.filter((r) => r.ok).length, 4);
  ok(!res[4].ok && res[4].code === 'OTP_WRONG');
  ok(s.audit.some((e) => e.type === 'OFFLINE_SYNC_CONFLICT'));
  ok(s.audit.some((e) => e.type === 'SAFETY_GATE_STEP' && e.offline));
});

// ============ API / RBAC ============
const asDonor = (id) => ({ role: 'donor', id });
test('RBAC: roles cannot call each other\'s endpoints; donors cannot read other donors\' listings', () => {
  const s = fresh();
  const r1 = apiRequest(s, { role: 'courier', id: 'cou_arjun' }, 'POST /donor/listings', {}, s.clock.now);
  eq(r1.status, 403);
  const input = tplInput(s, 'don_banquet', 't1');
  const mk = apiRequest(s, asDonor('don_banquet'), 'POST /donor/listings', input, s.clock.now);
  eq(mk.status, 201);
  const other = apiRequest(s, asDonor('don_hostel'), 'GET /donor/listings/' + mk.data.id, null, s.clock.now);
  eq(other.status, 404);
  const hubTry = apiRequest(s, { role: 'hub', id: 'hub_shanti' }, 'POST /courier/assignments/x/accept', {}, s.clock.now);
  eq(hubTry.status, 403);
});
test('RBAC: donor OTP is only visible while the courier is at the pickup point', () => {
  const s = fresh();
  const mk = apiRequest(s, asDonor('don_banquet'), 'POST /donor/listings', tplInput(s, 'don_banquet', 't1'), s.clock.now);
  eq(apiRequest(s, asDonor('don_banquet'), `GET /donor/listings/${mk.data.id}/otp`, null, s.clock.now).status, 409);
  const a = toPickup(s, firstOffer(s, mk.data.id));
  const r = apiRequest(s, asDonor('don_banquet'), `GET /donor/listings/${mk.data.id}/otp`, null, s.clock.now);
  eq(r.status, 200);
  eq(r.data.otp, Dsp.donorOtp(s, a));
});
test('API: courier cannot read the hub OTP; hub cannot inspect another hub\'s delivery', () => {
  const s = fresh();
  const { a, hub } = fullDelivery(s);
  const other = Object.values(s.hubs).find((h) => h.id !== hub.id);
  eq(apiRequest(s, { role: 'hub', id: other.id }, `POST /hub/deliveries/${a.id}/inspect`, { sealOk: true, tempC: 62 }, s.clock.now).status, 403);
  eq(apiRequest(s, { role: 'courier', id: a.courierId }, `POST /hub/deliveries/${a.id}/otp`, {}, s.clock.now).status, 403);
});

// ============ schema conformance (docs/schemas vs real engine objects) ============
function validate(schema, v, path = '$', errs = []) {
  const types = [].concat(schema.type || []);
  if (schema.enum && !schema.enum.some((x) => JSON.stringify(x) === JSON.stringify(v))) errs.push(`${path}: ${JSON.stringify(v)} not in enum ${JSON.stringify(schema.enum)}`);
  if (types.length) {
    const tt = v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
    if (!types.some((x) => x === tt || (x === 'number' && tt === 'integer'))) errs.push(`${path}: expected ${types.join('|')} got ${tt}`);
  }
  if (schema.minLength && typeof v === 'string' && v.length < schema.minLength) errs.push(`${path}: too short`);
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of schema.required || []) if (!(k in v)) errs.push(`${path}.${k} is required but missing`);
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in v && v[k] !== undefined) validate(sub, v[k], `${path}.${k}`, errs);
  }
  if (Array.isArray(v) && schema.items) v.forEach((x, i) => validate(schema.items, x, `${path}[${i}]`, errs));
  return errs;
}
async function testAsync(name, fn) {
  try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: String(e.stack || e) }); }
}
await testAsync('docs/schemas match real engine objects (Donor, Listing, Audit, Assignment, Hub, Container)', async () => {
  const load = async (n) => (await fetch(`../docs/schemas/${n}.schema.json`)).json();
  const [Donor, Listing, Audit, Assign, Hub, Cont] = await Promise.all(['Donor', 'SurplusListing', 'SafetyAuditLog', 'CourierAssignment', 'VerifiedHub', 'ContainerAsset'].map(load));
  const s = fresh();
  const { l, a, hub } = fullDelivery(s);
  W.hubInspect(s, hub.id, a.id, { sealOk: true, tempC: 62, accept: true }, s.clock.now);
  const { otp } = W.hubIssueOtp(s, hub.id, a.id, s.clock.now);
  W.hubConfirm(s, a.id, { otp, photo: photoOf(s.clock.now, null) }, s.clock.now);
  const errs = [];
  for (const d of Object.values(s.donors)) errs.push(...validate(Donor, d, 'donor:' + d.id));
  errs.push(...validate(Listing, s.listings[l.id], 'listing'));
  const t2 = W.createListing(s, 'don_house', t2Input(s.clock.now), s.clock.now);
  errs.push(...validate(Listing, t2, 'listing(tier2)'));
  for (const e of s.audit) errs.push(...validate(Audit, e, 'audit#' + e.seq));
  errs.push(...validate(Assign, s.assignments[a.id], 'assignment'));
  for (const h of Object.values(s.hubs)) errs.push(...validate(Hub, h, 'hub:' + h.id));
  for (const c of Object.values(s.containers)) errs.push(...validate(Cont, c, 'container:' + c.id));
  if (errs.length) throw new Error(errs.slice(0, 8).join('\n') + (errs.length > 8 ? `\n(+${errs.length - 8} more)` : ''));
});

// ============ render ============
const pass = results.filter((r) => r.ok).length;
const sum = document.getElementById('sum');
sum.textContent = `${pass} / ${results.length} tests passed`;
sum.className = 'sum ' + (pass === results.length ? 'ok' : 'bad');
document.title = `TESTS ${pass}/${results.length}`;
document.getElementById('out').innerHTML = results
  .map((r) => `<div class="row"><span class="${r.ok ? 'pass' : 'fail'}">${r.ok ? 'PASS' : 'FAIL'}</span> ${r.name}${r.ok ? '' : `<pre>${r.err.replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' })[c])}</pre>`}</div>`)
  .join('');
window.__TESTS = { pass, total: results.length, failed: results.filter((r) => !r.ok).map((r) => r.name), names: results.map((r) => r.name) };
