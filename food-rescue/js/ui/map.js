// Schematic city map (no map tiles, works offline). Projects fictional coordinates into an SVG.
import { html, raw, esc, haversineKm } from '../util.js';
import { AS_LIVE } from '../engine/statemachine.js';
import { CFG } from '../config.js';

const W = 820;
const H = 500;
const PAD = 46;

function bounds(s) {
  const pts = [
    ...Object.values(s.donors).map((d) => d.loc), ...Object.values(s.hubs).map((h) => h.loc),
    ...Object.values(s.partners).map((p) => p.loc), ...Object.values(s.couriers).filter((c) => !c.virtual && c.class !== 'aggregator').map((c) => c.loc),
  ];
  const lat = pts.map((p) => p.lat);
  const lng = pts.map((p) => p.lng);
  return { minLat: Math.min(...lat) - 0.006, maxLat: Math.max(...lat) + 0.006, minLng: Math.min(...lng) - 0.008, maxLng: Math.max(...lng) + 0.008 };
}

export function mapSvg(s, { focus = null, height = H } = {}) {
  const b = bounds(s);
  const mid = (b.minLat + b.maxLat) / 2;
  const kx = Math.cos((mid * Math.PI) / 180);
  const spanX = (b.maxLng - b.minLng) * kx;
  const spanY = b.maxLat - b.minLat;
  const sc = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
  const ox = (W - spanX * sc) / 2;
  const oy = (H - spanY * sc) / 2;
  const X = (lng) => ox + (lng - b.minLng) * kx * sc;
  const Y = (lat) => H - oy - (lat - b.minLat) * sc;
  const kmToPx = sc / 111; // 1 degree of latitude is about 111 km
  const pt = (p) => `${X(p.lng).toFixed(1)},${Y(p.lat).toFixed(1)}`;
  const out = [];
  // faint grid
  for (let i = 1; i < 8; i++) out.push(`<line class="mg" x1="${(W / 8) * i}" y1="0" x2="${(W / 8) * i}" y2="${H}"/>`);
  for (let i = 1; i < 5; i++) out.push(`<line class="mg" x1="0" y1="${(H / 5) * i}" x2="${W}" y2="${(H / 5) * i}"/>`);
  // routes of live assignments
  for (const a of Object.values(s.assignments)) {
    if (!AS_LIVE.has(a.state) && !(a.divertTo && !a.divertDoneAt)) continue;
    const c = s.couriers[a.courierId];
    const l = s.listings[a.listingId];
    const donor = s.donors[l.donorId];
    const hub = s.hubs[a.hubId];
    const pre = a.state === 'ACCEPTED' || a.state === 'EN_ROUTE' || a.state === 'AT_PICKUP';
    if (a.divertTo && !a.divertDoneAt) out.push(`<polyline class="route divert" points="${pt(c.loc)} ${pt(s.partners[a.divertTo].loc)}"/>`);
    else {
      if (pre) out.push(`<polyline class="route pre" points="${pt(c.loc)} ${pt(donor.loc)}"/><polyline class="route" points="${pt(donor.loc)} ${pt(hub.loc)}"/>`);
      else out.push(`<polyline class="route live" points="${pt(c.loc)} ${pt(hub.loc)}"/>`);
    }
  }
  // partners
  for (const p of Object.values(s.partners)) out.push(`<g class="pt partner"><path d="M${X(p.loc.lng)},${Y(p.loc.lat) - 9} l9,9 l-9,9 l-9,-9z"/><text x="${X(p.loc.lng) + 13}" y="${Y(p.loc.lat) + 4}">${esc(p.name.replace(' (demo)', ''))}</text></g>`);
  // hubs + geofence
  for (const h of Object.values(s.hubs)) {
    const x = X(h.loc.lng);
    const y = Y(h.loc.lat);
    out.push(`<g class="pt hub ${h.status}${focus === h.id ? ' focus' : ''}"><circle class="gf" cx="${x}" cy="${y}" r="${Math.max(9, (h.geofenceM / 1000) * kmToPx * 4)}"/><circle cx="${x}" cy="${y}" r="8"/><text x="${x + 13}" y="${y + 4}">${esc(h.name.split('(')[0].trim())}</text></g>`);
  }
  // donors
  for (const d of Object.values(s.donors)) {
    const x = X(d.loc.lng);
    const y = Y(d.loc.lat);
    out.push(`<g class="pt donor t${d.tier}${focus === d.id ? ' focus' : ''}"><rect x="${x - 7}" y="${y - 7}" width="14" height="14" rx="3"/><text x="${x + 12}" y="${y + 4}">${esc(d.name.split(',')[0])}</text></g>`);
  }
  // couriers
  for (const c of Object.values(s.couriers)) {
    if (c.class === 'aggregator' && !c.virtual) continue;
    if (c.virtual && !c.currentAssignmentId) continue;
    const x = X(c.loc.lng);
    const y = Y(c.loc.lat);
    out.push(`<g class="pt courier ${c.class} ${c.status}${focus === c.id ? ' focus' : ''}"><circle cx="${x}" cy="${y}" r="${c.currentAssignmentId ? 7 : 5}"/><text x="${x + 9}" y="${y - 7}">${esc(c.name.split(' ')[0])}</text></g>`);
  }
  return html`<svg class="citymap" viewBox="0 0 ${W} ${H}" style="height:${height}px" role="img" aria-label="Schematic city map with donors, hubs, couriers and live routes">${raw(out.join(''))}</svg>`;
}

export const mapLegend = html`<div class="legend">
  <span><i class="lg donor t1"></i>Tier 1 donor</span><span><i class="lg donor t2"></i>Tier 2 donor</span>
  <span><i class="lg hub"></i>Verified hub (ring = ${CFG.dispatch.geofenceM} m geofence)</span><span><i class="lg courier"></i>Courier</span>
  <span><i class="lg partner"></i>Composting / biogas partner</span><span><i class="lg route"></i>Live route</span></div>`;

export const kmBetween = (a, b) => haversineKm(a, b);
