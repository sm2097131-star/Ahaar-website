// Shared presentational pieces.
import { html, raw, esc, fmtTime, fmtTimeSec, fmtDur, fmtDateTime, MIN } from '../util.js';
import { CATEGORIES } from '../engine/risk.js';

export const STATUS = {
  DRAFT: ['Draft', 'muted'], TRIAGE_REJECTED: ['Rejected at triage', 'red'], PENDING_REVIEW: ['Human review', 'amber'],
  QUEUED: ['In dispatch queue', 'blue'], OFFERED: ['Offer sent', 'blue'], ASSIGNED: ['Courier assigned', 'blue'],
  EN_ROUTE_PICKUP: ['Courier on the way', 'blue'], AT_PICKUP: ['Safety scan at pickup', 'amber'], IN_TRANSIT: ['In transit', 'green'],
  AT_HUB: ['At hub: inspection', 'amber'], DELIVERED: ['Delivered to hub', 'green'], CLOSED: ['Closed', 'green'],
  ABORTED_DIVERTED: ['Diverted to composting', 'red'], EXPIRED: ['Expired', 'muted'], CANCELLED: ['Cancelled', 'muted'],
};
export const ASSIGN_LABEL = { OFFERED: 'Offered', ACCEPTED: 'Accepted', EN_ROUTE: 'En route', AT_PICKUP: 'At pickup', IN_TRANSIT: 'In transit', AT_HUB: 'At hub', DELIVERED: 'Delivered', DECLINED: 'Declined', EXPIRED: 'Timed out', SUPERSEDED: 'Superseded', FAILED: 'Failed' };

export const logoSvg = html`<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="var(--green)"/><path d="M8 17h16a8 8 0 0 1-16 0z" fill="#fff"/><path d="M10 14c1-3 3-4 6-4s5 1 6 4" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/><circle cx="16" cy="8" r="1.6" fill="var(--saffron)"/></svg>`;
export const chip = (text, kind = 'muted', title = '') => html`<span class="chip ${kind}" title="${title}">${text}</span>`;
export const statusChip = (st) => chip(...(STATUS[st] || [st, 'muted']));
export const tierChip = (t) => chip(t === 1 ? 'Tier 1' : 'Tier 2', t === 1 ? 'green' : 'amber');
export const riskChip = (r) => chip({ low: 'Low risk', medium: 'Medium risk', high: 'High risk' }[r] || r, { low: 'green', medium: 'amber', high: 'red' }[r] || 'muted');
export const banner = (kind, body, title) => html`<div class="banner ${kind}" role="note">${title ? html`<strong>${title}</strong> ` : ''}${body}</div>`;
export const tile = (label, value, sub = '', kind = '') => html`<div class="tile ${kind}"><div class="tl">${label}</div><div class="tv">${value}</div>${sub ? html`<div class="ts">${sub}</div>` : ''}</div>`;
export const short = (h) => (h ? h.slice(0, 8) + '…' : '-');

export function countdown(ts, now) {
  const left = ts - now;
  return html`<span class="cd ${left < 0 ? 'bad' : left < 10 * MIN ? 'warn' : ''}" data-cd="${ts}">${fmtDur(left)}</span>`;
}

export function clockCard(l, now) {
  const c = l.triage?.clock;
  if (!c) return '';
  const kinds = {
    hot: 'Hot-held (60 C or above)', cold: 'Cold chain (5 C or below)', warm: 'Room temperature: danger-zone clock running',
    ambient_medium: 'Medium risk, ambient', none: 'Sealed / dry: not time-critical',
  };
  const by = Math.min(c.deliverBy, l.deliverByOverride ?? Infinity);
  return html`<div class="clock-card">
    <div class="ck-h"><span>Safety clock</span><span class="muted">${kinds[c.kind] || c.kind}</span></div>
    ${c.kind === 'none' ? html`<div class="muted">Use-by ${fmtDateTime(c.safeUntil)}</div>` : html`
      <div class="ck-row"><span>At a hub by</span><strong>${fmtTime(by)}</strong>${countdown(by, now)}</div>
      <div class="ck-row"><span>Eat by</span><strong>${fmtTime(c.safeUntil)}</strong>${countdown(c.safeUntil, now)}</div>
      ${c.kind === 'warm' ? html`<div class="muted small">Danger-zone minutes used: ${Math.round((now - c.dzStart) / MIN)} of ${c.limitMin}</div>` : ''}`}
  </div>`;
}

export const catLabel = (id) => CATEGORIES[id]?.label || id;

// ---- audit log wording ----
const nm = (s, id) => s.couriers[id]?.name || s.hubs[id]?.name || s.donors[id]?.name || id;
export function describeEvent(e, s) {
  const d = e.data || {};
  switch (e.type) {
    case 'LISTING_CREATED': return `Listing created: ${d.portions} portions, lot ${d.lotNo}`;
    case 'DECLARATION_ATTESTED': return `Donor attested a truthful declaration (text hash ${short(d.textHash)})`;
    case 'TRIAGE_RESULT': return `Triage verdict: ${d.verdict}${d.reasons?.length ? ' (' + d.reasons.join(', ') + ')' : ''}`;
    case 'OFFER_SENT': return `Offer sent to ${nm(s, d.courierId)}${d.wave > 1 ? ' (wave of ' + d.wave + ')' : ''}, ${d.timeoutSec}s to answer`;
    case 'OFFER_TIMEOUT': return `${nm(s, d.courierId)} did not answer in ${d.afterSec}s`;
    case 'OFFER_DECLINED': return 'Offer declined';
    case 'REASSIGN_NEXT_IN_QUEUE': return 'Moved to the next courier in the queue';
    case 'REASSIGNED': return `Re-assigned (${String(d.reason).replace(/_/g, ' ')})`;
    case 'OFFER_ACCEPTED': return `${nm(s, e.actor.id)} accepted; destination ${nm(s, d.hubId)}`;
    case 'COURIER_DEPARTED': return `Courier departed (ETA ${d.etaMin} min)`;
    case 'COURIER_AT_PICKUP': return 'Courier arrived inside the pickup geofence';
    case 'SAFETY_GATE_STEP': return `Safety gate step ${d.step} ${d.pass ? 'passed' : 'FAILED' + (d.code ? ' (' + d.code + ')' : '')}${d.tempC != null ? ', ' + d.tempC + ' C' : ''}${e.offline ? ' [captured offline]' : ''}`;
    case 'CUSTODY_TRANSFERRED': return `Custody transferred to courier${d.tempC != null ? ' at ' + d.tempC + ' C' : ''}; Schedule-II hash ${short(d.scheduleIIHash)}`;
    case 'PICKUP_REFUSED': return `Courier refused the pickup (${d.code})`;
    case 'HUB_CHECKIN': return `Courier checked in at hub (geofence ${d.distM} m, rotating QR ok)`;
    case 'HUB_QR_REJECTED': return 'Hub QR rejected (wrong or expired)';
    case 'HUB_INSPECTION_ACCEPTED': return `Hub accepted: seals ok${d.tempC != null ? ', ' + d.tempC + ' C' : ''}`;
    case 'HUB_INSPECTION_REJECTED': return `Hub rejected: ${(d.reasons || []).join('; ')}`;
    case 'HUB_OTP_ISSUED': return 'Hub manager issued the receipt OTP';
    case 'HUB_OTP_WRONG': return 'Wrong hub OTP entered';
    case 'DELIVERED': return `Delivered to ${nm(s, d.hubId)}; payout ${d.payout}`;
    case 'SERVED_AGGREGATE_RECORDED': return `Hub recorded ${d.portionsServed} portions served (aggregate only)`;
    case 'DECAY_GUARD_ABORT': return `Decay guard aborted the rescue; diverted to ${d.partner}`;
    case 'LISTING_ABORTED': return `Aborted (${String(d.reason).replace(/_/g, ' ')}); diverted to ${d.partner}`;
    case 'HUB_REROUTED': return `Hub re-routed: ${nm(s, d.from)} to ${nm(s, d.to)} (${d.why})`;
    case 'PAID_FALLBACK_BOOKED': return `Paid fleet booked as fallback (${String(d.reason).replace(/_/g, ' ')})`;
    case 'NO_ELIGIBLE_COURIER': return 'No eligible courier right now';
    case 'COURIER_NO_DEPART': return 'Courier accepted but did not depart in time';
    case 'COURIER_NO_SHOW': return 'Courier did not reach the pickup in time';
    case 'COURIER_CANCELLED': return `Courier cancelled (${d.reason})`;
    case 'COURIER_FLAGGED': return `Courier flagged: ${d.code}${d.payoutFrozen ? '; payout frozen' : ''}`;
    case 'COURIER_BANNED': return 'Courier banned';
    case 'DONOR_STRIKE': return `Donor strike: ${d.code} (${d.strikes}); status ${d.status}`;
    case 'THERMOMETER_FAILURE': return 'Courier reported a failed thermometer';
    case 'HUMAN_REVIEW': return `Human review: ${d.decision}`;
    case 'TICKET_RESOLVED': return `Ticket resolved: ${d.resolution}`;
    case 'OFFLINE_SYNC': return `Offline outbox synced (${d.applied}/${d.total} applied)`;
    case 'OFFLINE_SYNC_CONFLICT': return `Offline sync conflict: ${d.code}`;
    case 'HUB_STATUS': return `Hub status set to ${d.status}`;
    case 'LISTING_EXPIRED': return 'Listing expired';
    case 'LISTING_CANCELLED': return 'Cancelled by donor';
    case 'DIVERSION_CONFIRMED': return 'Diversion hand-over confirmed';
    case 'INCIDENT_REPORTED': return `Incident reported: ${d.text}`;
    default: return e.type.replace(/_/g, ' ').toLowerCase();
  }
}

export function auditList(entries, s, { max = 40, showHash = false } = {}) {
  const rows = entries.slice(-max).reverse();
  if (!rows.length) return html`<div class="muted">No events yet.</div>`;
  return html`<ol class="timeline">${rows.map((e) => html`<li class="${/FAIL|REJECT|ABORT|FLAG|BAN|TIMEOUT|STRIKE|NO_SHOW|CONFLICT/.test(e.type) || (e.type === 'SAFETY_GATE_STEP' && !e.data.pass) ? 'bad' : /DELIVERED|CUSTODY|ACCEPTED/.test(e.type) ? 'good' : ''}">
    <span class="t">${fmtTimeSec(e.ts)}</span><span class="who">${esc(e.actor.role)}</span><span class="what">${esc(describeEvent(e, s))}</span>${showHash ? html`<code class="h">#${e.seq} ${short(e.hash)}</code>` : ''}</li>`)}</ol>`;
}

export const empty = (text) => html`<div class="empty">${text}</div>`;
export const rupee = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
export const raw_ = raw;
