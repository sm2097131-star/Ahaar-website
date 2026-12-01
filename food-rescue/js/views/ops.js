// Ops console: live map + KPIs, review queue, tickets, dispatch explainer, tamper-evident audit, fleet, assets, policy, economics, API.
import { html, fmtTime, fmtTimeSec, fmtDateTime, MIN, esc } from '../util.js';
import { CFG } from '../config.js';
import { getState, call, read, refresh, sim, isDemo, adminUsers, setUserDisabled, fetchState, adminAnchors, runAnchorNow } from '../store.js';
import { ui, ctxFor, saveUi } from '../ui/state.js';
import { registerActions, toast } from '../ui/dom.js';
import { chip, statusChip, tierChip, riskChip, banner, tile, countdown, auditList, describeEvent, empty, rupee, short, catLabel, ASSIGN_LABEL } from '../ui/components.js';
import { mapSvg, mapLegend } from '../ui/map.js';
import { viewPhoto } from '../ui/camera.js';
import { LS, AS } from '../engine/statemachine.js';
import { verifyChain, forListing } from '../engine/audit.js';
import { eligibleCouriers, priorityOf, activeAssignment, effectiveDeliverBy } from '../engine/dispatch.js';
import { RISK_RULES_TABLE } from '../engine/risk.js';
import { overview, ROUTE_TABLE, esgReport } from '../api.js';

const ctx = () => ctxFor('ops');
const MAIN_TABS = [['live', 'Live'], ['queue', 'To do'], ['audit', 'Audit'], ['accounts', 'Accounts']];
const MORE_TABS = [['setup', 'Setup'], ['fleet', 'People'], ['assets', 'Hubs'], ['policy', 'Policy'], ['econ', 'Economics'], ['api', 'API']]; // day-to-day approvals live under Accounts; the rest is reference
const tabBtn = (tab, o) => ([k, t]) => html`<button role="tab" class="${tab === k ? 'on' : ''}" data-act="ops.tab" data-t="${k}">${t}${k === 'queue' && (o.openTickets + o.review) ? html` <span class="chip amber">${o.openTickets + o.review}</span>` : ''}</button>`;
let users = null; // loaded from the server when the Accounts tab opens
let anchors = null; // loaded when the Audit tab opens

// First-run checklist for a new live deployment; disappears once everything is in place.
function checklist(s) {
  const steps = [
    ['Set your organisation name and address', !/set your sfdo|set the registered/i.test(s.org.name + ' ' + s.org.address), 'setup'],
    ['Add a real diversion partner and remove the placeholders', Object.values(s.partners).some((p) => !isPlaceholder(p)) && !Object.values(s.partners).some(isPlaceholder), 'setup'],
    ['Approve at least one courier', Object.values(s.couriers).some((c) => !c.virtual && c.trainingDone), 'accounts'],
    ['Verify at least one hub', Object.values(s.hubs).some((h) => h.registration.verified), 'accounts'],
  ];
  if (steps.every(([, ok]) => ok)) return '';
  return html`<section class="card"><h3>Before the first pickup</h3>
    <ul style="list-style:none;padding:0;margin:0" class="stack tight">${steps.map(([t, ok, tab]) => html`<li class="row"><span class="chip ${ok ? 'green' : 'amber'}">${ok ? 'Done' : 'To do'}</span> ${ok ? html`<span class="muted">${t}</span>` : html`<button class="linkbtn" data-act="ops.tab" data-t="${tab}">${t}</button>`}</li>`)}</ul></section>`;
}

function live(s) {
  const o = overview(s);
  const L = Object.values(s.listings).filter((l) => ![LS.REJECTED, LS.CANCELLED].includes(l.status)).sort((a, b) => b.createdAt - a.createdAt);
  const sel = ui.opsListingId && s.listings[ui.opsListingId];
  return html`<div class="stack">
    ${isDemo() ? '' : checklist(s)}
    <div class="tiles">${tile('In progress', o.live, 'rescues underway')}${tile('Delivered', o.delivered, 'this session', 'good')}${tile('Needs you', o.openTickets + o.review, 'tickets and reviews', o.openTickets + o.review ? 'warn' : '')}${tile('Safety record', o.chain.ok ? 'Intact' : 'BROKEN', o.chain.ok ? o.chain.length + ' entries' : 'entry #' + o.chain.seq, o.chain.ok ? 'good' : 'bad')}</div>
    <div class="grid2"><section class="card"><h3>City map</h3><div data-live="map">${mapSvg(s, {})}</div>${mapLegend}</section>
      <section class="card"><h3>Activity</h3>${s.notices.length ? html`<ul class="small" style="padding-left:16px;margin:0">${s.notices.slice(-6).reverse().map((n) => html`<li><span class="mono">${fmtTime(n.at)}</span> ${n.text}</li>`)}</ul>` : empty(isDemo() ? 'Nothing yet. Run the demo from the Start page.' : 'Nothing yet.')}</section></div>
    <section class="card"><h3>Listings</h3>${L.length ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>Listing</th><th>Status</th><th>Deadline</th><th>Courier</th><th>Going to</th></tr></thead><tbody>${L.slice(0, 10).map((l) => {
      const a = activeAssignment(s, l);
      const by = l.triage.clock.kind !== 'none' ? effectiveDeliverBy(l) : null;
      return html`<tr data-act="ops.sel" data-id="${l.id}" style="cursor:pointer;${ui.opsListingId === l.id ? 'background:var(--green-soft)' : ''}"><td><strong>${l.title}</strong><div class="small muted">${s.donors[l.donorId].name}</div></td><td>${statusChip(l.status)}${l.reassignCount ? html`<div class="small muted">re-assigned ${l.reassignCount}×</div>` : ''}</td><td>${by && ![LS.DELIVERED, LS.CLOSED, LS.ABORTED, LS.REJECTED].includes(l.status) ? countdown(by, s.clock.now) : '-'}</td><td>${a ? s.couriers[a.courierId].name : '-'}</td><td>${s.hubs[l.currentHubId]?.name || '-'}</td></tr>`;
    })}</tbody></table></div>` : empty('No listings yet.')}</section>
    ${sel ? html`<section class="card"><h3>${sel.title}: event log</h3>${auditList(forListing(s, sel.id), s, { max: 40, showHash: true })}</section>` : ''}
    ${sel && !isDemo() ? photosCard(s, sel) : ''}
  </div>`;
}

// Evidence photos taken with the in-app camera for one listing (live mode): ops can open them; the audit log keeps their hashes.
function photosCard(s, l) {
  const ids = forListing(s, l.id).flatMap((e) => [e.data?.photoId, e.data?.receiptPhotoId].filter(Boolean));
  if (!ids.length) return '';
  return html`<section class="card"><h3>Photos</h3><div class="row">${[...new Set(ids)].map((id, i) => html`<button class="btn sm" data-act="ops.photo" data-id="${id}">Photo ${i + 1}</button>`)}</div>
    <p class="small muted">Taken with the in-app camera at the pickup and at the hub. The audit log records each photo's SHA-256.</p></section>`;
}

const CLASS_LABEL = { volunteer: 'Volunteer (sealed and dry food)', ngo_team: 'NGO team (all food)', paid_fleet: 'Paid fleet (all food)' };
const classSelect = (c, id) => html`<select id="${id}" aria-label="Courier type" style="width:auto;min-height:34px;padding:4px 8px">${Object.entries(CLASS_LABEL).map(([k, t]) => html`<option value="${k}" ${c.class === k ? 'selected' : ''}>${t}</option>`)}</select>`;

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

// The chain head is sent somewhere outside the server on a schedule. Each anchor is checked against the log as it is now.
function anchorsCard() {
  const st = { OK: ['matches the log', 'green'], MISMATCH: ['does NOT match the log', 'red'], MISSING: ['entries are missing', 'red'], CHAIN_BROKEN: ['log broken before this point', 'red'] };
  return html`<section class="card"><div class="row between"><div><h3 style="margin:0">Outside anchors</h3><div class="small muted">The head of the record is sent to a place the operator cannot quietly rewrite. A later edit shows up as a mismatch.</div></div><button class="btn sm" data-act="ops.anchorRun">Anchor now</button></div>
    ${anchors ? (anchors.configured.url || anchors.configured.dir ? '' : html`<div style="margin-top:10px" class="banner warn">No outside target is set (AHAAR_ANCHOR_URL or AHAAR_ANCHOR_DIR): anchors stay in this database only.</div>`) : ''}
    ${anchors?.anchors?.length ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>When</th><th>Entry</th><th>Hash</th><th>Sent</th><th>Check</th></tr></thead><tbody>${anchors.anchors.slice(0, 6).map((a) => html`<tr><td>${fmtDateTime(a.at)}</td><td>#${a.seq}</td><td class="mono">${short(a.hash)}</td><td>${a.delivered ? chip('yes', 'green') : chip('no', 'amber')}</td><td>${chip(...(st[a.status] || [a.status, 'muted']))}</td></tr>`)}</tbody></table></div>` : html`<p class="small muted" style="margin-top:10px">${anchors ? 'No anchors yet.' : 'Loading…'}</p>`}</section>`;
}
const loadAnchors = async () => { const r = await adminAnchors(); if (r.ok) anchors = r; refresh(); };

function audit(s) {
  const chain = s.auditMeta || verifyChain(s.audit); // the server verifies the whole log and sends the result
  const filt = ui.auditFilter;
  const rows = (filt ? s.audit.filter((e) => e.listingId === filt) : s.audit).slice(-70).reverse();
  const t = s.env.tamper;
  return html`<div class="stack"><section class="card"><div class="row between"><div><h3 style="margin:0">Safety audit log (hash chain)</h3><div class="small muted">Each entry commits to the previous entry's SHA-256. Editing or deleting any past record breaks every later hash.</div></div>
    <div class="row">${chain.ok ? chip('Chain intact · ' + chain.length + ' entries', 'green') : chip('BROKEN at #' + chain.seq + ': ' + chain.reason, 'red')}<button class="btn sm" data-act="ops.verify">Verify now</button>${t ? html`<button class="btn sm" data-act="ops.untamper">Undo tamper</button>` : isDemo() ? html`<button class="btn sm danger" data-act="ops.tamper">Tamper demo</button>` : ''}</div></div>
    ${t ? banner('bad', `Entry #${t.seq} was edited in memory (a temperature was changed). Verification now fails at that entry, which is exactly how an after-the-fact edit would be caught. The untouched copy lives in the append-only audit table, and the server restores from it if it restarts.`, 'Tampered.') : ''}
    <div class="field" style="margin-top:8px"><label for="af">Filter by listing</label><select id="af" data-bind-ui="auditFilter"><option value="">All events</option>${Object.values(s.listings).map((l) => html`<option value="${l.id}" ${filt === l.id ? 'selected' : ''}>${l.title} (${l.lotNo})</option>`)}</select></div></section>
    ${isDemo() ? '' : anchorsCard()}
    <section class="card"><div class="tblwrap"><table class="tbl"><thead><tr><th>#</th><th>Time</th><th>Actor</th><th>Event</th><th>Hash</th></tr></thead><tbody>${rows.map((e) => html`<tr class="${chain.ok === false && e.seq === chain.seq ? 'bad' : ''}" ${chain.ok === false && e.seq === chain.seq ? 'style="background:var(--red-soft)"' : ''}><td>${e.seq}</td><td class="mono">${fmtTimeSec(e.ts)}</td><td>${e.actor.role}${e.actor.id !== e.actor.role ? html`<div class="small muted">${e.actor.id}</div>` : ''}</td><td>${describeEvent(e, s)}${e.offline ? chip('offline', 'amber') : ''}</td><td class="mono">${short(e.hash)}</td></tr>`)}</tbody></table></div></section></div>`;
}

function fleet(s) {
  return html`<div class="stack"><section class="card"><h3>Couriers</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Courier</th><th>Class</th><th>Kit</th><th>Score</th><th>Flags</th><th>No-shows</th><th>Delivered</th><th>Status</th><th></th></tr></thead><tbody>${Object.values(s.couriers).filter((c) => !c.virtual && c.class !== 'aggregator').map((c) => html`<tr><td>${c.name}</td><td>${c.class.replace('_', ' ')}</td><td>${c.hasKit ? 'thermometer' : '-'}${c.hasInsulated ? ' + box' : ''}</td><td>${Math.round(c.reliability.score)}</td><td>${c.reliability.flags}</td><td>${c.reliability.noShows}</td><td>${c.reliability.delivered}</td><td>${c.banned ? chip('banned', 'red') : !c.trainingDone ? chip('pending approval', 'amber') : chip(c.status, c.status === 'available' ? 'green' : c.status === 'busy' ? 'blue' : 'muted')}</td><td class="row">${c.class === 'volunteer' ? html`<button class="btn sm ${c.trainingDone ? '' : 'primary'}" data-act="ops.approve" data-id="${c.id}" data-a="${c.trainingDone ? 0 : 1}">${c.trainingDone ? 'Revoke approval' : 'Approve'}</button>` : ''}<button class="btn sm" data-act="ops.ban" data-id="${c.id}" data-b="${c.banned ? 0 : 1}">${c.banned ? 'Unban' : 'Ban'}</button></td></tr>`)}</tbody></table></div>
    <p class="small muted">Accountability: 3 flags or a score below ${CFG.reliability.courierBanBelow} bans automatically. Flags come from photo/reading mismatch, implausible temperature change, broken seals at the hub. Flagged jobs have their payout frozen.</p></section>
    <section class="card"><h3>Donors</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Donor</th><th>Tier</th><th>Score</th><th>Triage pass</th><th>Inspections</th><th>Strikes</th><th>Status</th><th>Plan</th><th></th></tr></thead><tbody>${Object.values(s.donors).map((d) => html`<tr><td>${d.name}</td><td>${tierChip(d.tier)}</td><td>${d.reliability.score}</td><td>${d.reliability.triage.passed}/${d.reliability.triage.total}</td><td>${d.reliability.inspections.pass} ok / ${d.reliability.inspections.fail} fail</td><td>${d.strikes}</td><td>${chip(d.status, d.status === 'active' ? 'green' : 'red')}</td><td class="small">${s.billing.subscriptions[d.id]?.plan || '-'}</td><td>${d.tier === 1 ? html`<button class="btn sm" data-act="ops.tier" data-id="${d.id}" data-t="2">Make Tier 2</button>` : html`<button class="btn sm primary" data-act="ops.tier" data-id="${d.id}" data-t="1">Verify licence, make Tier 1</button>`}</td></tr>`)}</tbody></table></div>
    <p class="small muted">Donor score = 30 × questionnaire completeness + 30 × AI-triage pass rate + 40 × on-site inspection pass rate − 15 × strikes. 2 strikes suspend, 3 blacklist.</p></section></div>`;
}

function assets(s) {
  const donors = Object.values(s.donors).filter((d) => d.tier === 1);
  const conts = Object.values(s.containers);
  const byState = {};
  for (const c of conts) byState[c.state] = (byState[c.state] || 0) + 1;
  return html`<div class="stack"><section class="card"><h3>Verified hubs</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Hub</th><th>Type</th><th>Status</th><th>Capacity</th><th>Can reheat / cold room</th><th>Verification</th><th></th></tr></thead><tbody>${Object.values(s.hubs).map((h) => html`<tr><td>${h.name}</td><td>${h.type.replace(/_/g, ' ')}</td><td>${chip(h.status, h.status === 'open' ? 'green' : h.status === 'full' ? 'amber' : 'muted')}</td><td>${h.capacity.used}/${h.capacity.portionsPerDay}</td><td>${h.caps.canReheat ? 'reheat' : '-'} / ${h.caps.coldRoom ? 'cold' : '-'}</td><td class="small">${h.registration.verified ? chip('verified', 'green') : chip('not verified', 'amber')} Darpan ${h.registration.ngoDarpanId || '-'}, 12A ${h.registration.twelveA ? 'yes' : 'no'} / 80G ${h.registration.eightyG ? 'yes' : 'no'}, FSSAI ${h.registration.fssaiReg || '-'}, site visit ${h.registration.siteVisit || '-'}</td><td><button class="btn sm ${h.registration.verified ? '' : 'primary'}" data-act="ops.verifyHub" data-id="${h.id}" data-v="${h.registration.verified ? 0 : 1}">${h.registration.verified ? 'Revoke' : 'Verify after site visit'}</button></td></tr>`)}</tbody></table></div>
    <p class="small muted">A Darpan ID is self-declared, so it is a weak signal alone: onboarding also requires 12A/80G, FSSAI registration and a site visit. Unstaffed community fridges are not accepted as hubs.</p></section>
    <section class="card"><h3>Returnable containers</h3><div class="row" style="margin-bottom:8px">${Object.entries(byState).map(([k, v]) => chip(`${k.replace(/_/g, ' ')}: ${v}`, k === 'lost' ? 'red' : k === 'needs_wash' ? 'amber' : 'muted'))}</div>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>ID</th><th>Kind</th><th>State</th><th>Holder</th><th>Cycles</th><th>Seal</th><th></th></tr></thead><tbody>${conts.filter((c) => c.state !== 'clean_with_donor' || c.cycles > 3).slice(0, 30).map((c) => html`<tr><td class="mono">${c.id}</td><td>${c.kind.replace('_', ' ')} ${c.capacityKg} kg</td><td>${c.state.replace(/_/g, ' ')}</td><td>${s.donors[c.holder.id]?.name || s.hubs[c.holder.id]?.name || s.couriers[c.holder.id]?.name || c.holder.id}</td><td>${c.cycles}</td><td class="mono">${c.sealNo || '-'}</td>
        <td>${c.state === 'clean_at_hub' ? html`<select data-bind-ui="ret_${c.id}" aria-label="Return to donor">${donors.map((d) => html`<option value="${d.id}">${d.name}</option>`)}</select> <button class="btn sm" data-act="ops.ret" data-id="${c.id}">Swap back</button>` : ''}${['in_transit', 'at_hub_full'].includes(c.state) ? html`<button class="btn sm danger" data-act="ops.lost" data-id="${c.id}">Mark lost</button>` : ''}</td></tr>`)}</tbody></table></div>
      <p class="small muted">Deposit per container ${rupee(CFG.billing.depositPerContainerInr)}; forfeited so far: ${rupee(s.billing.depositForfeitedInr)}. Each container has a QR id (AHR-CONT|id) scanned at donor, courier and hub.</p></section></div>`;
}

function accounts(s) {
  const pending = {
    couriers: Object.values(s.couriers).filter((c) => !c.virtual && c.class === 'volunteer' && !c.trainingDone && !c.banned),
    hubs: Object.values(s.hubs).filter((h) => !h.registration.verified),
    donors: Object.values(s.donors).filter((d) => d.tier === 2 && d.type === 'small_firm' && d.status === 'active'),
  };
  return html`<div class="stack"><section class="card"><h3>Waiting for your decision</h3>
    ${pending.couriers.length || pending.hubs.length ? html`<ul class="small">${pending.couriers.map((c) => html`<li>Courier <strong>${c.name}</strong> (${c.vehicle.replace('_', '-')}, ${c.hasKit ? 'has' : 'no'} thermometer) ${classSelect(c, 'cls-' + c.id)} <button class="btn sm primary" data-act="ops.approve" data-id="${c.id}" data-a="1">Approve</button></li>`)}
      ${pending.hubs.map((h) => html`<li>Hub <strong>${h.name}</strong> (${h.locality}) <button class="btn sm primary" data-act="ops.verifyHub" data-id="${h.id}" data-v="1">Verify after site visit</button></li>`)}</ul>` : empty('No couriers or hubs are waiting for approval.')}
    ${pending.donors.length ? html`<p class="small muted">Small firms registered as Tier 2: ${pending.donors.map((d) => d.name).join(', ')}. Upgrade them under More, then People, once you have checked their FSSAI licence.</p>` : ''}</section>
    <section class="card"><div class="row between"><h3 style="margin:0">Sign-in accounts</h3><button class="btn sm" data-act="ops.users">Refresh</button></div>
    ${users ? html`<div class="tblwrap"><table class="tbl"><thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Linked to</th><th>Last sign-in</th><th></th></tr></thead><tbody>${users.map((u) => html`<tr><td class="mono">${u.email}</td><td>${u.name}</td><td>${u.role}${u.demo ? html` ${chip('demo', 'muted')}` : ''}</td><td class="mono small">${u.actorId}</td><td class="small">${u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'never'}</td>
      <td>${u.role === 'ops' ? '' : html`<button class="btn sm ${u.disabled ? 'primary' : 'danger'}" data-act="ops.disable" data-id="${u.id}" data-d="${u.disabled ? 0 : 1}">${u.disabled ? 'Enable' : 'Disable'}</button>`}</td></tr>`)}</tbody></table></div>
      <p class="small muted">Disabling an account signs that person out everywhere. A disabled hub is closed; a disabled courier goes offline.</p>` : empty('Loading accounts…')}</section></div>`;
}

// Organisation details and diversion partners: what a new operator sets before the first pickup.
const isPlaceholder = (p) => /placeholder/i.test(p.id + p.name);
function setup(s) {
  const f = (ui.draft.setup ||= { name: s.org.name, address: s.org.address, registration: s.org.registration || '' });
  const partners = Object.values(s.partners);
  const p = (ui.draft.partner ||= { type: 'composting' });
  return html`<div class="stack page">
    <section class="card"><h3>Your organisation</h3>
      <p class="small muted">Printed on every Schedule II record and on the diversion report. Use the name and address your surplus-food distribution registration was issued in.</p>
      <div class="field"><label for="so-n">Organisation name</label><input id="so-n" type="text" data-bind="setup.name" value="${f.name}"></div>
      <div class="field"><label for="so-a">Registered address</label><input id="so-a" type="text" data-bind="setup.address" value="${f.address}"></div>
      <div class="field"><label for="so-r">Registration number (optional)</label><input id="so-r" type="text" data-bind="setup.registration" value="${f.registration}"></div>
      <button class="btn primary" data-act="ops.saveOrg">Save</button></section>
    <section class="card"><h3>Diversion partners</h3>
      <p class="small muted">Where food goes when it cannot be delivered safely. Add your real composting or biogas partners, then remove the placeholders.</p>
      <div class="tblwrap"><table class="tbl"><tbody>${partners.map((x) => html`<tr><td>${x.name}${isPlaceholder(x) ? html` ${chip('placeholder', 'amber')}` : ''}<div class="small muted">${x.type} · ${x.loc.lat.toFixed(4)}, ${x.loc.lng.toFixed(4)}</div></td><td style="text-align:right"><button class="btn sm danger" data-act="ops.delPartner" data-id="${x.id}">Remove</button></td></tr>`)}</tbody></table></div>
      <h4 style="margin-top:14px">Add a partner</h4>
      <div class="cols2"><div class="field"><label for="sp-n">Name</label><input id="sp-n" type="text" data-bind="partner.name" value="${p.name || ''}"></div>
        <div class="field"><label for="sp-t">Type</label><select id="sp-t" data-bind="partner.type"><option value="composting" ${p.type !== 'biogas' ? 'selected' : ''}>Composting</option><option value="biogas" ${p.type === 'biogas' ? 'selected' : ''}>Biogas</option></select></div></div>
      <div class="cols2"><div class="field"><label for="sp-la">Latitude</label><input id="sp-la" type="number" step="any" data-bind="partner.lat" data-type="number" value="${p.lat ?? ''}"></div>
        <div class="field"><label for="sp-lo">Longitude</label><input id="sp-lo" type="number" step="any" data-bind="partner.lng" data-type="number" value="${p.lng ?? ''}"></div></div>
      <button class="btn" data-act="ops.addPartner">Add partner</button></section>
    <section class="card"><h3>Containers for donors</h3>
      <p class="small muted">Returnable, QR-tracked containers keep food sealed and let you trace it. Hand a set to each kitchen that lists cooked food; kitchens without containers can use their own certified packaging.</p>
      ${Object.values(s.donors).some((d) => d.tier === 1) ? html`<div class="cols2"><div class="field"><label for="sc-d">Kitchen</label><select id="sc-d" data-bind="issue.donorId">${Object.values(s.donors).filter((d) => d.tier === 1).map((d) => html`<option value="${d.id}" ${ui.draft.issue?.donorId === d.id ? 'selected' : ''}>${d.name} (holds ${Object.values(s.containers).filter((c) => c.holder.id === d.id && c.state === 'clean_with_donor').length})</option>`)}</select></div>
        <div class="field"><label for="sc-k">Kind</label><select id="sc-k" data-bind="issue.kind"><option value="gastronorm_pan">Steel pan, 8 kg</option><option value="thermal_tote" ${ui.draft.issue?.kind === 'thermal_tote' ? 'selected' : ''}>Insulated tote, 20 kg</option></select></div></div>
        <div class="field"><label for="sc-n">How many</label><input id="sc-n" type="number" min="1" max="50" data-bind="issue.count" data-type="number" value="${ui.draft.issue?.count ?? 4}"></div>
        <button class="btn" data-act="ops.issue">Issue containers</button>` : html`<p class="small muted">Promote a kitchen to Tier 1 (More, People) first.</p>`}</section></div>`;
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
  return html`<section class="card"><h3>Role-based API (${rows.length} routes)</h3><p class="small muted">Every screen talks to the engine only through these routes, served by the Node server under <code>/api</code> (for example <code>POST /api/donor/listings</code>). The session cookie decides who you are; role and ownership checks run on the server. Browsers only ever receive the slice of state their role may see.</p>
    <div class="tblwrap"><table class="tbl"><thead><tr><th>Route</th><th>Roles</th><th>What it does</th></tr></thead><tbody>${rows.map((r) => html`<tr><td class="mono">${r.spec}</td><td>${r.roles.join(', ')}</td><td class="small">${r.summary}</td></tr>`)}</tbody></table></div></section>`;
}

export function render(s) {
  const tab = ui.tab.ops;
  const o = overview(s);
  const inMore = MORE_TABS.some(([k]) => k === tab);
  return html`<div class="stack"><div class="tabs" role="tablist">${MAIN_TABS.map(tabBtn(tab, o))}<button class="${inMore ? 'on' : ''}" data-act="ops.more" aria-expanded="${inMore || !!ui.opsMore}">More ${inMore || ui.opsMore ? '▴' : '▾'}</button></div>
    ${inMore || ui.opsMore ? html`<div class="tabs" role="tablist">${MORE_TABS.map(tabBtn(tab, o))}</div>` : ''}
    ${tab === 'setup' ? setup(s) : tab === 'live' ? live(s) : tab === 'queue' ? queue(s) : tab === 'audit' ? audit(s) : tab === 'fleet' ? fleet(s) : tab === 'assets' ? assets(s) : tab === 'accounts' ? accounts(s) : tab === 'policy' ? policy(s) : tab === 'econ' ? econ(s) : api()}</div>`;
}
export const liveParts = (s) => (ui.tab.ops === 'live' ? { map: mapSvg(s, {}) } : {});
export const onInput = (el) => {
  if (el.dataset.bindUi === 'auditFilter') { ui.auditFilter = el.value; saveUi(); refresh(); fetchState(true); }
};

const download = (blob, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
const loadUsers = async () => {
  const r = await adminUsers();
  if (r.ok) users = r.users; else toast(r.error?.message || 'Could not load accounts.', 'bad');
  refresh();
};
const done = (r, okMsg) => toast(r.error ? r.error.message : okMsg, r.error ? 'bad' : 'good');

registerActions({
  'ops.issue': async () => {
    const f = ui.draft.issue || {};
    const donorId = f.donorId || Object.values(getState().donors).find((d) => d.tier === 1)?.id;
    done(await call(ctx(), 'POST /ops/containers/issue', { donorId, kind: f.kind || 'gastronorm_pan', count: f.count ?? 4 }), 'Containers issued.');
  },
  'ops.saveOrg': async () => { const f = ui.draft.setup || {}; done(await call(ctx(), 'POST /ops/org', { name: f.name, address: f.address, registration: f.registration }), 'Organisation details saved.'); },
  'ops.addPartner': async () => {
    const p = ui.draft.partner || {};
    const r = await call(ctx(), 'POST /ops/partners', { name: p.name, type: p.type, lat: p.lat, lng: p.lng });
    if (!r.error) ui.draft.partner = { type: p.type };
    done(r, 'Partner added.');
  },
  'ops.delPartner': async (el) => done(await call(ctx(), `POST /ops/partners/${el.dataset.id}/delete`), 'Partner removed.'),
  'ops.photo': async (el) => { try { await viewPhoto(el.dataset.id); } catch (e) { toast(e.message, 'bad'); } },
  'ops.more': () => { ui.opsMore = !ui.opsMore; saveUi(); refresh(); },
  'ops.tab': (el) => { ui.tab.ops = el.dataset.t; saveUi(); refresh(); fetchState(true); if (el.dataset.t === 'accounts') loadUsers(); if (el.dataset.t === 'audit' && !isDemo()) loadAnchors(); },
  'ops.anchorRun': async () => { const r = await runAnchorNow(); if (!r.ok) return toast(r.error?.message || 'Could not anchor.', 'bad'); toast(r.skipped ? 'Nothing new to anchor.' : 'Anchored.', 'good'); loadAnchors(); },
  'ops.sel': (el) => { ui.opsListingId = el.dataset.id; saveUi(); refresh(); fetchState(true); },
  'ops.review': async (el) => done(await call(ctx(), `POST /ops/listings/${el.dataset.id}/review`, { decision: el.dataset.d, note: el.dataset.d === 'reject' ? 'Reliability or photo concerns' : '' }), 'Review recorded.'),
  'ops.ticket': async (el) => done(await call(ctx(), `POST /ops/tickets/${el.dataset.id}/resolve`, { resolution: el.dataset.r }), 'Ticket resolved: ' + el.dataset.r.replace(/_/g, ' ')),
  'ops.ban': async (el) => { const r = await call(ctx(), `POST /ops/couriers/${el.dataset.id}/ban`, { ban: el.dataset.b === '1' }); if (r.error) toast(r.error.message, 'bad'); },
  'ops.approve': async (el) => done(await call(ctx(), `POST /ops/couriers/${el.dataset.id}/approve`, { approve: el.dataset.a === '1', class: document.getElementById('cls-' + el.dataset.id)?.value }), el.dataset.a === '1' ? 'Courier approved. They can receive offers now.' : 'Approval revoked.'),
  'ops.verifyHub': async (el) => done(await call(ctx(), `POST /ops/hubs/${el.dataset.id}/verify`, { verified: el.dataset.v === '1' }), el.dataset.v === '1' ? 'Hub verified. The manager can now open for deliveries.' : 'Verification revoked; the hub is closed.'),
  'ops.tier': async (el) => {
    const to = Number(el.dataset.t);
    let body = { tier: to };
    if (to === 1) {
      const licenceNo = window.prompt('FSSAI licence number (14 digits) printed on the donor’s licence. Only continue after you have checked it with FSSAI.');
      if (!licenceNo) return;
      body = { tier: 1, licenceNo: licenceNo.trim() };
    }
    done(await call(ctx(), `POST /ops/donors/${el.dataset.id}/tier`, body), `Donor is now Tier ${to}.`);
  },
  'ops.users': () => loadUsers(),
  'ops.disable': async (el) => {
    const r = await setUserDisabled(el.dataset.id, el.dataset.d === '1');
    if (!r.ok) return toast(r.error?.message || 'Could not change the account.', 'bad');
    await loadUsers();
    await fetchState(true);
  },
  'ops.verify': async () => {
    const r = (await read(ctx(), 'POST /ops/audit/verify')).data;
    if (!r) return toast('Could not verify the chain.', 'bad');
    toast(r.ok ? `Audit chain intact (${r.length} entries).` : `Chain BROKEN at entry #${r.seq}: ${r.reason}`, r.ok ? 'good' : 'bad');
    refresh();
  },
  'ops.tamper': async () => { const r = await sim('/tamper'); if (!r.ok) toast(r.error?.message || 'Could not tamper.', 'bad'); },
  'ops.untamper': async () => { const r = await sim('/untamper'); if (!r.ok) toast(r.error?.message || 'Could not undo.', 'bad'); },
  'ops.ret': async (el) => { const sel = document.querySelector(`[data-bind-ui="ret_${el.dataset.id}"]`); const r = await call(ctx(), `POST /ops/containers/${el.dataset.id}/return_to_donor`, { donorId: sel?.value }); if (r.error) toast(r.error.message, 'bad'); },
  'ops.lost': async (el) => { const r = await call(ctx(), `POST /ops/containers/${el.dataset.id}/lost`, {}); if (r.error) toast(r.error.message, 'bad'); },
  'ops.esg': async () => {
    const r = await read(ctx(), 'GET /ops/reports/esg');
    if (r.error) return toast(r.error.message, 'bad');
    download(new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' }), 'diversion-report.json');
  },
  'ops.csv': async () => {
    const r = await read(ctx(), 'GET /ops/reports/schedule-ii');
    if (r.error) return toast(r.error.message, 'bad');
    download(new Blob([r.data], { type: 'text/csv' }), 'schedule-ii-all.csv');
  },
});
