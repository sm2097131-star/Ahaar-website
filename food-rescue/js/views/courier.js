// Courier app: offers (2-minute timer), job flow, non-skippable 5-step safety gate (with offline queue),
// hub check-in (geofence + rotating QR), receipt (hub OTP + sealed-container photo), diversion and earnings.
import { html, fmtTime, fmtDateTime, fmtDur, MIN, HOUR, distM, sha256, etaMin } from '../util.js';
import { CFG } from '../config.js';
import { getState, call, refresh, isOffline, isDemo, gpsActive, setGps } from '../store.js';
import { takePhoto } from '../ui/camera.js';
import { ui, ctxFor, saveUi } from '../ui/state.js';
import { registerActions, toast } from '../ui/dom.js';
import { chip, banner, clockCard, countdown, empty, rupee, auditList, catLabel, ASSIGN_LABEL, riskChip } from '../ui/components.js';
import { demoThermometerPhoto, demoSealedPhoto, galleryPhoto } from '../ui/photo.js';
import { evaluatePickupTemp } from '../engine/risk.js';
import { AS, AS_LIVE } from '../engine/statemachine.js';
import { forListing } from '../engine/audit.js';
import { mapSvg } from '../ui/map.js';
import { donorOtp } from '../engine/dispatch.js';

const ctx = () => ctxFor('courier');
const draft = () => (ui.draft.courier ||= {});

// ---------- helpers ----------
// Opens the phone's maps app with the place as the destination (no map key needed).
const navLink = (loc, label = 'Navigate') => html`<a class="btn sm" href="https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}&travelmode=driving" target="_blank" rel="noopener">${label}</a>`;
const outbox = () => ui.outbox[ui.courierId] || []; // lives on this phone (localStorage), not on the server
const queuedGate = (s, aid) => outbox(s).filter((o) => o.kind === 'gate' && o.aid === aid);
const localDone = (s, a) => a.gate.done + queuedGate(s, a.id).length;

function hhmmToTs(hhmm, ref) {
  const [h, m] = hhmm.split(':').map(Number);
  const IST = 5.5 * HOUR;
  const day = 24 * HOUR;
  const base = Math.floor((ref + IST) / day) * day - IST;
  let ts = base + h * HOUR + m * MIN;
  while (ts - ref > 12 * HOUR) ts -= day;
  while (ref - ts > 12 * HOUR) ts += day;
  return ts;
}
const hhmm = (ts) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: CFG.tz }).format(ts);
const isoDate = (ts) => new Date(ts).toISOString().slice(0, 10);

function currentJob(s, c) {
  const a = s.assignments[c.currentAssignmentId];
  if (a) return a;
  // a diverted batch the courier still has to hand over
  return Object.values(s.assignments).find((x) => x.courierId === c.id && x.divertTo && !x.divertDoneAt) || null;
}

const PHASES = [['Accepted', [AS.ACCEPTED]], ['To pickup', [AS.EN_ROUTE]], ['Safety scan', [AS.AT_PICKUP]], ['In transit', [AS.IN_TRANSIT]], ['At hub', [AS.AT_HUB]], ['Delivered', [AS.DELIVERED]]];
function stepper(a) {
  const idx = PHASES.findIndex(([, st]) => st.includes(a.state));
  return html`<div class="stepper" aria-label="Job progress">${PHASES.map(([t], i) => html`<span class="${i < idx ? 'ok' : i === idx ? 'on' : ''}">${t}</span>`)}</div>`;
}

// ---------- header ----------
function header(s, c) {
  const gear = [c.vehicle.replace('_', '-'), c.capacityKg + ' kg', c.hasKit ? 'thermometer' : 'no thermometer', c.hasInsulated ? 'insulated box' : 'no insulated box'].join(' · ');
  return html`<div class="stack tight"><div class="row between"><div class="page-head"><h1>${c.name.replace(/ \(.*/, '')}</h1><div class="muted small">${gear}</div></div>
      <div class="seg"><button class="${c.status === 'available' ? 'on' : ''}" data-act="courier.avail" data-v="1" ${c.banned || c.currentAssignmentId ? 'disabled' : ''}>Online</button><button class="${c.status === 'offline' ? 'on bad' : ''}" data-act="courier.avail" data-v="0" ${c.currentAssignmentId ? 'disabled' : ''}>Offline</button></div></div>
    ${c.banned ? banner('bad', 'Account banned after repeated safety flags. Contact ops.', 'Banned.') : ''}
    ${!c.trainingDone && !c.banned ? banner('warn', 'Waiting for ops to approve your account. Offers start once you are approved.', 'Pending approval.') : ''}
    ${isOffline() ? banner('warn', html`No network. Safety steps are saved on this phone and sent in order when you reconnect. ${outbox().length ? html`<strong>${outbox().length} step(s) queued.</strong>` : ''}`, 'Offline.') : ''}
    <label class="check"><input type="checkbox" data-chg="courier.gps" ${gpsActive() ? 'checked' : ''}><span class="small muted">Use this phone's GPS${gpsActive() ? ' (on)' : ' (off: the demo moves you along the route)'}</span></label></div>`;
}

// ---------- offers ----------
function offerCard(s, a) {
  const l = s.listings[a.listingId];
  const d = s.donors[l.donorId];
  const hub = s.hubs[a.hubId];
  return html`<div class="offer"><div class="row between"><strong>${l.title}</strong>${riskChip(l.triage.risk)}</div>
    <div class="small">${l.portions} portions · ${l.qtyKg} kg · ${d.name} (${d.locality}) → ${hub.name}</div>
    <div class="small muted">Pickup ${a.pickupEtaMin} min away · total ${a.totalEtaMin} min · ${a.payout.kind === 'inr' ? rupee(a.payout.amount) : a.payout.amount ? a.payout.amount + ' seva credits' : 'NGO duty'} (${a.payout.status})</div>
    <div class="row between" style="margin:8px 0"><span class="small">Answer within</span>${countdown(a.expiresAt, s.clock.now)}</div>
    ${l.triage.clock.kind !== 'none' ? html`<div class="small">Hub deadline ${fmtTime(Math.min(l.triage.clock.deliverBy, l.deliverByOverride ?? Infinity))} ${countdown(Math.min(l.triage.clock.deliverBy, l.deliverByOverride ?? Infinity), s.clock.now)}</div>` : ''}
    <div class="row" style="margin-top:8px"><button class="btn primary" data-act="courier.accept" data-id="${a.id}">Accept</button><button class="btn" data-act="courier.decline" data-id="${a.id}">Decline</button></div></div>`;
}

// ---------- safety gate ----------
function gateUi(s, a, l, c) {
  const done = localDone(s, a);
  const dr = draft();
  const req = l.triage.requirements;
  const cooked = req.needsThermometer;
  const st = (n) => (n <= done ? 'done' : n === done + 1 ? 'active' : 'locked');
  const chk = (key, label, dflt = false) => html`<label class="check"><input type="checkbox" data-bind="courier.${key}" data-type="bool" ${dr[key] ?? dflt ? 'checked' : ''}><span>${label}</span></label>`;
  const therm = a.gate.thermometerFailure;
  return html`<section class="card"><h3>Safety check at the door</h3>
    <p class="small muted">Five checks, in order. The server will not let you skip one.</p>
    <div class="gate">
      <div class="gstep ${st(1)}"><h4><span class="gnum">1</span>Hygiene and carrier ready</h4>
        ${st(1) === 'active' ? html`${chk('hygiene', 'Hands washed / sanitised, gloves on, clean clothing')}${cooked ? chk('boxReady', 'Insulated box is ready' + (l.triage.clock.kind === 'hot' ? ' and pre-heated' : '')) : ''}${cooked ? chk('kit', 'Thermometer kit is with me and working') : ''}<button class="btn primary sm" data-act="courier.gate" data-step="1">Confirm</button>` : html`<span class="small muted">${done >= 1 ? 'Confirmed' : 'Locked'}</span>`}</div>
      <div class="gstep ${st(2)}"><h4><span class="gnum">2</span>${cooked ? 'Prep timestamp on the container' : 'Use-by date on the pack (unmasked)'}</h4>
        ${st(2) === 'active' ? html`<div class="cols2"><div class="field"><label for="g2">${cooked ? 'Time written on the label (HH:MM)' : 'Use-by date seen on the pack'}</label>
          ${cooked ? html`<input id="g2" type="time" data-bind="courier.labelTime" value="${dr.labelTime || ''}">` : html`<input id="g2" type="date" data-bind="courier.labelDate" value="${dr.labelDate || ''}">`}</div>
          ${isDemo() ? html`<div class="field"><label>&nbsp;</label><button class="btn sm" data-act="courier.readLabel">Read label (demo)</button></div>` : ''}</div>
          ${chk('unmasked', 'The label is fully visible, not covered or altered')}
          <p class="small muted">${cooked ? html`Declared by the donor: cooked at ${fmtTime(l.prep.cookedAt)}. A difference of more than 10 min refuses the pickup.` : html`Declared use-by: ${fmtDateTime(l.prep.useBy)}`}</p>
          <button class="btn primary sm" data-act="courier.gate" data-step="2">Confirm</button>` : html`<span class="small muted">${done >= 2 ? 'Verified' : 'Locked'}</span>`}</div>
      <div class="gstep ${st(3)}"><h4><span class="gnum">3</span>${cooked ? 'Contactless IR thermometer scan + live photo' : 'Temperature (not required for sealed/dry goods)'}</h4>
        ${st(3) === 'active' ? (cooked ? html`
          ${therm?.status === 'pending' ? banner('warn', 'Waiting for ops to approve a backup thermometer. You cannot continue until they respond.', 'Thermometer failed.') : ''}
          ${therm?.status === 'approved' ? banner('info', 'Backup thermometer approved. Use a second device and photograph it. The delivery window was shortened.') : ''}
          <p class="small">Rule for this food: ${l.triage.clock.kind === 'hot' ? '60 C or above' : l.triage.clock.kind === 'cold' ? '5 C or below (up to 7 C only if the hub is within 60 min)' : 'room temperature; the danger-zone clock keeps running'}. Ambient air: ${s.env.ambientC} C.</p>
          <div class="cols2"><div class="field"><label for="g3">Reading on the thermometer (C)</label><input id="g3" type="number" step="0.1" data-bind="courier.temp" data-type="number" value="${dr.temp ?? ''}"></div>
            ${isDemo() ? html`<div class="field"><label for="g3p">Demo: value the camera sees</label><input id="g3p" type="number" step="0.1" data-bind="courier.photoTemp" data-type="number" value="${dr.photoTemp ?? ''}" placeholder="same as reading"></div>` : ''}</div>
          <div class="row"><button class="btn sm" data-act="courier.photoTemp" ${therm?.status === 'pending' ? 'disabled' : ''}>${isDemo() ? 'Capture live photo' : 'Open camera'}</button>${isDemo() ? html`<button class="btn sm ghost" data-act="courier.photoGallery">Choose from gallery</button>` : ''}${therm?.status ? '' : html`<button class="btn sm ghost" data-act="courier.thermFail">Thermometer failed</button>`}</div>
          ${dr.photo ? html`<div class="row" style="margin-top:8px"><img class="photo" src="${dr.photo.thumb || ''}" alt="Thermometer photo"><span class="small muted">${dr.photo.stored ? 'Photo saved. The number you typed is the reading.' : html`${dr.photo.source === 'live' ? 'Live capture' : 'Gallery file'} · shows ${dr.photo.readingC ?? '?'} C`}</span></div>` : ''}
          <div class="row" style="margin-top:8px"><button class="btn primary sm" data-act="courier.gate" data-step="3" ${therm?.status === 'pending' ? 'disabled' : ''}>Submit reading</button></div>
          ${dr.err3 ? html`<div style="margin-top:8px">${banner('bad', dr.err3)}${dr.canReject ? html`<div class="row" style="margin-top:8px"><button class="btn danger" data-act="courier.reject" data-code="${dr.rejectCode || 'temperature'}">Refuse this pickup</button></div>` : ''}</div>` : ''}` : html`<p class="small">No temperature limit for sealed or dry goods.</p><button class="btn primary sm" data-act="courier.gate" data-step="3">Continue</button>`)
          : html`<span class="small muted">${done >= 3 ? (a.gate.step3?.waived ? 'Not required' : `Logged ${a.gate.step3?.tempC} C`) : 'Locked'}</span>`}</div>
      <div class="gstep ${st(4)}"><h4><span class="gnum">4</span>Visual / odour check and segregation</h4>
        ${st(4) === 'active' ? html`${chk('noOffOdour', 'No off-odour', true)}${chk('noVisibleSpoilage', 'No mould, slime, fizz, swelling or leaks', true)}${chk('segregationOk', 'Veg and non-veg are in separate sealed containers', true)}${chk('vegMatches', `The ${l.vegStatus === 'veg' ? 'vegetarian' : 'non-vegetarian'} tag matches what I see`, true)}
          <p class="small muted">Tick only what is true. A red flag lets you refuse the pickup, with no penalty. Remember: your eyes and nose cannot detect bacteria or toxins; that is why the clock and thermometer are mandatory.</p>
          <button class="btn primary sm" data-act="courier.gate" data-step="4">Confirm</button>${dr.err4 ? html`<div style="margin-top:8px">${banner('bad', dr.err4)}<div class="row" style="margin-top:8px"><button class="btn danger" data-act="courier.reject" data-code="red_flag">Refuse this pickup</button></div></div>` : ''}` : html`<span class="small muted">${done >= 4 ? 'Passed' : 'Locked'}</span>`}</div>
      <div class="gstep ${st(5)}"><h4><span class="gnum">5</span>Custody sticker + donor OTP</h4>
        ${st(5) === 'active' ? html`<p class="small">Write the pickup time and consume-by <strong>${fmtTime(l.triage.clock.safeUntil)}</strong> on each container's sticker, seal it, then ask the donor for the 4-digit OTP. The donor gives it only now.</p>
          ${chk('sticker', 'Custody sticker is on every container and the seals are applied')}
          <div class="field"><label for="g5">Donor OTP</label><input id="g5" type="text" inputmode="numeric" maxlength="4" data-bind="courier.otp" value="${dr.otp || ''}" autocomplete="off"></div>
          <button class="btn primary sm" data-act="courier.gate" data-step="5">Take custody</button>${dr.err5 ? html`<div style="margin-top:8px">${banner('bad', dr.err5)}</div>` : ''}` : html`<span class="small muted">${done >= 5 ? 'Custody taken' : 'Locked'}</span>`}</div>
    </div>
    <div class="row" style="margin-top:10px"><button class="btn sm ghost" data-act="courier.reject" data-code="courier_equipment">I cannot do this pickup (equipment)</button></div>
  </section>`;
}

// ---------- hub arrival ----------
function transitUi(s, a, l, c) {
  const hub = s.hubs[a.hubId];
  const d = distM(c.loc, hub.loc);
  const near = d <= hub.geofenceM;
  const dr = draft();
  const by = Math.min(l.triage.clock.deliverBy, l.deliverByOverride ?? Infinity);
  const eta = etaMin(c.loc, hub.loc, c.speedKmph);
  return html`<section class="card"><h3>Take it to ${hub.name}</h3>
    <div class="row between"><span>${near ? chip('Inside the geofence', 'green') : chip(Math.round(d) + ' m away · ETA ' + Math.round(eta) + ' min', 'blue')}</span><span class="small">Hub deadline ${fmtTime(by)} ${countdown(by, s.clock.now)}</span></div>
    <div data-live="mini">${mapSvg(s, { focus: c.id, height: 220 })}</div>
    <p class="small muted">Keep the box shut. The clock keeps running. Use "+5 min" in Demo controls to skip ahead on the road.</p>
    <h4>Check in at the hub</h4>
    <div class="field"><label for="qr">Scan the hub's rotating QR (or type the 8-character code shown under it)</label><input id="qr" type="text" data-bind="courier.qrCode" value="${dr.qrCode || ''}" placeholder="e.g. 3F9A12BC" autocomplete="off"></div>
    <div class="row">${s.derived?.hubQr?.[a.hubId] ? html`<button class="btn sm" data-act="courier.scan">Scan with camera (demo reads the hub screen)</button>` : ''}<button class="btn primary" data-act="courier.checkin" ${isOffline() ? 'disabled' : ''}>Check in</button></div>
    ${dr.errHub ? html`<div style="margin-top:8px">${banner('bad', dr.errHub)}</div>` : ''}
    <div class="row" style="margin-top:12px"><button class="btn sm danger" data-act="courier.incident">Report a problem (accident, leak, breakdown)</button></div>
  </section>`;
}

function atHubUi(s, a, l, c) {
  const hub = s.hubs[a.hubId];
  const dr = draft();
  const insp = a.hubInspection;
  const bot = s.derived?.heardOtp?.[a.id]; // demo only: the autopilot hub manager "tells" the courier the code
  return html`<section class="card"><h3>At ${hub.name}</h3>
    <div class="stack tight">
      <div class="row">${chip('Geofence ✓', 'green')}${chip('Hub QR ✓', 'green')}${chip(a.hubOtp ? 'Receipt OTP issued' : insp?.accept ? 'Waiting for OTP' : 'Waiting for inspection', a.hubOtp ? 'green' : 'amber')}</div>
      <p class="small muted">The hub manager inspects the seals and the arrival temperature, then issues a one-time OTP on their own device. Beneficiaries are never filmed or scanned. Proof of delivery is entirely at the hub.</p>
      ${insp && !insp.accept ? banner('bad', 'The hub rejected this delivery: ' + insp.reasons.join('; '), 'Rejected.') : ''}
      ${a.hubOtp ? html`
        <div class="field"><label for="hotp">Receipt OTP from the hub manager</label><input id="hotp" type="text" inputmode="numeric" maxlength="4" data-bind="courier.hubOtp" value="${dr.hubOtp || ''}" autocomplete="off"></div>
        ${bot ? html`<button class="btn sm ghost" data-act="courier.heardOtp">The hub manager tells me the OTP (demo)</button>` : ''}
        <div class="row"><button class="btn sm" data-act="courier.hubPhoto">Photo of sealed containers at the hub</button>${dr.hubPhoto ? html`<img class="photo" src="${dr.hubPhoto.thumb}" alt="Sealed containers at the hub">` : ''}</div>
        <button class="btn primary" data-act="courier.confirm" ${isOffline() ? 'disabled' : ''}>Confirm delivery</button>` : ''}
      ${dr.errHub ? banner('bad', dr.errHub) : ''}
    </div></section>`;
}

function divertUi(s, a, l, c) {
  const p = s.partners[a.divertTo];
  const near = distM(c.loc, p.loc) <= 200;
  return html`<section class="card badc"><h3>Do not deliver to the hub</h3>${banner('bad', `${l.title} could not be delivered inside the safe window (${String(l.abortReason).replace(/_/g, ' ')}). Take it to ${p.name} (${p.type}).`, 'Diverted.')}
    <p class="small muted">${near ? 'You are at the partner.' : Math.round(distM(c.loc, p.loc) / 100) / 10 + ' km to go. Use +5 min to skip ahead.'}</p>
    <button class="btn primary" data-act="courier.diverted" ${near ? '' : 'disabled'}>I handed the food to the partner</button></section>`;
}

function activeJob(s, c, a) {
  const l = s.listings[a.listingId];
  const d = s.donors[l.donorId];
  const hub = s.hubs[a.hubId];
  if (a.divertTo && !a.divertDoneAt) return divertUi(s, a, l, c);
  const dist = distM(c.loc, d.loc);
  return html`<div class="stack">
    <section class="card"><h3>${l.title}</h3>${stepper(a)}
      <dl class="kv" style="margin-top:8px"><dt>Pickup</dt><dd>${d.name}, ${d.address} ${navLink(d.loc)}</dd><dt>Drop</dt><dd>${hub.name} ${navLink(hub.loc)}</dd><dt>Load</dt><dd>${l.portions} portions · ${l.qtyKg} kg · ${l.vegStatus === 'veg' ? 'veg' : 'non-veg'}</dd>
        <dt>Pay</dt><dd>${a.payout.kind === 'inr' ? rupee(a.payout.amount) : a.payout.amount + ' credits'} (${a.payout.status.replace('_', ' ')})</dd></dl></section>
    ${clockCard(l, s.clock.now)}
    ${a.state === AS.ACCEPTED ? html`<section class="card"><p>Head to the pickup. Your trip starts the ETA clock; the paid fleet and the dispatcher watch for no-shows.</p><div class="row"><button class="btn primary" data-act="courier.depart">Start trip to ${d.locality}</button><button class="btn ghost" data-act="courier.cancel">Cancel</button></div></section>` : ''}
    ${a.state === AS.EN_ROUTE ? html`<section class="card"><div class="row between"><span>${chip(Math.round(dist) + ' m to the donor', 'blue')}</span><span class="small">Expected ${fmtTime(a.expectedArrivalAt)} ${countdown(a.expectedArrivalAt, s.clock.now)}</span></div>
      <div data-live="mini">${mapSvg(s, { focus: c.id, height: 220 })}</div><p class="small muted">Arrival is detected by your phone's geofence (${CFG.dispatch.geofenceM} m). Use "+5 min" to skip the ride.</p>
      <button class="btn ghost" data-act="courier.cancel">Cancel (counts against your reliability)</button></section>` : ''}
    ${a.state === AS.AT_PICKUP ? gateUi(s, a, l, c) : ''}
    ${a.state === AS.IN_TRANSIT ? transitUi(s, a, l, c) : ''}
    ${a.state === AS.AT_HUB ? atHubUi(s, a, l, c) : ''}
    <section class="card"><details class="fold"><summary>Job log</summary>${auditList(forListing(s, l.id), s, { max: 14 })}</details></section>
  </div>`;
}

function earnings(s, c) {
  const mine = Object.values(s.assignments).filter((a) => a.courierId === c.id && a.state !== AS.OFFERED).sort((a, b) => (b.acceptedAt || 0) - (a.acceptedAt || 0));
  const led = s.ledger.filter((x) => x.courierId === c.id);
  const inr = led.filter((x) => x.kind === 'inr').reduce((n, x) => n + x.amount, 0);
  const cr = led.filter((x) => x.kind === 'credits').reduce((n, x) => n + x.amount, 0);
  const frozen = mine.filter((a) => a.payout?.status === 'frozen');
  const pend = mine.filter((a) => a.payout?.status === 'pending_checks' || a.payout?.status === 'locked').filter((a) => AS_LIVE.has(a.state));
  return html`<div class="stack"><div class="tiles"><div class="tile good"><div class="tl">Released</div><div class="tv">${rupee(inr)}</div><div class="ts">${cr} seva credits</div></div>
    <div class="tile warn"><div class="tl">Pending checks</div><div class="tv">${pend.length}</div><div class="ts">unlocks after geofence + QR + OTP/photo</div></div>
    <div class="tile bad"><div class="tl">Frozen</div><div class="tv">${frozen.length}</div><div class="ts">flags: ${c.reliability.flags}</div></div>
    <div class="tile"><div class="tl">Reliability</div><div class="tv">${Math.round(c.reliability.score)}</div><div class="ts">${c.reliability.delivered} delivered · ${c.reliability.noShows} no-shows</div></div></div>
    <section class="card"><h3>Recent jobs</h3>${mine.length ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>Job</th><th>State</th><th>Payout</th></tr></thead><tbody>${mine.slice(0, 12).map((a) => html`<tr><td>${s.listings[a.listingId].title}</td><td>${ASSIGN_LABEL[a.state] || a.state}</td><td>${a.payout.kind === 'inr' ? rupee(a.payout.amount) : a.payout.amount + ' cr'} · ${a.payout.status.replace('_', ' ')}</td></tr>`)}</tbody></table></div>` : empty('No jobs yet.')}</section>
    <p class="small muted">Payment, credits and tax handling are simulated. Per-delivery pay may make a platform an "aggregator" under the Code on Social Security; get a legal opinion before enabling real payouts.</p></div>`;
}

export function render(s) {
  const c = s.couriers[ui.courierId];
  const a = currentJob(s, c);
  const offers = Object.values(s.assignments).filter((x) => x.courierId === c.id && x.state === AS.OFFERED && s.clock.now < x.expiresAt);
  if (draft()._for !== (a?.id || null)) { ui.draft.courier = { _for: a?.id || null }; }
  const tab = ui.tab.courier;
  return html`<div class="stack phone">${header(s, c)}
    <div class="tabs"><button class="${tab === 'jobs' ? 'on' : ''}" data-act="courier.tab" data-t="jobs">Jobs</button><button class="${tab === 'earn' ? 'on' : ''}" data-act="courier.tab" data-t="earn">Earnings</button></div>
    ${tab === 'earn' ? earnings(s, c) : a ? activeJob(s, c, a) : html`<div class="stack">${offers.length ? offers.map((o) => offerCard(s, o)) : empty(c.status === 'available' ? 'You are online. New pickup offers will appear here.' : 'You are offline. Go online to receive offers.')}
      ${s.notices.filter((n) => n.role === 'courier' && n.id === c.id).slice(-3).map((n) => banner(n.level === 'warn' ? 'warn' : 'info', n.text))}</div>`}</div>`;
}
export const onInput = () => {};

// ---------- actions ----------
const currentJobId = () => { const s = getState(); const a = currentJob(s, s.couriers[ui.courierId]); return a?.id; };
const act = (path, body) => call(ctx(), `POST /courier/assignments/${currentJobId()}/${path}`, body || {});
const fail = (r) => { toast(r.error.message, 'bad'); return r; };
const queue = (op) => { (ui.outbox[ui.courierId] ||= []).push(op); saveUi(); refresh(); };

async function gateStep(step) {
  const s = getState();
  const c = s.couriers[ui.courierId];
  const a = currentJob(s, c);
  const l = s.listings[a.listingId];
  const dr = draft();
  let body = {};
  dr.err3 = dr.err4 = dr.err5 = null;
  dr.canReject = false;
  if (step === 1) body = { hygiene: !!dr.hygiene, boxReady: !!dr.boxReady, kit: !!dr.kit };
  if (step === 2) {
    const cooked = l.triage.requirements.needsThermometer;
    body = cooked ? { labelSeen: !!dr.labelTime, unmasked: !!dr.unmasked, observedTime: dr.labelTime ? hhmmToTs(dr.labelTime, l.prep.cookedAt) : 0 } : { labelSeen: !!dr.labelDate, unmasked: !!dr.unmasked, observedUseBy: dr.labelDate ? Date.parse(dr.labelDate + 'T00:00:00Z') : 0 };
  }
  if (step === 3 && l.triage.requirements.needsThermometer) body = { tempC: dr.temp, photo: dr.photo?.stored ? { id: dr.photo.id } : dr.photo, instrument: a.gate.backupApproved ? 'backup' : 'ir' };
  if (step === 4) body = { noOffOdour: dr.noOffOdour ?? true, noVisibleSpoilage: dr.noVisibleSpoilage ?? true, segregationOk: dr.segregationOk ?? true, vegMatches: dr.vegMatches ?? true };
  if (step === 5) body = { otp: (dr.otp || '').trim(), stickerPlaced: !!dr.sticker };

  if (isOffline()) return offlineGate(s, a, l, step, body, dr);
  const r = await call(ctx(), `POST /courier/assignments/${a.id}/gate/${step}`, body);
  if (r.error?.code === 'NETWORK') return offlineGate(s, a, l, step, body, dr); // the connection dropped mid-request: keep the step on the phone
  if (r.error) {
    const k = step === 3 ? 'err3' : step === 4 ? 'err4' : step === 5 ? 'err5' : null;
    if (k) dr[k] = r.error.message;
    if (step === 3 || step === 2 || step === 4) { dr.canReject = !!r.error.canReject; dr.rejectCode = r.error.rejectCode; }
    if (step === 2 && r.error.canReject) dr.err3 = r.error.message;
    toast(r.error.message, 'bad');
    refresh();
    return;
  }
  if (step === 5) toast('Custody taken. Head to the hub.', 'good');
  else toast(`Step ${step} done`, 'good');
}

// Offline: check what the phone can check (order, photo, temperature rule), queue the step, and let the server verify the rest on sync.
// The donor OTP is deliberately NOT checkable on the phone: the server never sends it, so it cannot be brute-forced offline.
function offlineGate(s, a, l, step, body, dr) {
  const done = localDone(s, a);
  if (step !== done + 1) return toast(`Complete step ${done + 1} first.`, 'bad');
  if (step === 3 && l.triage.requirements.needsThermometer) {
    if (!dr.photo || dr.photo.source !== 'live') return toast('A live photo is required.', 'bad');
    const ev = evaluatePickupTemp(l, Number(body.tempC), s.env.ambientC);
    if (ev.result === 'fail') { dr.err3 = ev.text; dr.canReject = true; refresh(); return toast(ev.text, 'bad'); }
  }
  if (step === 5 && !body.stickerPlaced) return toast('Place the custody sticker first.', 'bad');
  queue({ kind: 'gate', aid: a.id, step, body, clientTs: s.clock.now });
  toast(`Step ${step} saved offline. It will sync when you reconnect.`, 'info');
}

let syncing = false;
export async function syncAll() {
  const ops = ui.outbox[ui.courierId];
  if (syncing || !ops?.length || isOffline()) return;
  syncing = true;
  try {
    const cid = ui.courierId;
    const r = await call(ctx(), 'POST /courier/sync', { ops: [...ops] }, { idemKey: `sync-${cid}-${sha256(JSON.stringify(ops)).slice(0, 24)}` }); // the same outbox is the same request, however often it is sent
    if (r.error) return toast(r.error.code === 'NETWORK' ? 'Still offline. Your steps stay on this phone.' : r.error.message, 'bad');
    const res = r.data || [];
    const bad = res.find((x) => !x.ok);
    ui.outbox[cid] = [];
    saveUi();
    refresh();
    toast(bad ? `Sync conflict at step ${bad.step}: ${bad.message}` : `Synced ${res.length} offline step(s).`, bad ? 'bad' : 'good');
  } finally {
    syncing = false;
  }
}

registerActions({
  'courier.tab': (el) => { ui.tab.courier = el.dataset.t; saveUi(); refresh(); },
  'courier.gps': (el) => setGps(el.checked),
  'courier.avail': async (el) => { const r = await call(ctx(), 'POST /courier/availability', { available: el.dataset.v === '1' }); if (r.error) toast(r.error.message, 'bad'); },
  'courier.accept': async (el) => { const r = await call(ctx(), `POST /courier/assignments/${el.dataset.id}/accept`); if (r.error) fail(r); else toast('Job accepted. Start your trip.', 'good'); },
  'courier.decline': async (el) => { const r = await call(ctx(), `POST /courier/assignments/${el.dataset.id}/decline`); if (r.error) fail(r); },
  'courier.depart': async () => {
    const s = getState();
    const a = currentJob(s, s.couriers[ui.courierId]);
    if (isOffline()) { queue({ kind: 'depart', aid: a.id, clientTs: s.clock.now }); return toast('Saved offline.', 'info'); }
    const r = await act('depart');
    if (r.error) fail(r);
  },
  'courier.cancel': async () => { const r = await act('cancel', { reason: 'courier cancelled' }); if (r.error) fail(r); else toast('Cancelled. Dispatch will re-assign.', 'info'); },
  'courier.readLabel': () => {
    const s = getState();
    const a = currentJob(s, s.couriers[ui.courierId]);
    const l = s.listings[a.listingId];
    if (l.triage.requirements.needsThermometer) draft().labelTime = hhmm(l.prep.cookedAt); else draft().labelDate = isoDate(l.prep.useBy);
    draft().unmasked = true;
    refresh();
  },
  'courier.photoTemp': async () => {
    const s = getState();
    const dr = draft();
    if (dr.temp == null || dr.temp === '') return toast('Enter the thermometer reading first.', 'bad');
    if (!isDemo()) {
      try {
        dr.photo = { ...(await takePhoto('thermometer', 'Show the thermometer display next to the sealed container.')), source: 'live', stored: true };
        refresh();
      } catch (e) { toast(e.message, 'bad'); }
      return;
    }
    const shown = dr.photoTemp != null && dr.photoTemp !== '' ? dr.photoTemp : dr.temp;
    dr.photo = demoThermometerPhoto(Number(shown), s.clock.now);
    refresh();
  },
  'courier.photoGallery': () => { const dr = draft(); dr.photo = { ...galleryPhoto(getState().clock.now), readingC: Number(dr.temp) || 65, thumb: '' }; refresh(); },
  'courier.thermFail': async () => { const r = await act('thermometer-failure'); if (r.error) fail(r); else toast('Reported. Ops has been notified.', 'info'); },
  'courier.gate': (el) => gateStep(Number(el.dataset.step)),
  'courier.reject': async (el) => {
    const r = await act('reject-pickup', { code: el.dataset.code });
    if (r.error) fail(r); else toast(r.data.reassigned ? 'Released. Dispatch will find another courier.' : 'Pickup refused. The batch is diverted; the donor is notified.', 'info');
  },
  'courier.scan': () => {
    const s = getState();
    const a = currentJob(s, s.couriers[ui.courierId]);
    const token = s.derived?.hubQr?.[a.hubId];
    if (!token) return toast('Type the code shown under the hub QR.', 'bad');
    draft().qrCode = token;
    toast('Camera read the code on the hub screen.', 'info');
    refresh();
  },
  'courier.checkin': async () => {
    const s = getState();
    const dr = draft();
    const a = currentJob(s, s.couriers[ui.courierId]);
    const code = String(dr.qrCode || '').trim().toUpperCase();
    const r = await act('hub/checkin', { qrPayload: `AHR1|${a.hubId}|${code}` });
    if (r.error) { dr.errHub = r.error.message; toast(r.error.message, 'bad'); refresh(); } else { dr.errHub = null; toast('Checked in. Wait for the hub manager to inspect.', 'good'); }
  },
  'courier.heardOtp': () => { const s = getState(); const a = currentJob(s, s.couriers[ui.courierId]); draft().hubOtp = s.derived?.heardOtp?.[a.id] || ''; refresh(); },
  'courier.hubPhoto': async () => {
    if (isDemo()) { draft().hubPhoto = demoSealedPhoto(getState().clock.now); return refresh(); }
    try {
      draft().hubPhoto = { ...(await takePhoto('sealed', 'Show the sealed containers where you placed them at the hub.')), source: 'live', stored: true };
      refresh();
    } catch (e) { toast(e.message, 'bad'); }
  },
  'courier.confirm': async () => {
    const dr = draft();
    if (!dr.hubPhoto) return toast('Take the photo of the sealed containers first.', 'bad');
    const r = await act('hub/confirm', { otp: String(dr.hubOtp || '').trim(), photo: dr.hubPhoto?.stored ? { id: dr.hubPhoto.id } : dr.hubPhoto });
    if (r.error) { dr.errHub = r.error.message; toast(r.error.message, 'bad'); refresh(); } else toast('Delivered. Payout unlocks after reconciliation.', 'good');
  },
  'courier.incident': async () => { const r = await act('incident', { text: 'Courier reported a problem in transit' }); if (r.error) fail(r); else toast('Reported. Ops opened a ticket and the batch is diverted.', 'info'); },
  'courier.diverted': async () => { const r = await act('diverted'); if (r.error) fail(r); else toast('Thanks. Diversion recorded.', 'good'); },
});

export { donorOtp };
