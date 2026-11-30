// Rule-based food-safety triage ("risk engine v0"). Pure functions, no I/O.
// Principles: (1) time + temperature + source + seal decide safety, not a "looks fine" check;
// (2) AI output can only REJECT or DOWNGRADE to human review, never approve;
// (3) numbers marked D in config.js are design choices, not regulations.
import { CFG } from '../config.js';
import { MIN, HOUR } from '../util.js';

export const CATEGORIES = {
  packaged_sealed: { label: 'Sealed packaged food (original label)', risk: 'low', kind: 'packaged', tier2: true },
  dry_staples: { label: 'Dry grains, pulses, flour, spices (sealed)', risk: 'low', kind: 'packaged', tier2: true },
  bakery_packaged: { label: 'Packaged bakery - bread, biscuits, rusk, cake (labelled)', risk: 'low', kind: 'packaged', tier2: true },
  wrapped_snacks: { label: 'Wrapped snacks (labelled)', risk: 'low', kind: 'packaged', tier2: true },
  produce_whole: { label: 'Whole, uncut fruit and vegetables', risk: 'low', kind: 'produce', tier2: false },
  roti_dry: { label: 'Plain rotis / parathas / puris, dry fried snacks', risk: 'medium', kind: 'cooked', cooked: true },
  rice_dish: { label: 'Rice, biryani, pulao, khichdi, noodles', risk: 'high', kind: 'cooked', cooked: true, starch: true },
  dal_curry: { label: 'Dal, curries, gravies, cooked vegetables', risk: 'high', kind: 'cooked', cooked: true },
  dairy_sweet: { label: 'Paneer, khoya, chhena dishes, milk sweets', risk: 'high', kind: 'cooked', cooked: true, dairy: true },
  egg_meat_fish: { label: 'Egg, meat, fish, poultry dishes', risk: 'high', kind: 'cooked', cooked: true, nonveg: true },
  cold_only: { label: 'Curd, raita, kadhi, cut fruit, salad (cold chain only)', risk: 'high', kind: 'cooked', cooked: true, coldOnly: true },
};

export const BANNED_FLAGS = {
  plateLeftover: 'Plate or customer-returned leftovers are not "surplus food" under Reg 2(1)(d) (food not served to customers).',
  buffetTray: 'Self-service buffet trays have an unknown temperature history and may count as served to customers.',
  rawEggMayo: 'Raw-egg mayonnaise / dips (and items dressed with them) are a known outbreak source and banned in several states.',
  reheatedBefore: 'Food that was already reheated once must not be reheated or re-chilled again.',
};

const limitMinutes = (cat, ambientC, S) => (cat.risk === 'high' && ambientC >= S.hotAmbientC ? S.dzLimitHotAmbientMin : S.dzLimitMin);

// Safety clock: when must the food be at a hub (deliverBy) and eaten (safeUntil)?
export function computeClock(listing, now, ambientC = 24, S = CFG.safety) {
  const cat = CATEGORIES[listing.category];
  const p = listing.prep || {};
  if (!cat) return { kind: 'unknown', safeUntil: now, deliverBy: now };
  if (!cat.cooked) {
    const safeUntil = p.useBy ?? now + 48 * HOUR;
    return { kind: 'none', safeUntil, deliverBy: Math.min((listing.pickupBy ?? now) + 12 * HOUR, safeUntil - 12 * HOUR), note: 'Not time-critical (sealed/dry)' };
  }
  const serve = S.serveBufferMin * MIN;
  if (cat.risk === 'medium') {
    const safeUntil = p.cookedAt + S.mediumMaxAgeH * HOUR;
    return { kind: 'ambient_medium', safeUntil, deliverBy: safeUntil - serve, limitMin: S.mediumMaxAgeH * 60 };
  }
  if (p.holding === 'hot_held') {
    const safeUntil = p.cookedAt + S.hotMaxAgeMin * MIN;
    return { kind: 'hot', safeUntil, deliverBy: safeUntil - serve, limitMin: S.hotMaxAgeMin };
  }
  if (p.holding === 'chilled') {
    const safeUntil = p.cookedAt + S.coldMaxAgeH * HOUR;
    return { kind: 'cold', safeUntil, deliverBy: Math.min(safeUntil - serve, (listing.pickupBy ?? now) + S.coldDeliverWithinMin * MIN), limitMin: S.coldMaxAgeH * 60 };
  }
  // ambient / warm: cumulative time in the 5-60 C danger zone
  const dzStart = p.dzStartedAt ?? p.cookedAt;
  const limitMin = limitMinutes(cat, ambientC, S);
  const safeUntil = dzStart + limitMin * MIN;
  return { kind: 'warm', dzStart, dzMinutesNow: (now - dzStart) / MIN, limitMin, safeUntil, deliverBy: safeUntil - serve };
}

export function triageListing(listing, donor, ctx, cfg = CFG) {
  const { now, ambientC = 24, ai = null } = ctx;
  const S = cfg.safety;
  const reasons = [];
  const conditions = [];
  const R = (code, text) => reasons.push({ code, level: 'reject', text });
  const W = (code, text) => reasons.push({ code, level: 'warn', text });
  const I = (code, text) => reasons.push({ code, level: 'info', text });
  const cat = CATEGORIES[listing.category];
  const p = listing.prep || {};
  const f = listing.flags || {};

  if (!cat) {
    R('UNKNOWN_CATEGORY', 'Unknown food category.');
    return finish('reject', null);
  }
  if (donor.status !== 'active') R('DONOR_NOT_ACTIVE', `Donor account is ${donor.status}; listings are blocked.`);

  for (const [k, text] of Object.entries(BANNED_FLAGS)) if (f[k]) R('BANNED_' + k.toUpperCase(), text);

  if (donor.tier === 2 && !cat.tier2) {
    R('TIER2_RESTRICTED', 'Households and small unlicensed donors may give factory-sealed, labelled packaged food only. Cooked or perishable food is refused (Reg 5(1): food must come from a registered/licensed source).');
  }
  if (cat.cooked && !donor.fssai?.valid) R('DONOR_NOT_LICENSED', 'Cooked food is accepted only from FSSAI-licensed or registered kitchens with a valid licence on file.');

  if (cat.kind === 'packaged') {
    if (!p.sealIntact) R('SEAL_BROKEN', 'Pack is opened, torn, swollen or leaking.');
    if (!p.labelIntact) R('LABEL_MISSING', 'The complete original label must be intact and unmasked (Reg 6(2)).');
    if (!p.useBy) R('NO_EXPIRY', 'Use-by / expiry date is missing or unreadable.');
    else if (p.useBy - now < S.minShelfLifeH * HOUR) R('SHELF_LIFE_SHORT', `Less than ${S.minShelfLifeH} h to use-by/expiry; distribution after expiry is barred (Reg 5(3)).`);
    if (donor.tier === 2 && !p.sourceFssaiNo) W('NO_SOURCE_LICENCE', "The manufacturer's FSSAI licence number was not captured from the label; routed to human review.");
  }

  let clock;
  if (cat.cooked) {
    if (!p.cookedAt) R('NO_COOK_TIME', 'Cook-end time is required.');
    else if (p.cookedAt > now + MIN) R('COOK_TIME_FUTURE', 'Cook-end time is in the future.');
    if (!listing.vegStatus) R('NO_VEG_TAG', 'Veg / non-veg tag is mandatory on donated prepared food (Reg 6(3)).');
  }
  clock = computeClock(listing, now, ambientC, S);

  if (cat.cooked && p.cookedAt) {
    if (cat.coldOnly && p.holding !== 'chilled') R('COLD_ONLY', 'Curd, raita, kadhi, cut fruit and salads are accepted only if held at or below 5 C.');
    if (p.holding === 'chilled' && !p.coolingLogOk) R('NO_COOLING_LOG', 'Chilled cooked food needs a cooling log (60 to 21 C within 2 h, then 21 to 5 C within 4 h).');
    if (clock.kind === 'warm') {
      if (clock.dzMinutesNow >= clock.limitMin) R('DZ_LIMIT_EXCEEDED', `Already ${Math.round(clock.dzMinutesNow)} min in the 5-60 C danger zone (limit ${clock.limitMin} min).`);
      if (ambientC >= S.hotAmbientC && cat.risk === 'high') conditions.push(`Hot weather (${ambientC} C): the danger-zone limit is cut to ${S.dzLimitHotAmbientMin} min.`);
      conditions.push('Serve immediately on arrival; reheat to a core of at least 74 C once.');
    }
    if (clock.kind === 'hot') conditions.push('Keep at 60 C or above in a pre-heated insulated carrier; re-probe at the hub.');
    if (clock.kind === 'cold') conditions.push('Keep at 5 C or below with ice packs; hub needs a cold room.');
    if (cat.risk === 'medium' && clock.safeUntil <= now) R('MEDIUM_TOO_OLD', `Older than ${S.mediumMaxAgeH} h from cooking.`);
    const remaining = clock.deliverBy - now;
    if (!reasons.some((r) => r.level === 'reject') && remaining < S.minViableWindowMin * MIN) {
      R('WINDOW_TOO_SHORT', `Only ${Math.max(0, Math.round(remaining / MIN))} min left to reach a hub with the ${S.serveBufferMin}-min serving buffer; cannot be delivered safely.`);
    }
  }

  if (ai) {
    for (const c of ai.checks) {
      if (c.status === 'fail') R('AI_' + c.id.toUpperCase(), `Photo check failed - ${c.label}: ${c.detail}`);
      else if (c.status === 'flag') W('AI_' + c.id.toUpperCase(), `Photo check flagged - ${c.label}: ${c.detail}`);
    }
  }

  let verdict;
  if (reasons.some((r) => r.level === 'reject')) verdict = 'reject';
  else if (donor.tier === 2 && (donor.reliability.score < cfg.reliability.donorReviewBelow || reasons.some((r) => r.level === 'warn'))) verdict = 'review';
  else verdict = conditions.length ? 'accept_conditions' : 'accept';
  if (verdict === 'accept' || verdict === 'accept_conditions') I('RULES_PASSED', 'Passed listing rules. This is not a food-safety test: temperature and seal are verified by the courier at pickup.');
  return finish(verdict, clock);

  function finish(v, clk) {
    return {
      verdict: v,
      risk: cat?.risk ?? 'high',
      reasons,
      conditions,
      clock: clk,
      requirements: requirementsFor(cat, clk),
      at: now,
    };
  }
}

export function requirementsFor(cat, clock) {
  if (!cat) return { courierClass: 'paid_or_ngo', needsThermometer: true, hub: { acceptsCooked: true, canReheat: true, coldRoom: false, sealedOnly: false } };
  return {
    courierClass: cat.risk === 'low' ? 'any' : cat.risk === 'medium' ? 'kit' : 'paid_or_ngo',
    needsThermometer: !!cat.cooked,
    needsInsulated: !!cat.cooked,
    hub: {
      acceptsCooked: !!cat.cooked,
      canReheat: clock?.kind === 'hot' || clock?.kind === 'warm',
      coldRoom: clock?.kind === 'cold',
      sealedOnly: !cat.cooked,
    },
  };
}

// ---- courier's pickup temperature reading ----
export function evaluatePickupTemp(listing, tempC, ambientC, S = CFG.safety) {
  const kind = listing.triage.clock.kind;
  const donorProbe = listing.prep?.donorProbeC;
  let out;
  if (kind === 'none' || kind === 'ambient_medium') out = { result: 'pass', code: 'NO_TEMP_RULE', text: 'No temperature limit for this category (reading logged for the record).' };
  else if (kind === 'hot') {
    out = tempC >= S.hotMinC
      ? { result: 'pass', code: 'HOT_OK', text: `${tempC} C is at or above ${S.hotMinC} C (hot chain intact).` }
      : { result: 'fail', code: 'HOT_CHAIN_BROKEN', text: `${tempC} C is below ${S.hotMinC} C but the donor declared hot-held food. Time in the danger zone is unknown: refuse.` };
  } else if (kind === 'cold') {
    if (tempC <= S.coldAcceptMaxC) out = { result: 'pass', code: 'COLD_OK', text: `${tempC} C is at or below ${S.coldAcceptMaxC} C (cold chain intact).` };
    else if (tempC <= S.coldConditionalMaxC) out = { result: 'conditional', code: 'COLD_BORDERLINE', text: `${tempC} C is between ${S.coldAcceptMaxC} and ${S.coldConditionalMaxC} C: allowed only if the hub is reached within ${S.coldConditionalTransitMin} min.`, transitLimitMin: S.coldConditionalTransitMin };
    else out = { result: 'fail', code: 'COLD_CHAIN_BROKEN', text: `${tempC} C is above ${S.coldConditionalMaxC} C: refuse.` };
  } else {
    // warm / ambient high-risk food must read inside the danger zone as declared
    if (tempC >= S.hotMinC) out = { result: 'fail', code: 'DECLARATION_MISMATCH', text: `Donor declared room-temperature food but it reads ${tempC} C. Possible reheating or a false declaration.` };
    else if (tempC <= S.coldAcceptMaxC) out = { result: 'fail', code: 'DECLARATION_MISMATCH', text: `Donor declared room-temperature food but it reads ${tempC} C (no cooling log). Refuse.` };
    else out = { result: 'pass', code: 'WARM_OK', text: `${tempC} C: in the danger zone as declared, so the clock keeps running. Serve immediately.` };
  }
  if (donorProbe != null && Math.abs(tempC - donorProbe) > S.tempOutlierDeltaC) out.outlier = true;
  if (tempC < -10 || tempC > 120) out.outlier = true;
  return out;
}

// ---- hub's arrival reading ----
export function hubArrivalVerdict(listing, hubTempC, hub, now, S = CFG.safety) {
  const clk = listing.triage.clock;
  const kind = clk.kind;
  if (kind === 'none' || kind === 'ambient_medium') return { result: 'pass', text: 'No temperature rule for this category.' };
  if (kind === 'hot') {
    if (hubTempC >= S.hotMinC) return { result: 'pass', text: `${hubTempC} C: hot chain intact.` };
    if (hub.caps.canReheat && now <= clk.deliverBy) return { result: 'conditional', text: `${hubTempC} C: below ${S.hotMinC} C. Reheat to ${S.reheatCoreC} C once and serve immediately.` };
    return { result: 'fail', text: `${hubTempC} C: hot chain broken and the hub cannot safely reheat within the window.` };
  }
  if (kind === 'cold') {
    if (hubTempC <= S.coldAcceptMaxC) return { result: 'pass', text: `${hubTempC} C: cold chain intact.` };
    if (hubTempC <= S.coldConditionalMaxC) return { result: 'conditional', text: `${hubTempC} C: serve within ${S.coldConditionalTransitMin} min.` };
    return { result: 'fail', text: `${hubTempC} C: cold chain broken.` };
  }
  // warm
  if (now > clk.deliverBy) return { result: 'fail', text: 'Arrived after the danger-zone deadline.' };
  if (hubTempC >= S.hotMinC || hubTempC <= S.coldAcceptMaxC) return { result: 'conditional', text: `${hubTempC} C is outside the declared range; verify the chain before serving.` };
  return { result: 'conditional', text: `${hubTempC} C: reheat to ${S.reheatCoreC} C once and serve immediately.` };
}

// Does the pickup->hub temperature change fit the physics of the carrier used? Catches faked pickup readings.
export function tempConsistency(pickupC, hubC, elapsedMin, insulated, S = CFG.safety) {
  if (pickupC == null || hubC == null || elapsedMin <= 0) return { ok: true };
  const hours = Math.max(elapsedMin / 60, 0.05);
  const rate = Math.abs(pickupC - hubC) / hours;
  const allowed = (insulated ? S.expectedDropPerHourInsulatedC : S.expectedDropPerHourBareC) * 1.5 + 3 / hours;
  return rate > allowed
    ? { ok: false, rate: Math.round(rate), allowed: Math.round(allowed), text: `Temperature moved ${Math.abs(pickupC - hubC).toFixed(0)} C in ${Math.round(elapsedMin)} min, more than the carrier can explain.` }
    : { ok: true, rate: Math.round(rate), allowed: Math.round(allowed) };
}

export const RISK_RULES_TABLE = [
  { rule: 'Always reject', detail: 'Plate leftovers, buffet trays, raw-egg mayo/dips, food already reheated, home-cooked perishables, broken seals, missing labels, past use-by.' },
  { rule: 'Low risk (sealed / dry)', detail: 'Any courier class. At least 24 h to use-by. Individuals and Tier 2 donors allowed.' },
  { rule: 'Medium risk', detail: 'Plain rotis, dry snacks: licensed donors, within 6 h of cooking, insulated kit.' },
  { rule: 'High risk, hot-held', detail: 'Probe >= 60 C at pickup, within 4 h of cooking, hub re-probes; paid or NGO courier only.' },
  { rule: 'High risk, ambient', detail: 'Cumulative danger-zone time <= 120 min (90 min if air >= 30 C), minus a 30 min serving buffer. Serve immediately; reheat once to 74 C.' },
  { rule: 'High risk, chilled', detail: 'Probe <= 5 C (<= 7 C only if hub within 60 min) plus a cooling log; within 24 h of cooking; hub cold room.' },
  { rule: 'Cold-only items', detail: 'Curd, raita, kadhi, cut fruit, salad: chilled path only.' },
  { rule: 'AI photo triage', detail: 'May reject or send to review. Can never approve. Label: "Passed listing checks, not a food-safety test".' },
];
