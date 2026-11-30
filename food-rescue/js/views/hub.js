// Hub app (night shelter / NGO kitchen / etc.): rotating QR, inbound deliveries, seal + temperature inspection,
// receipt OTP, aggregate "portions served" (no beneficiary data), container wash loop, capacity and status.
import { html, fmtTime, etaMin, MIN, distM, hubToken, hubQrPayload } from '../util.js';
import { CFG } from '../config.js';
import { getState, call, refresh } from '../store.js';
import { ui, ctxFor, saveUi } from '../ui/state.js';
import { registerActions, toast, qrSvg } from '../ui/dom.js';
import { chip, banner, clockCard, countdown, empty, riskChip, catLabel } from '../ui/components.js';
import { AS } from '../engine/statemachine.js';
import { hubArrivalVerdict } from '../engine/risk.js';
import { LS } from '../engine/statemachine.js';

const ctx = () => ctxFor('hub');
const draft = () => (ui.draft.hub ||= { otps: {} });
const TYPE = { night_shelter: 'Night shelter', ngo_kitchen: 'NGO community kitchen', childcare_institution: "Children's home (sealed food only)", hospital_kitchen: 'Hospital attendant kitchen', community_fridge: 'Staffed community fridge' };

// The hub manager's device holds the hub key, so it computes the rotating QR itself (same function the server checks against).
function qrBlock(s) {
  const h = s.hubs[ui.hubId];
  const slot = CFG.qr.slotSec * 1000;
  const r = { payload: hubQrPayload(h, s.clock.now), token: hubToken(h, s.clock.now), expiresAt: (Math.floor(s.clock.now / slot) + 1) * slot };
  return html`<div style="text-align:center">${{ __raw: qrSvg(r.payload, 168) }}<div class="mono" style="font-size:1.1rem;letter-spacing:.2em;margin-top:6px">${r.token}</div>
    <div class="small muted">Rotates every ${CFG.qr.slotSec} s · changes in ${countdown(r.expiresAt, s.clock.now)}</div></div>`;
}

function inboundCard(s, h, a) {
  const l = s.listings[a.listingId];
  const c = s.couriers[a.courierId];
  const d = s.donors[l.donorId];
  const dr = draft();
  const cooked = l.triage.requirements.needsThermometer;
  const needs = [l.triage.requirements.hub.canReheat ? 'Reheat to 74 C and serve immediately' : '', l.triage.requirements.hub.coldRoom ? 'Keep at 5 C or below' : '', l.vegStatus !== 'veg' && l.vegStatus !== 'na' ? 'Non-veg: keep separate' : ''].filter(Boolean);
  const insp = a.hubInspection;
  const phase = a.state === AS.AT_HUB ? 'At your door' : a.state === AS.IN_TRANSIT ? 'In transit to you' : 'Courier collecting from donor';
  return html`<div class="card ${a.state === AS.AT_HUB ? 'hl' : ''}"><div class="row between"><div><strong>${l.title}</strong> <span class="muted small">from ${d.name}</span></div><div class="row">${chip(phase, a.state === AS.AT_HUB ? 'amber' : 'blue')}${riskChip(l.triage.risk)}</div></div>
    <div class="small muted">${l.portions} portions · ${l.qtyKg} kg · ${l.vegStatus === 'veg' ? 'vegetarian' : 'non-veg'} · courier ${c.name}${a.state === AS.IN_TRANSIT ? ` · ETA ${Math.round(etaMin(c.loc, h.loc, c.speedKmph))} min` : ''} · lot ${l.lotNo}</div>
    ${needs.length ? html`<div class="row" style="margin-top:6px">${needs.map((n) => chip(n, 'amber'))}</div>` : ''}
    ${l.triage.clock.kind !== 'none' ? html`<div class="small" style="margin-top:6px">Eat by ${fmtTime(l.triage.clock.safeUntil)} ${countdown(l.triage.clock.safeUntil, s.clock.now)}</div>` : ''}
    ${a.state === AS.AT_HUB && !insp ? html`<h4 style="margin-top:12px">Inspect on arrival</h4>
      <label class="check"><input type="checkbox" data-bind="hub.sealOk" data-type="bool" ${dr.sealOk ?? true ? 'checked' : ''}><span>Tamper-evident seals are intact and the seal numbers match the sticker${l.container.containerIds.length ? ' (' + l.container.containerIds.map((id) => s.containers[id].sealNo).join(', ') + ')' : ''}</span></label>
      ${cooked ? html`<div class="cols2"><div class="field"><label for="ht">Arrival temperature (C)</label><input id="ht" type="number" step="0.1" data-bind="hub.tempC" data-type="number" value="${dr.tempC ?? ''}"></div>
        <div class="field"><label>Pickup reading</label><div class="muted">${a.pickupTempC ?? '-'} C at ${fmtTime(a.custody?.transferredAt)}</div></div></div>
        ${dr.tempC != null && dr.tempC !== '' ? html`<div class="small muted">${hubArrivalVerdict(l, Number(dr.tempC), h, s.clock.now).text}</div>` : ''}` : ''}
      <div class="row"><button class="btn primary" data-act="hub.accept" data-id="${a.id}">Accept delivery</button>
        <select data-bind="hub.reason" aria-label="Reject reason"><option value="seal_broken">Reject: seals broken</option><option value="temperature">Reject: temperature unsafe</option><option value="capacity_full">Reject: hub is full</option></select><button class="btn danger" data-act="hub.reject" data-id="${a.id}">Reject</button></div>` : ''}
    ${a.state === AS.AT_HUB && insp?.accept ? html`<div style="margin-top:10px">${banner('good', 'Accepted. ' + (insp.verdict?.text || ''))}
      ${a.hubOtp ? html`<h4 style="margin-top:10px">Receipt OTP: tell the courier</h4><div class="otp">${dr.otps[a.id] || s.derived?.otps?.[a.id] || '••••'}</div><p class="small muted">Single use. The courier must enter it and photograph the sealed containers at your door before delivery is recorded.</p>` : html`<button class="btn primary" data-act="hub.otp" data-id="${a.id}" style="margin-top:8px">Issue receipt OTP</button>`}</div>` : ''}
  </div>`;
}

function servedCard(s, l) {
  return html`<div class="card"><div class="row between"><div><strong>${l.title}</strong> <span class="muted small">${l.portions} portions received ${fmtTime(l.deliveredAt)}</span></div>${chip('Awaiting service report', 'amber')}</div>
    <div class="row" style="margin-top:8px"><div class="field" style="margin:0"><label class="lbl" for="sv${l.id}">Portions served (aggregate headcount)</label><input id="sv${l.id}" type="number" min="0" max="${l.portions}" data-bind="hub.served.${l.id}" data-type="number" value="${draft().served?.[l.id] ?? Math.round(l.portions * 0.92)}"></div>
      <button class="btn primary" data-act="hub.served" data-id="${l.id}">Record</button></div>
    <p class="small muted">Only a number. No names, photos, videos, IDs or QR scans of the people you feed are collected or required.</p></div>`;
}

export function render(s) {
  const h = s.hubs[ui.hubId];
  const inbound = Object.values(s.assignments).filter((a) => a.hubId === h.id && [AS.ACCEPTED, AS.EN_ROUTE, AS.AT_PICKUP, AS.IN_TRANSIT, AS.AT_HUB].includes(a.state)).sort((a, b) => (b.state === AS.AT_HUB) - (a.state === AS.AT_HUB));
  const toServe = Object.values(s.listings).filter((l) => l.status === LS.DELIVERED && s.assignments[l.activeAssignmentId]?.hubId === h.id);
  const conts = Object.values(s.containers).filter((c) => c.holder.kind === 'hub' && c.holder.id === h.id);
  const util = Math.min(100, Math.round((h.capacity.used / h.capacity.portionsPerDay) * 100));
  const tab = ui.tab.hub;
  return html`<div class="stack" style="max-width:980px;margin:0 auto">
    <section class="card"><div class="row between"><div><h2 style="margin:0">${h.name}</h2><div class="row">${chip(TYPE[h.type], 'blue')}${h.registration.ngoDarpanId ? chip('NGO Darpan ' + h.registration.ngoDarpanId, 'muted') : ''}${h.registration.twelveA ? chip('12A / 80G', 'muted') : ''}${h.registration.fssaiReg ? chip('FSSAI reg ' + h.registration.fssaiReg, 'muted') : ''}${h.registration.verified ? chip('Site visit ' + h.registration.siteVisit, 'green') : chip('Not verified yet', 'amber')}</div></div>
      <div class="seg" role="group" aria-label="Hub status"><button class="${h.status === 'open' ? 'on' : ''}" data-act="hub.status" data-v="open">Open</button><button class="${h.status === 'full' ? 'on warn' : ''}" data-act="hub.status" data-v="full">Full</button><button class="${h.status === 'closed' ? 'on bad' : ''}" data-act="hub.status" data-v="closed">Closed</button></div></div>
      <div class="row" style="margin-top:8px"><div style="flex:1;min-width:180px"><div class="small muted">Capacity today: ${h.capacity.used} of ${h.capacity.portionsPerDay} portions</div><div class="meter ${util > 85 ? 'bad' : util > 60 ? 'warn' : ''}"><i style="width:${util}%"></i></div></div>
        <div class="small muted">${h.caps.canReheat ? 'Can reheat · ' : 'No reheating · '}${h.caps.coldRoom ? 'cold room · ' : 'no cold room · '}${h.caps.sealedOnly ? 'sealed food only · ' : ''}${h.caps.diet.includes('nonveg') ? 'veg + non-veg' : 'vegetarian only'}</div></div>
      ${h.note ? html`<p class="small muted" style="margin-top:6px">${h.note}</p>` : ''}
      ${!h.registration.verified ? banner('warn', 'Ops has not verified this hub yet (registrations check and site visit). You stay closed and receive no deliveries until it does.', 'Pending verification.') : h.status !== 'open' ? banner('warn', 'Inbound deliveries are re-routed to other hubs while you are ' + h.status + '. Dispatch re-checks every few seconds, including couriers already on the road.') : ''}</section>
    <div class="seg"><button class="${tab === 'inbound' ? 'on' : ''}" data-act="hub.tab" data-t="inbound">Inbound (${inbound.length + toServe.length})</button><button class="${tab === 'containers' ? 'on' : ''}" data-act="hub.tab" data-t="containers">Containers (${conts.length})</button><button class="${tab === 'log' ? 'on' : ''}" data-act="hub.tab" data-t="log">Cold-chain log</button></div>
    ${tab === 'inbound' ? html`<div class="grid2"><div class="stack">${inbound.map((a) => inboundCard(s, h, a))}${toServe.map((l) => servedCard(s, l))}${!inbound.length && !toServe.length ? empty('Nothing inbound. Deliveries to this hub appear here as soon as a courier accepts.') : ''}</div>
      <div class="stack"><section class="card"><h3>Your hub QR</h3><p class="small muted">Show this to arriving couriers. They must be inside the ${h.geofenceM} m geofence and scan the <em>current</em> code, so a photo of an old QR is useless.</p><div data-live="qr">${qrBlock(s)}</div></section>
        ${banner('info', 'Beneficiaries are never filmed or scanned. This hub confirms receipt at the door; people you feed are not tracked.', 'Privacy by design.')}</div></div>` : ''}
    ${tab === 'containers' ? html`<section class="card"><h3>Returnable containers at this hub</h3>${conts.length ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>ID</th><th>Kind</th><th>State</th><th>Cycles</th><th>Last wash</th><th></th></tr></thead><tbody>${conts.map((c) => html`<tr><td class="mono">${c.id}</td><td>${c.kind.replace('_', ' ')} · ${c.capacityKg} kg</td><td>${chip(c.state.replace(/_/g, ' '), c.state === 'needs_wash' ? 'amber' : c.state.startsWith('clean') ? 'green' : 'blue')}</td><td>${c.cycles}</td><td class="small">${c.lastWash ? fmtTime(c.lastWash.at) : '-'}</td>
      <td>${c.state === 'at_hub_full' ? html`<button class="btn sm" data-act="hub.cont" data-id="${c.id}" data-a="emptied">Mark emptied</button>` : c.state === 'needs_wash' ? html`<button class="btn sm primary" data-act="hub.cont" data-id="${c.id}" data-a="washed">Washed + sanitised</button>` : ''}</td></tr>`)}</tbody></table></div>` : empty('No containers here yet.')}
      <p class="small muted">Wash log: rinse, detergent wash, hot rinse, sanitise, air-dry. Clean containers are collected by the next courier run and swapped back to donors.</p></section>` : ''}
    ${tab === 'log' ? html`<section class="card"><h3>Arrival temperatures</h3>${h.stats.coldChainLog.length ? html`<table class="tbl"><thead><tr><th>Time</th><th>Listing</th><th>Reading</th></tr></thead><tbody>${h.stats.coldChainLog.slice(-12).reverse().map((e) => html`<tr><td>${fmtTime(e.at)}</td><td class="mono">${e.listingId}</td><td>${e.tempC} C</td></tr>`)}</tbody></table>` : empty('Readings you enter at inspection are logged here.')}</section>` : ''}
  </div>`;
}
export const liveParts = (s) => (ui.tab.hub === 'inbound' ? { qr: qrBlock(s) } : {});
export const onInput = () => {};

registerActions({
  'hub.tab': (el) => { ui.tab.hub = el.dataset.t; saveUi(); refresh(); },
  'hub.status': async (el) => { const r = await call(ctx(), 'POST /hub/status', { status: el.dataset.v }); if (r.error) toast(r.error.message, 'bad'); else toast('Hub is now ' + el.dataset.v, 'info'); },
  'hub.accept': async (el) => {
    const dr = draft();
    const r = await call(ctx(), `POST /hub/deliveries/${el.dataset.id}/inspect`, { sealOk: dr.sealOk ?? true, tempC: dr.tempC === '' ? undefined : dr.tempC, accept: true });
    if (r.error) toast(r.error.message, 'bad');
    else { const a = getState().assignments[el.dataset.id]; toast(a.hubInspection.accept ? 'Accepted. Issue the receipt OTP.' : 'Rejected: ' + a.hubInspection.reasons.join('; '), a.hubInspection.accept ? 'good' : 'bad'); dr.tempC = ''; }
  },
  'hub.reject': async (el) => {
    const dr = draft();
    const reason = dr.reason || 'seal_broken';
    const r = await call(ctx(), `POST /hub/deliveries/${el.dataset.id}/inspect`, { sealOk: reason === 'seal_broken' ? false : dr.sealOk ?? true, tempC: dr.tempC === '' || dr.tempC == null ? (reason === 'temperature' ? 30 : undefined) : dr.tempC, accept: false, reason });
    toast(r.error ? r.error.message : 'Delivery rejected. Dispatch handles the re-route or diversion.', r.error ? 'bad' : 'info');
  },
  'hub.otp': async (el) => {
    const r = await call(ctx(), `POST /hub/deliveries/${el.dataset.id}/otp`);
    if (r.error) return toast(r.error.message, 'bad');
    draft().otps[el.dataset.id] = r.data.otp;
    refresh();
  },
  'hub.served': async (el) => {
    const v = draft().served?.[el.dataset.id] ?? Math.round(getState().listings[el.dataset.id].portions * 0.92);
    const r = await call(ctx(), `POST /hub/listings/${el.dataset.id}/served`, { count: v });
    toast(r.error ? r.error.message : 'Recorded. The Schedule-II record is complete.', r.error ? 'bad' : 'good');
  },
  'hub.cont': async (el) => { const r = await call(ctx(), `POST /hub/containers/${el.dataset.id}/${el.dataset.a}`, {}); if (r.error) toast(r.error.message, 'bad'); },
});
