// Simulation: sped-up clock, courier movement, autopilot actors and one-click demo scenarios.
// Actors (bots) act ONLY through the same RBAC API the UI uses, so audit logs and rules apply to them too.
import { CFG } from './config.js';
import { MIN, distM, moveToward, sha256 } from './util.js';
import { request } from './api.js';
import { dispatchTick, donorOtp, eligibleCouriers } from './engine/dispatch.js';
import { LS, AS } from './engine/statemachine.js';
import { hubQrPayload } from './util.js';
import { listingInputFromTemplate } from './templates.js';
import { hubSetStatus } from './engine/workflow.js';

const D = CFG.dispatch;

// ---------- clock ----------
export function step(s, simDtMs) {
  let remaining = simDtMs;
  while (remaining > 0) {
    const d = Math.min(remaining, 10000);
    s.clock.now += d;
    moveCouriers(s, d);
    dispatchTick(s, s.clock.now);
    autopilot(s);
    remaining -= d;
  }
}

// Humans who are using the app right now (wall-clock ms, keyed "courier:ID" / "hub:ID"). The server writes it on every
// authenticated request; autopilot bots leave those actors alone. Not part of the persisted state.
export const humanSeen = {};
const HUMAN_TTL_MS = 20000;
export const isHuman = (kind, id) => Date.now() - (humanSeen[`${kind}:${id}`] || 0) < HUMAN_TTL_MS;
// A courier whose phone reported a GPS fix in the last 30 s is placed by the phone, not by the simulator.
export const gpsFresh = (c) => !!c.gpsAt && Date.now() - c.gpsAt < 30000;

export function moveCouriers(s, dtMs) {
  for (const c of Object.values(s.couriers)) {
    if (!c.currentAssignmentId) continue;
    const a = s.assignments[c.currentAssignmentId];
    if (!a) continue;
    const l = s.listings[a.listingId];
    let target = null;
    if (a.divertTo && !a.divertDoneAt) target = s.partners[a.divertTo].loc;
    else if (a.state === AS.EN_ROUTE) target = s.donors[l.donorId].loc;
    else if (a.state === AS.IN_TRANSIT) target = s.hubs[a.hubId].loc;
    if (!target) continue;
    if (!gpsFresh(c)) {
      const meters = ((c.speedKmph / D.roadFactor) * 1000 * (dtMs / 1000)) / 3600;
      c.loc = moveToward(c.loc, target, meters);
    }
    if (a.state === AS.EN_ROUTE && distM(c.loc, target) <= D.geofenceM) {
      request(s, { role: 'courier', id: c.id }, `POST /courier/assignments/${a.id}/arrive`, {}, s.clock.now);
    }
  }
}

// ---------- autopilot actors ----------
const hashN = (str, mod) => parseInt(sha256(str).slice(0, 6), 16) % mod;
function wait(s, key, sub, sec) {
  const b = (s.bots[key] ||= {});
  if (b[sub] == null) b[sub] = s.clock.now + sec * 1000;
  return s.clock.now >= b[sub];
}
const photo = (now, readingC) => ({ id: 'ph_bot_' + now, source: 'live', capturedAt: now, readingC });

export function autopilot(s) {
  const now = s.clock.now;
  const ap = s.env.autopilot;
  for (const a of Object.values(s.assignments)) {
    const l = s.listings[a.listingId];
    const c = s.couriers[a.courierId];
    if (!l || !c) continue;
    const cCtx = { role: 'courier', id: c.id };
    const botCourier = !c.virtual ? ap.couriers && !isHuman('courier', c.id) && !s.env.faults.ignoreCouriers.includes(c.id) : true;
    const call = (path, body) => request(s, cCtx, `POST /courier/assignments/${a.id}/${path}`, body || {}, now);

    // one-shot fault: the destination hub closes right after custody transfers
    if (a.state === AS.IN_TRANSIT && a.custody && s.env.faults.closeHubOnCustody) {
      s.env.faults.closeHubOnCustody = false;
      hubSetStatus(s, a.hubId, 'closed', now);
    }

    if (botCourier) {
      if (a.state === AS.OFFERED && !a.auto && wait(s, a.id, 'accept', 15 + hashN(a.id, 25))) call('accept');
      else if (a.state === AS.ACCEPTED && wait(s, a.id, 'depart', 8)) call('depart');
      else if (a.state === AS.AT_PICKUP) botGate(s, a, l, c, call, now);
      else if (a.state === AS.IN_TRANSIT) {
        const hub = s.hubs[a.hubId];
        if (distM(c.loc, hub.loc) <= hub.geofenceM && wait(s, a.id, 'checkin', 4)) {
          const r = call('hub/checkin', { qrPayload: hubQrPayload(hub, now) });
          if (r.error?.code === 'HUB_UNAVAILABLE') delete s.bots[a.id]?.checkin;
        }
      } else if (a.state === AS.AT_HUB && a.hubOtp) {
        const otp = s.bots[a.id]?.hubOtp || s.bots[a.id]?.heardOtp;
        if (otp && wait(s, a.id, 'confirm', 6)) call('hub/confirm', { otp, photo: { id: 'ph_bot_h' + now, source: 'live', capturedAt: now, subject: 'sealed_containers' } });
      } else if (a.state === AS.FAILED && a.divertTo && !a.divertDoneAt) {
        const p = s.partners[a.divertTo];
        if (distM(c.loc, p.loc) <= 200 && wait(s, a.id, 'diverted', 5)) call('diverted');
      }
    }

    // hub bot
    const hub = s.hubs[a.hubId];
    if (hub && ap.hubs && !isHuman('hub', hub.id) && a.state === AS.AT_HUB) {
      const hCtx = { role: 'hub', id: hub.id };
      if (!a.hubInspection && wait(s, a.id, 'inspect', 8)) {
        const cooked = l.triage.requirements.needsThermometer;
        const t = a.pickupTempC != null ? a.pickupTempC + (l.triage.clock.kind === 'cold' ? 1 : -2) : null;
        request(s, hCtx, `POST /hub/deliveries/${a.id}/inspect`, { sealOk: true, tempC: cooked ? t : null, accept: true }, now);
      } else if (a.hubInspection?.accept && !a.hubOtp && wait(s, a.id, 'issueotp', 4)) {
        const r = request(s, hCtx, `POST /hub/deliveries/${a.id}/otp`, {}, now);
        if (r.data) (s.bots[a.id] ||= {}).hubOtp = r.data.otp; // told to the courier verbally
      }
    }
    if (hub && ap.hubs && !isHuman('hub', hub.id) && a.state === AS.DELIVERED && l.status === LS.DELIVERED && wait(s, a.id, 'served', 25)) {
      request(s, { role: 'hub', id: hub.id }, `POST /hub/listings/${l.id}/served`, { count: Math.round(l.portions * 0.92) }, now);
    }
  }
}

function botGate(s, a, l, c, call, now) {
  const step = a.gate.done + 1;
  if (step > 5 || a.gate.thermometerFailure?.status === 'pending') return;
  if (!wait(s, a.id, 'gate' + step, 6)) return;
  const kind = l.triage.clock.kind;
  if (step === 1) call('gate/1', { hygiene: true, boxReady: true, kit: true });
  else if (step === 2) call('gate/2', l.triage.requirements.needsThermometer ? { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt } : { labelSeen: true, unmasked: true, observedUseBy: l.prep.useBy });
  else if (step === 3) {
    if (!l.triage.requirements.needsThermometer) return call('gate/3', {});
    if (s.env.faults.thermometerFails && !a.gate.thermometerFailure) return call('thermometer-failure');
    const base = kind === 'hot' ? 62 : kind === 'cold' ? 3 : kind === 'warm' ? 31 : 27;
    const t = base + hashN(a.id, 4);
    const r = call('gate/3', { tempC: t, photo: photo(now, t), instrument: a.gate.backupApproved ? 'backup' : 'ir' });
    if (r.error?.canReject) call('reject-pickup', { code: r.error.rejectCode || 'temperature' });
  } else if (step === 4) call('gate/4', { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true });
  else if (step === 5) call('gate/5', { otp: donorOtp(s, a), stickerPlaced: true });
}

// ---------- demo scenarios ----------
const donorCtx = (id) => ({ role: 'donor', id });
function post(s, donorId, input) {
  return request(s, donorCtx(donorId), 'POST /donor/listings', input, s.clock.now);
}
function reset(s) {
  s.env.faults = { ignoreCouriers: [], closeHubOnCustody: false, thermometerFails: false, disableFallback: false };
  s.env.autopilot = { couriers: true, hubs: true };
  s.env.ambientC = 24;
  s.env.offline = false;
  s.clock.speed = 60;
  s.clock.running = true;
}

export const SCENARIOS = [
  {
    id: 'happy', title: 'Banquet surplus to a night shelter', blurb: '90 portions of hot biryani, 40 min after cooking. Dispatch offers it to the best paid/NGO courier, the courier runs the 5-step gate, custody transfers, hub receipt closes the loop.',
    run(s) { reset(s); return post(s, 'don_banquet', listingInputFromTemplate(s, 'don_banquet', 't1')); },
  },
  {
    id: 'noshow', title: 'Courier ignores the offer, auto-reassign', blurb: 'The top-ranked courier never answers. After 2 minutes the job moves to the next courier in the queue and the timeout is logged against the first.',
    run(s) {
      reset(s);
      const l = listingInputFromTemplate(s, 'don_hostel', 't1');
      const draft = request(s, donorCtx('don_hostel'), 'POST /donor/listings', l, s.clock.now);
      const first = Object.values(s.assignments).find((a) => a.listingId === draft.data.id);
      if (first) s.env.faults.ignoreCouriers = [first.courierId];
      return draft;
    },
  },
  {
    id: 'hubclose', title: 'Hub closes while the courier is in transit', blurb: 'Right after custody transfers, the destination hub closes. Dispatch re-routes to another open hub that can still be reached inside the safe window.',
    run(s) { reset(s); s.env.faults.closeHubOnCustody = true; return post(s, 'don_canteen', listingInputFromTemplate(s, 'don_canteen', 't1', { cookedMinAgo: 35 })); },
  },
  {
    id: 'decay', title: 'Shelf-life decay guard aborts to composting', blurb: 'Room-temperature rice, nobody responds and the paid fallback is off. Remaining safe time shrinks every tick; when no one can make it, the batch is diverted to a composting partner instead of being served.',
    run(s) {
      reset(s);
      s.env.faults.disableFallback = true;
      s.env.faults.ignoreCouriers = Object.keys(s.couriers);
      s.clock.speed = 300;
      return post(s, 'don_banquet', listingInputFromTemplate(s, 'don_banquet', 't1', { holding: 'ambient', cookedMinAgo: 35, donorProbeC: null }));
    },
  },
  {
    id: 'household', title: 'Household sealed goods (Tier 2 screening)', blurb: 'A household offers factory-sealed biscuits. Questionnaire + AI photo triage + reliability score, then a volunteer carries it to a staffed community fridge. Cooked food is refused for this tier.',
    run(s) {
      reset(s);
      const now = s.clock.now;
      return post(s, 'don_house', {
        title: 'Sealed biscuit packs', category: 'packaged_sealed', portions: 12, kgPerPortion: 0.15, vegStatus: 'veg', sealIntact: true, labelIntact: true,
        useBy: now + 60 * 24 * 3600000, packagedAt: now - 90 * 24 * 3600000, sourceFssaiNo: '10012345678901', containerMode: 'none', pickupWithinMin: 90, attest: true,
        questionnaire: { storage: 'Dry cupboard, unopened', ingredients: 'Wheat flour, sugar, edible oil', allergens: 'Gluten', quantityNote: '6 packs of 2', handlingNote: 'Bought sealed, never opened', packedOrUseBy: 'Use-by on pack', sourceFssaiNo: '10012345678901' },
        photos: [{ id: 'ph_house_1', name: 'biscuits.jpg', scenario: 'clean' }],
      });
    },
  },
  {
    id: 'heat', title: 'Heatwave: the safe window shrinks', blurb: 'Air temperature 38 C cuts the danger-zone limit from 120 to 90 min for high-risk food. The same dish that was acceptable at 24 C is refused at triage.',
    run(s) {
      reset(s);
      s.env.ambientC = 38;
      return post(s, 'don_banquet', listingInputFromTemplate(s, 'don_banquet', 't1', { holding: 'ambient', cookedMinAgo: 45, donorProbeC: null }));
    },
  },
];

export function runScenario(s, id) {
  const sc = SCENARIOS.find((x) => x.id === id);
  if (!sc) return null;
  return { scenario: sc, result: sc.run(s) };
}

export { eligibleCouriers };
