// Ops console: live map + KPIs, review queue, tickets, dispatch explainer, tamper-evident audit, fleet, assets, policy, economics, API.
import { html, fmtTime, fmtTimeSec, fmtDateTime, MIN, esc } from '../util.js';
import { CFG } from '../config.js';
import { getState, call, read, mutate, refresh } from '../store.js';
import { ui, ctxFor, saveUi } from '../ui/state.js';
import { registerActions, toast } from '../ui/dom.js';
import { chip, statusChip, tierChip, riskChip, banner, tile, countdown, auditList, describeEvent, empty, rupee, short, catLabel, ASSIGN_LABEL } from '../ui/components.js';
import { mapSvg, mapLegend } from '../ui/map.js';
import { LS, AS } from '../engine/statemachine.js';
import { verifyChain, forListing } from '../engine/audit.js';
import { eligibleCouriers, priorityOf, activeAssignment, effectiveDeliverBy } from '../engine/dispatch.js';
import { RISK_RULES_TABLE } from '../engine/risk.js';
import { overview, ROUTE_TABLE, esgReport } from '../api.js';

const ctx = () => ctxFor('ops');
const TABS = [['live', 'Live'], ['queue', 'Queue & flags'], ['audit', 'Audit'], ['fleet', 'Fleet & donors'], ['assets', 'Hubs & containers'], ['policy', 'Policy'], ['econ', 'Economics'], ['api', 'API']];

function live(s) {
  const o = overview(s);
  const L = Object.values(s.listings).filter((l) => ![LS.REJECTED, LS.CANCELLED].includes(l.status)).sort((a, b) => b.createdAt - a.createdAt);
  const sel = ui.opsListingId && s.listings[ui.opsListingId];
  return html`<div class="stack">
    <div class="tiles">${tile('Live rescues', o.live, 'in the pipeline now')}${tile('Delivered (session)', o.delivered, 'hub receipt complete', 'good')}${tile('Portions rescued', s.stats.mealsTotal.toLocaleString('en-IN'), 'incl. fictional history')}
      ${tile('Diverted to compost', s.stats.abortedDiverted, 'decay guard / unsafe', s.stats.abortedDiverted ? 'warn' : '')}${tile('Open tickets', o.openTickets, 'need an ops decision', o.openTickets ? 'warn' : '')}${tile('Audit chain', o.chain.ok ? 'Intact' : 'BROKEN', o.chain.ok ? o.chain.length + ' entries' : 'entry #' + o.chain.seq, o.chain.ok ? 'good' : 'bad')}</div>
    <div class="grid2"><section class="card"><h3>City map</h3><div data-live="map">${mapSvg(s, {})}</div>${mapLegend}</section>
      <section class="card"><h3>Activity</h3>${s.notices.length ? html`<ul class="small" style="padding-left:16px;margin:0">${s.notices.slice(-9).reverse().map((n) => html`<li><span class="mono">${fmtTime(n.at)}</span> <span class="muted">[${n.role}]</span> ${n.text}</li>`)}</ul>` : empty('Run a scenario from the Overview tab.')}</section></div>
    <section class="card"><h3>Listings</h3>${L.length ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>Listing</th><th>Donor</th><th>Status</th><th>Hub deadline</th><th>Courier</th><th>Destination</th></tr></thead><tbody>${L.slice(0, 14).map((l) => {
      const a = activeAssignment(s, l);
      const by = l.triage.clock.kind !== 'none' ? effectiveDeliverBy(l) : null;
      return html`<tr data-act="ops.sel" data-id="${l.id}" style="cursor:pointer;${ui.opsListingId === l.id ? 'background:var(--green-soft)' : ''}"><td><strong>${l.title}</strong><div class="small muted">${l.portions}p · ${l.lotNo}</div></td><td>${s.donors[l.donorId].name} ${tierChip(l.tier)}</td><td>${statusChip(l.status)}${l.reassignCount ? html`<div class="small muted">re-assigned ${l.reassignCount}×</div>` : ''}</td><td>${by && ![LS.DELIVERED, LS.CLOSED, LS.ABORTED, LS.REJECTED].includes(l.status) ? countdown(by, s.clock.now) : '-'}</td><td>${a ? s.couriers[a.courierId].name : '-'}</td><td>${s.hubs[l.currentHubId]?.name || '-'}</td></tr>`;
    })}</tbody></table></div>` : empty('No listings yet. Use a scenario on the Overview tab, or list food from the Donor app.')}</section>
    ${sel ? html`<section class="card"><h3>${sel.title}: event log</h3>${auditList(forListing(s, sel.id), s, { max: 40, showHash: true })}</section>` : ''}
  </div>`;
}

function ticketActions(t) {
  if (t.type === 'THERMOMETER_FAILURE') return html`<button class="btn sm primary" data-act="ops.ticket" data-id="${t.id}" data-r="approve_backup">Approve backup thermometer</button><button class="btn sm" data-act="ops.ticket" data-id="${t.id}" data-r="deny">Deny, re-assign</button>`;
  if (t.type === 'COURIER_FLAG') return html`<button class="btn sm" data-act="ops.ticket" data-id="${t.id}" data-r="keep_frozen">Keep payout frozen</button><button class="btn sm" data-act="ops.ticket" data-id="${t.id}" data-r="release_payout">Release payout</button>`;
  return html`<button class="btn sm" data-act="ops.ticket" data-id="${t.id}" data-r="acknowledged">Acknowledge</button>`;
}

function queue(s) {
  const review = Object.values(s.listings).filter((l) => l.status === LS.REVIEW);
  const open = s.tickets.filter((t) => t.status === 'open');
  const closed = s.tickets.filter((t) => t.status !== 'open').slice(-5).reverse();
  const q = Object.values(s.listings).filter((l) => [LS.QUEUED, LS.OFFERED].includes(l.status)).sort((a, b) => priorityOf(b, s.clock.now) - priorityOf(a, s.clock.now));
  const sel = ui.opsListingId && s.listings[ui.opsListingId];
  const rows = sel && [LS.QUEUED, LS.OFFERED].includes(sel.status) ? eligibleCouriers(s, sel, s.clock.now).slice(0, 8) : null;
  return html`<div class="stack"><div class="grid2 even">
    <section class="card"><h3>Human review (Tier 2)</h3>${review.length ? review.map((l) => html`<div class="item" style="cursor:default;margin-bottom:8px"><div class="row between"><strong>${l.title}</strong>${chip('reliability ' + s.donors[l.donorId].reliability.score, 'amber')}</div>
      <div class="small muted">${s.donors[l.donorId].name} · ${l.portions} packs</div><ul class="small">${l.triage.reasons.filter((r) => r.level === 'warn').map((r) => html`<li>${r.text}</li>`)}${l.triage.reasons.every((r) => r.level !== 'warn') ? html`<li>Low reliability score: manual check required.</li>` : ''}</ul>
      <div class="row"><button class="btn sm primary" data-act="ops.review" data-id="${l.id}" data-d="approve">Approve</button><button class="btn sm danger" data-act="ops.review" data-id="${l.id}" data-d="reject">Reject</button></div></div>`) : empty('Nothing waiting for review.')}</section>
    <section class="card"><h3>Tickets ${open.length ? chip(open.length + ' open', 'amber') : ''}</h3>${open.length ? open.map((t) => html`<div class="item" style="cursor:default;margin-bottom:8px"><div class="row between"><strong>${t.type.replace(/_/g, ' ')}</strong><span class="small muted">${fmtTime(t.openedAt)}</span></div><div class="small">${t.text}</div><div class="row" style="margin-top:6px">${ticketActions(t)}</div></div>`) : empty('No open tickets.')}
      ${closed.length ? html`<h4 style="margin-top:10px">Recently resolved</h4><ul class="small muted">${closed.map((t) => html`<li>${t.type.replace(/_/g, ' ')}: ${t.resolution}</li>`)}</ul>` : ''}</section></div>
    <section class="card"><h3>Dispatch queue</h3>${q.length ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>Listing</th><th>Tier</th><th>Priority</th><th>Offers sent</th><th>Re-assigned</th><th>Paid fallback</th></tr></thead><tbody>${q.map((l) => html`<tr data-act="ops.sel" data-id="${l.id}" style="cursor:pointer"><td>${l.title}</td><td>${tierChip(l.tier)}</td><td>${Math.round(priorityOf(l, s.clock.now))}</td><td>${l.offerCount}</td><td>${l.reassignCount}</td><td>${l.fallbackBooked ? chip('booked', 'green') : '-'}</td></tr>`)}</tbody></table></div>` : empty('Queue is empty.')}
      <p class="small muted">Priority = Tier 1 boost + urgency (grows as the safe window closes) + queue age. Click a row to see why couriers were or were not chosen.</p></section>
    ${rows ? html`<section class="card"><h3>Dispatch explainer: ${sel.title}</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Courier</th><th>Class</th><th>Pickup ETA</th><th>Total</th><th>Score</th><th>Why / why not</th></tr></thead><tbody>${rows.map((r) => html`<tr><td>${r.courier.name}</td><td>${r.courier.class.replace('_', ' ')}</td><td>${Math.round(r.pickupEta)} min</td><td>${r.total ? Math.round(r.total) + ' min' : '-'}</td><td>${r.ok ? Math.round(r.score) : '-'}</td><td class="small">${r.ok ? chip('eligible', 'green') : r.why.join('; ')}</td></tr>`)}</tbody></table></div></section>` : ''}
  </div>`;
}

function audit(s) {
  const chain = verifyChain(s.audit);
  const filt = ui.auditFilter;
  const rows = (filt ? s.audit.filter((e) => e.listingId === filt) : s.audit).slice(-70).reverse();
  const t = s.env.tamper;
  return html`<div class="stack"><section class="card"><div class="row between"><div><h3 style="margin:0">Safety audit log (hash chain)</h3><div class="small muted">Each entry commits to the previous entry's SHA-256. Editing or deleting any past record breaks every later hash.</div></div>
    <div class="row">${chain.ok ? chip('Chain intact · ' + chain.length + ' entries', 'green') : chip('BROKEN at #' + chain.seq + ': ' + chain.reason, 'red')}<button class="btn sm" data-act="ops.verify">Verify now</button>${t ? html`<button class="btn sm" data-act="ops.untamper">Undo tamper</button>` : html`<button class="btn sm danger" data-act="ops.tamper">Tamper demo</button>`}</div></div>
    ${t ? banner('bad', `Entry #${t.seq} was edited in memory (a temperature was changed). Verification now fails at that entry, which is exactly how an after-the-fact edit would be caught. In production the chain head is also anchored externally.`, 'Tampered.') : ''}
    <div class="field" style="margin-top:8px"><label for="af">Filter by listing</label><select id="af" data-bind-ui="auditFilter"><option value="">All events</option>${Object.values(s.listings).map((l) => html`<option value="${l.id}" ${filt === l.id ? 'selected' : ''}>${l.title} (${l.lotNo})</option>`)}</select></div></section>
    <section class="card"><div class="tblwrap"><table class="tbl"><thead><tr><th>#</th><th>Time</th><th>Actor</th><th>Event</th><th>Hash</th></tr></thead><tbody>${rows.map((e) => html`<tr class="${chain.ok === false && e.seq === chain.seq ? 'bad' : ''}" ${chain.ok === false && e.seq === chain.seq ? 'style="background:var(--red-soft)"' : ''}><td>${e.seq}</td><td class="mono">${fmtTimeSec(e.ts)}</td><td>${e.actor.role}${e.actor.id !== e.actor.role ? html`<div class="small muted">${e.actor.id}</div>` : ''}</td><td>${describeEvent(e, s)}${e.offline ? chip('offline', 'amber') : ''}</td><td class="mono">${short(e.hash)}</td></tr>`)}</tbody></table></div></section></div>`;
}

function fleet(s) {
  return html`<div class="stack"><section class="card"><h3>Couriers</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Courier</th><th>Class</th><th>Kit</th><th>Score</th><th>Flags</th><th>No-shows</th><th>Delivered</th><th>Status</th><th></th></tr></thead><tbody>${Object.values(s.couriers).filter((c) => !c.virtual && c.class !== 'aggregator').map((c) => html`<tr><td>${c.name}</td><td>${c.class.replace('_', ' ')}</td><td>${c.hasKit ? 'thermometer' : '-'}${c.hasInsulated ? ' + box' : ''}</td><td>${Math.round(c.reliability.score)}</td><td>${c.reliability.flags}</td><td>${c.reliability.noShows}</td><td>${c.reliability.delivered}</td><td>${c.banned ? chip('banned', 'red') : chip(c.status, c.status === 'available' ? 'green' : c.status === 'busy' ? 'blue' : 'muted')}</td><td><button class="btn sm" data-act="ops.ban" data-id="${c.id}" data-b="${c.banned ? 0 : 1}">${c.banned ? 'Unban' : 'Ban'}</button></td></tr>`)}</tbody></table></div>
    <p class="small muted">Accountability: 3 flags or a score below ${CFG.reliability.courierBanBelow} bans automatically. Flags come from photo/reading mismatch, implausible temperature change, broken seals at the hub. Flagged jobs have their payout frozen.</p></section>
    <section class="card"><h3>Donors</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Donor</th><th>Tier</th><th>Score</th><th>Triage pass</th><th>Inspections</th><th>Strikes</th><th>Status</th><th>Plan</th></tr></thead><tbody>${Object.values(s.donors).map((d) => html`<tr><td>${d.name}</td><td>${tierChip(d.tier)}</td><td>${d.reliability.score}</td><td>${d.reliability.triage.passed}/${d.reliability.triage.total}</td><td>${d.reliability.inspections.pass} ok / ${d.reliability.inspections.fail} fail</td><td>${d.strikes}</td><td>${chip(d.status, d.status === 'active' ? 'green' : 'red')}</td><td class="small">${s.billing.subscriptions[d.id]?.plan || '-'}</td></tr>`)}</tbody></table></div>
    <p class="small muted">Donor score = 30 × questionnaire completeness + 30 × AI-triage pass rate + 40 × on-site inspection pass rate − 15 × strikes. 2 strikes suspend, 3 blacklist.</p></section></div>`;
}

function assets(s) {
  const donors = Object.values(s.donors).filter((d) => d.tier === 1);
  const conts = Object.values(s.containers);
  const byState = {};
  for (const c of conts) byState[c.state] = (byState[c.state] || 0) + 1;
  return html`<div class="stack"><section class="card"><h3>Verified hubs</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Hub</th><th>Type</th><th>Status</th><th>Capacity</th><th>Can reheat / cold room</th><th>Verification</th></tr></thead><tbody>${Object.values(s.hubs).map((h) => html`<tr><td>${h.name}</td><td>${h.type.replace(/_/g, ' ')}</td><td>${chip(h.status, h.status === 'open' ? 'green' : h.status === 'full' ? 'amber' : 'muted')}</td><td>${h.capacity.used}/${h.capacity.portionsPerDay}</td><td>${h.caps.canReheat ? 'reheat' : '-'} / ${h.caps.coldRoom ? 'cold' : '-'}</td><td class="small">Darpan ${h.registration.ngoDarpanId}, 12A/80G, FSSAI ${h.registration.fssaiReg}, site visit ${h.registration.siteVisit}</td></tr>`)}</tbody></table></div>
    <p class="small muted">A Darpan ID is self-declared, so it is a weak signal alone: onboarding also requires 12A/80G, FSSAI registration and a site visit. Unstaffed community fridges are not accepted as hubs.</p></section>
    <section class="card"><h3>Returnable containers</h3><div class="row" style="margin-bottom:8px">${Object.entries(byState).map(([k, v]) => chip(`${k.replace(/_/g, ' ')}: ${v}`, k === 'lost' ? 'red' : k === 'needs_wash' ? 'amber' : 'muted'))}</div>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>ID</th><th>Kind</th><th>State</th><th>Holder</th><th>Cycles</th><th>Seal</th><th></th></tr></thead><tbody>${conts.filter((c) => c.state !== 'clean_with_donor' || c.cycles > 3).slice(0, 30).map((c) => html`<tr><td class="mono">${c.id}</td><td>${c.kind.replace('_', ' ')} ${c.capacityKg} kg</td><td>${c.state.replace(/_/g, ' ')}</td><td>${s.donors[c.holder.id]?.name || s.hubs[c.holder.id]?.name || s.couriers[c.holder.id]?.name || c.holder.id}</td><td>${c.cycles}</td><td class="mono">${c.sealNo || '-'}</td>
        <td>${c.state === 'clean_at_hub' ? html`<select data-bind-ui="ret_${c.id}" aria-label="Return to donor">${donors.map((d) => html`<option value="${d.id}">${d.name}</option>`)}</select> <button class="btn sm" data-act="ops.ret" data-id="${c.id}">Swap back</button>` : ''}${['in_transit', 'at_hub_full'].includes(c.state) ? html`<button class="btn sm danger" data-act="ops.lost" data-id="${c.id}">Mark lost</button>` : ''}</td></tr>`)}</tbody></table></div>
      <p class="small muted">Deposit per container ${rupee(CFG.billing.depositPerContainerInr)}; forfeited so far: ${rupee(s.billing.depositForfeitedInr)}. Each container has a QR id (AHR-CONT|id) scanned at donor, courier and hub.</p></section></div>`;
}

function policy(s) {
  const S = CFG.safety;
  const D = CFG.dispatch;
  const kv = (rows) => html`<table class="tbl"><tbody>${rows.map(([k, v, n]) => html`<tr><td>${k}</td><td class="mono">${v}</td><td class="small muted">${n || ''}</td></tr>`)}</tbody></table>`;
  return html`<div class="stack">${banner('warn', html`Numbers marked <em>design</em> are product choices, not regulations. Only the 5-60 C danger zone, 60 C hot-holding, 5 C cold-holding and Schedule-I fridge limit (below 7 C) come from FSSAI material. Review with a food-safety professional before launch.`)}
    <div class="grid2 even"><section class="card"><h3>Food-safety thresholds</h3>${kv([['Hot holding', S.hotMinC + ' C', 'FSSAI'], ['Cold accept', '≤ ' + S.coldAcceptMaxC + ' C', 'FSSAI'], ['Cold conditional', '≤ ' + S.coldConditionalMaxC + ' C within ' + S.coldConditionalTransitMin + ' min', 'design'], ['Danger-zone limit', S.dzLimitMin + ' min', 'design (brief: 2 h)'], ['Hot weather (≥ ' + S.hotAmbientC + ' C)', S.dzLimitHotAmbientMin + ' min', 'design'], ['Serving buffer', S.serveBufferMin + ' min', 'design'], ['Hot max age', S.hotMaxAgeMin + ' min', 'FSSAI guidance: eat within ~4 h'], ['Min shelf life (packaged)', S.minShelfLifeH + ' h', 'design'], ['Photo max age', S.photoMaxAgeSec + ' s', 'design'], ['Reheat core', S.reheatCoreC + ' C', 'FSSAI']])}</section>
      <section class="card"><h3>Dispatch settings</h3>${kv([['Offer timeout', D.offerTimeoutSec + ' s', 'brief: 2 min'], ['Offers at once', D.topKNormal + ' (widens to ' + D.topKCritical + ' when < ' + D.criticalWindowMin + ' min remain)', 'design'], ['Paid fallback after', D.maxOffersBeforeFallback + ' offers or ' + D.paidFallbackAfterMin + ' min', 'design'], ['Depart grace', D.departGraceMin + ' min', 'design'], ['Geofence', D.geofenceM + ' m', 'design'], ['Hub QR rotation', CFG.qr.slotSec + ' s', 'design'], ['OTP attempts', CFG.otp.maxAttempts, 'design']])}</section></div>
    <section class="card"><h3>Risk rules</h3><table class="tbl"><tbody>${RISK_RULES_TABLE.map((r) => html`<tr><td class="strong">${r.rule}</td><td>${r.detail}</td></tr>`)}</tbody></table></section></div>`;
}

function econ(s) {
  const subs = Object.values(s.billing.subscriptions);
  const mrr = subs.reduce((n, x) => n + x.feeInr, 0);
  const paidOut = s.ledger.filter((x) => x.kind === 'inr').reduce((n, x) => n + x.amount, 0);
  const credits = s.ledger.filter((x) => x.kind === 'credits').reduce((n, x) => n + x.amount, 0);
  const portions = Object.values(s.listings).filter((l) => [LS.DELIVERED, LS.CLOSED].includes(l.status)).reduce((n, l) => n + l.portions, 0);
  const esg = esgReport(s);
  return html`<div class="stack"><div class="tiles">${tile('Subscription MRR', rupee(mrr), subs.filter((x) => x.feeInr).length + ' Tier 1 sites (illustrative price)')}${tile('CSR pool left', rupee(s.billing.csrPool.balance), 'spent on per-km pay: ' + rupee(s.billing.csrPool.spent))}${tile('Courier cost (session)', rupee(paidOut), credits + ' volunteer credits')}${tile('Cost / portion (session)', portions ? rupee(paidOut / portions) : '-', portions + ' portions delivered', 'warn')}</div>
    <div class="grid2 even"><section class="card"><h3>1. B2B waste-diversion subscription</h3><p class="small">Hotels, canteens and campuses pay a monthly fee for guaranteed scheduled pickup, returnable containers, Schedule-II compliance logs and diversion reports. Sell <em>documented diversion and disposal savings</em>. Donation is <strong>not</strong> recognised as compliance under the Solid Waste Management Rules 2026, and the prototype never says it is.</p>
        <button class="btn sm" data-act="ops.esg">Download ESG / diversion report (JSON)</button><button class="btn sm" data-act="ops.csv">Download Schedule-II CSV</button></section>
      <section class="card"><h3>2. Discounted resale ${chip('OFF', 'muted')}</h3><p class="small">Disabled by default. A sale is no longer free distribution under the 2019 regulations, must stop before use-by/expiry, may need its own FSSAI e-commerce licensing review (FSSAI's 2024 advisory asks for 30% or 45 days of shelf life at delivery), and can pull food away from donation. If built later: separate entity, donate-first rule.</p><span class="small muted">flag: resaleChannel = ${String(CFG.flags.resaleChannel)}</span></section>
      <section class="card"><h3>3. CSR and institutional grants</h3><p class="small">CSR can sponsor per-km courier pay and container pools. A new nonprofit needs 12A/80G plus a 3-year track record before it can be a CSR implementing agency, so early CSR flows through an established partner NGO. CSR cannot pay for a company's own statutory waste duties.</p><div class="meter"><i style="width:${Math.round((s.billing.csrPool.spent / CFG.billing.csrPoolInr) * 100)}%"></i></div></section>
      <section class="card"><h3>ESG summary</h3><dl class="kv small"><dt>Portions rescued</dt><dd>${esg.portionsRescued}</dd><dt>Kg rescued</dt><dd>${esg.kgRescued}</dd><dt>Diverted / aborted</dt><dd>${esg.abortedAndDiverted}</dd><dt>Compliance records</dt><dd>${esg.complianceRecords}</dd><dt>Container cycles</dt><dd>${esg.containerCycles}</dd><dt>Audit chain head</dt><dd class="mono">${short(esg.auditChainHead)}</dd></dl><p class="small muted">${esg.note}</p></section></div></div>`;
}

function api() {
  const rows = ROUTE_TABLE();
  return html`<section class="card"><h3>Role-based API (${rows.length} routes)</h3><p class="small muted">Every screen in this prototype talks to the engine only through these routes, with role and ownership checks. Replace <code>js/api.js</code> with HTTP calls to move to a real backend.</p>
    <div class="tblwrap"><table class="tbl"><thead><tr><th>Route</th><th>Roles</th><th>What it does</th></tr></thead><tbody>${rows.map((r) => html`<tr><td class="mono">${r.spec}</td><td>${r.roles.join(', ')}</td><td class="small">${r.summary}</td></tr>`)}</tbody></table></div></section>`;
}

export function render(s) {
  const tab = ui.tab.ops;
  const o = overview(s);
  return html`<div class="stack"><div class="seg" style="flex-wrap:wrap" role="tablist">${TABS.map(([k, t]) => html`<button role="tab" class="${tab === k ? 'on' : ''}" data-act="ops.tab" data-t="${k}">${t}${k === 'queue' && (o.openTickets + o.review) ? html` <span class="chip amber">${o.openTickets + o.review}</span>` : ''}</button>`)}</div>
    ${tab === 'live' ? live(s) : tab === 'queue' ? queue(s) : tab === 'audit' ? audit(s) : tab === 'fleet' ? fleet(s) : tab === 'assets' ? assets(s) : tab === 'policy' ? policy(s) : tab === 'econ' ? econ(s) : api()}</div>`;
}
export const liveParts = (s) => (ui.tab.ops === 'live' ? { map: mapSvg(s, {}) } : {});
export const onInput = (el) => {
  if (el.dataset.bindUi === 'auditFilter') { ui.auditFilter = el.value; saveUi(); refresh(); }
};

registerActions({
  'ops.tab': (el) => { ui.tab.ops = el.dataset.t; saveUi(); refresh(); },
  'ops.sel': (el) => { ui.opsListingId = el.dataset.id; saveUi(); refresh(); },
  'ops.review': (el) => { const r = call(ctx(), `POST /ops/listings/${el.dataset.id}/review`, { decision: el.dataset.d, note: el.dataset.d === 'reject' ? 'Reliability or photo concerns' : '' }); toast(r.error ? r.error.message : 'Review recorded.', r.error ? 'bad' : 'good'); },
  'ops.ticket': (el) => { const r = call(ctx(), `POST /ops/tickets/${el.dataset.id}/resolve`, { resolution: el.dataset.r }); toast(r.error ? r.error.message : 'Ticket resolved: ' + el.dataset.r.replace(/_/g, ' '), r.error ? 'bad' : 'good'); },
  'ops.ban': (el) => { call(ctx(), `POST /ops/couriers/${el.dataset.id}/ban`, { ban: el.dataset.b === '1' }); },
  'ops.verify': () => { const r = read(ctx(), 'POST /ops/audit/verify').data; toast(r.ok ? `Audit chain intact (${r.length} entries).` : `Chain BROKEN at entry #${r.seq}: ${r.reason}`, r.ok ? 'good' : 'bad'); refresh(); },
  'ops.tamper': () => mutate((s) => {
    const i = s.audit.findIndex((e) => e.type === 'SAFETY_GATE_STEP' && e.data.tempC != null);
    const idx = i >= 0 ? i : Math.floor(s.audit.length / 2);
    if (!s.audit[idx]) return;
    s.env.tamper = { idx, seq: s.audit[idx].seq, original: JSON.stringify(s.audit[idx].data) };
    s.audit[idx].data = { ...s.audit[idx].data, tempC: 61 };
    if (s.audit[idx].data.tempC === JSON.parse(s.env.tamper.original).tempC) s.audit[idx].data.tampered = true;
  }),
  'ops.untamper': () => mutate((s) => { const t = s.env.tamper; if (t) { s.audit[t.idx].data = JSON.parse(t.original); delete s.env.tamper; } }),
  'ops.ret': (el) => { const sel = document.querySelector(`[data-bind-ui="ret_${el.dataset.id}"]`); const r = call(ctx(), `POST /ops/containers/${el.dataset.id}/return_to_donor`, { donorId: sel?.value }); if (r.error) toast(r.error.message, 'bad'); },
  'ops.lost': (el) => { const r = call(ctx(), `POST /ops/containers/${el.dataset.id}/lost`, {}); if (r.error) toast(r.error.message, 'bad'); },
  'ops.esg': () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(esgReport(getState()), null, 2)], { type: 'application/json' })); a.download = 'diversion-report.json'; a.click(); },
  'ops.csv': () => { const csv = read(ctx(), 'GET /ops/reports/schedule-ii').data; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'schedule-ii-all.csv'; a.click(); },
});
