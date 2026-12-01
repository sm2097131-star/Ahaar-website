// Entity factories for self-registered accounts (donor / courier / hub), plus the ops approval steps.
// Pure functions over the plain-JSON state, same as the rest of the engine. The server supplies the random secret.
import { CFG } from '../config.js';
import { uid } from '../util.js';
import { append } from './audit.js';
import { ApiError } from './statemachine.js';
import { CATEGORIES } from './risk.js';

const text = (v, max = 80) => String(v ?? '').trim().slice(0, max);
const need = (v, label, max) => {
  const t = text(v, max);
  if (!t) throw new ApiError(400, 'FIELD_REQUIRED', `${label} is required.`);
  return t;
};
export function parseLoc(p, fallback) {
  const lat = Number(p?.lat);
  const lng = Number(p?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)) return { lat, lng };
  if (fallback) return { ...fallback };
  throw new ApiError(400, 'BAD_LOCATION', 'Enter a valid latitude and longitude.');
}
const initials = (name) => (text(name).replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean).map((w) => w[0]).join('') || 'DN').toUpperCase().slice(0, 3);

// Households and small firms start as Tier 2 (sealed, labelled packaged food only). Ops can promote a verified
// licensed kitchen to Tier 1.
export function createDonor(s, p, secret, center) {
  const name = need(p.name, 'Name', 60);
  const type = ['household', 'small_firm'].includes(p.type) ? p.type : 'household';
  const locality = need(p.locality, 'Locality', 40);
  const id = uid(s, 'don');
  const d = {
    id, code: (initials(name) + id.slice(-2)).toUpperCase().slice(0, 5), name, type, tier: 2, locality, loc: parseLoc(p, center),
    address: text(p.address, 120) || `${locality}`, secret, status: 'active', strikes: 0, lotSeq: 0,
    fssai: { licenceNo: null, valid: false },
    reliability: { score: 65, questionnaireCompleteness: 0.5, triage: { passed: 0, total: 0 }, inspections: { pass: 0, fail: 0 } },
    templates: [], recurring: [],
  };
  s.donors[id] = d;
  return d;
}

export function createCourier(s, p, center) {
  const name = need(p.name, 'Name', 60);
  const vehicle = ['bike', 'three_wheeler', 'van'].includes(p.vehicle) ? p.vehicle : 'bike';
  const id = uid(s, 'cou');
  const cap = Math.max(5, Math.min(1000, Number(p.capacityKg) || (vehicle === 'bike' ? 12 : vehicle === 'three_wheeler' ? 150 : 400)));
  const c = {
    id, name, class: 'volunteer', vehicle, capacityKg: cap, hasKit: !!p.hasKit, hasInsulated: !!p.hasInsulated,
    trainingDone: false, approval: 'pending', loc: parseLoc(p, center),
    speedKmph: vehicle === 'bike' ? 26 : vehicle === 'three_wheeler' ? 22 : 24, status: 'offline', currentAssignmentId: null, banned: false,
    reliability: { score: 70, flags: 0, noShows: 0, delivered: 0 },
  };
  s.couriers[id] = c;
  return c;
}

const HUB_TYPES = ['night_shelter', 'ngo_kitchen', 'childcare_institution', 'hospital_kitchen', 'community_fridge'];
// A new hub starts CLOSED and unverified. It cannot open until ops has checked its registrations and visited the site.
export function createHub(s, p, secret, center) {
  const name = need(p.name, 'Hub name', 70);
  const type = HUB_TYPES.includes(p.type) ? p.type : 'ngo_kitchen';
  const locality = need(p.locality, 'Locality', 40);
  const sealedOnly = type === 'childcare_institution' || type === 'community_fridge' || !!p.sealedOnly;
  const id = uid(s, 'hub');
  const h = {
    id, name, type, locality, loc: parseLoc(p, center), address: text(p.address, 120) || locality, geofenceM: CFG.dispatch.geofenceM,
    status: 'closed', secret, acceptRate: 0.9,
    capacity: { portionsPerDay: Math.max(10, Math.min(5000, Math.round(Number(p.portionsPerDay) || 100))), used: 0 },
    caps: { acceptsCooked: !sealedOnly, canReheat: !sealedOnly && p.canReheat !== false, coldRoom: !!p.coldRoom, sealedOnly, diet: p.vegOnly ? ['veg'] : ['veg', 'nonveg'] },
    registration: { ngoDarpanId: text(p.ngoDarpanId, 40) || null, twelveA: !!p.twelveA, eightyG: !!p.eightyG, fssaiReg: text(p.fssaiReg, 40) || null, siteVisit: null, verified: false },
    hours: text(p.hours, 40) || '18:00 - 23:00', stats: { servedTotal: 0, coldChainLog: [] },
  };
  s.hubs[id] = h;
  return h;
}

// ---------- ops approvals (each writes the audit chain) ----------
// The courier's type decides what they may carry: cooked, time-critical food needs a paid or NGO courier; volunteers carry sealed and dry goods.
export const COURIER_CLASSES = ['volunteer', 'ngo_team', 'paid_fleet'];
export function approveCourier(s, courierId, approve, by, now, cls) {
  const c = s.couriers[courierId];
  if (!c || c.virtual) throw new ApiError(404, 'NOT_FOUND', 'Courier not found');
  if (cls !== undefined && cls !== null && cls !== '' && !COURIER_CLASSES.includes(cls)) throw new ApiError(400, 'BAD_CLASS', 'Courier type must be volunteer, ngo_team or paid_fleet.');
  if (cls) c.class = cls;
  c.trainingDone = !!approve;
  c.approval = approve ? 'approved' : 'rejected';
  if (!approve) c.status = 'offline';
  append(s, { type: approve ? 'COURIER_APPROVED' : 'COURIER_APPROVAL_REVOKED', actor: { role: 'ops', id: by }, data: { courierId, class: c.class } }, now);
  return c;
}

export function verifyHub(s, hubId, verified, by, now, visitDate) {
  const h = s.hubs[hubId];
  if (!h) throw new ApiError(404, 'NOT_FOUND', 'Hub not found');
  h.registration.verified = !!verified;
  h.registration.siteVisit = verified ? text(visitDate, 20) || new Date(now).toISOString().slice(0, 10) : null;
  if (!verified) h.status = 'closed';
  append(s, { type: verified ? 'HUB_VERIFIED' : 'HUB_VERIFICATION_REVOKED', actor: { role: 'ops', id: by }, data: { hubId } }, now);
  return h;
}

export function setDonorTier(s, donorId, p, by, now) {
  const d = s.donors[donorId];
  if (!d) throw new ApiError(404, 'NOT_FOUND', 'Donor not found');
  const tier = Number(p.tier);
  if (![1, 2].includes(tier)) throw new ApiError(400, 'BAD_TIER', 'Tier must be 1 or 2.');
  if (tier === 1) {
    const licenceNo = need(p.licenceNo, 'FSSAI licence number', 20);
    d.tier = 1;
    d.fssai = { licenceNo, category: text(p.category, 40) || 'State licence', valid: true, supervisor: true, hygieneRating: Math.max(1, Math.min(5, Number(p.hygieneRating) || 3)) };
    d.type = text(p.type, 30).replace(/\s+/g, '_').toLowerCase() || (['household', 'small_firm'].includes(d.type) ? 'restaurant' : d.type);
  } else {
    d.tier = 2;
    d.fssai = { licenceNo: null, valid: false };
  }
  append(s, { type: 'DONOR_TIER_SET', actor: { role: 'ops', id: by }, data: { donorId, tier: d.tier } }, now);
  return d;
}

// ---------- donor menu templates (Tier 1 "list in 30 seconds" flow) ----------
const HOLDING = ['hot_held', 'chilled', 'ambient'];
const VEG = ['veg', 'nonveg', 'egg'];
export function addTemplate(s, donorId, p) {
  const d = s.donors[donorId];
  if (!d) throw new ApiError(404, 'NOT_FOUND', 'Donor not found');
  if (d.templates.length >= 40) throw new ApiError(409, 'TOO_MANY_TEMPLATES', 'Remove an old dish before adding a new one.');
  const cat = CATEGORIES[p.category];
  if (!cat) throw new ApiError(400, 'BAD_CATEGORY', 'Choose a food category.');
  const t = {
    id: uid(s, 'tpl'),
    title: need(p.title, 'Dish name', 60),
    category: p.category,
    vegStatus: cat.cooked ? (VEG.includes(p.vegStatus) ? p.vegStatus : 'veg') : 'veg',
    holding: HOLDING.includes(p.holding) ? p.holding : cat.cooked ? 'hot_held' : 'ambient',
    kgPerPortion: Math.max(0.02, Math.min(5, Number(p.kgPerPortion) || (cat.cooked ? 0.3 : 0.2))),
    portions: Math.max(1, Math.min(5000, Math.round(Number(p.portions) || 50))),
  };
  d.templates.push(t);
  return t;
}
export function removeTemplate(s, donorId, tplId) {
  const d = s.donors[donorId];
  const i = d ? d.templates.findIndex((t) => t.id === tplId) : -1;
  if (i < 0) throw new ApiError(404, 'NOT_FOUND', 'Dish not found');
  d.templates.splice(i, 1);
  return { removed: tplId };
}

export function addPartner(s, p, by, now) {
  const name = need(p.name, 'Partner name', 70);
  const type = ['composting', 'biogas'].includes(p.type) ? p.type : 'composting';
  const id = uid(s, 'ptn');
  s.partners[id] = { id, name, type, loc: parseLoc(p) };
  append(s, { type: 'PARTNER_ADDED', actor: { role: 'ops', id: by }, data: { partnerId: id, name } }, now);
  return s.partners[id];
}

// The registered organisation printed on every record (Schedule II) and the diversion report.
export function setOrg(s, p, by, now) {
  s.org = {
    name: need(p.name, 'Organisation name', 90),
    address: need(p.address, 'Registered address', 160),
    registration: text(p.registration, 60) || null,
    note: text(p.note, 240) || s.org.note,
  };
  append(s, { type: 'ORG_UPDATED', actor: { role: 'ops', id: by }, data: { name: s.org.name } }, now);
  return s.org;
}

export function removePartner(s, partnerId, by, now) {
  if (!s.partners[partnerId]) throw new ApiError(404, 'NOT_FOUND', 'Partner not found');
  if (Object.keys(s.partners).length <= 1) throw new ApiError(409, 'LAST_PARTNER', 'Keep at least one diversion partner: unsafe food needs somewhere to go.');
  const name = s.partners[partnerId].name;
  delete s.partners[partnerId];
  append(s, { type: 'PARTNER_REMOVED', actor: { role: 'ops', id: by }, data: { partnerId, name } }, now);
  return { removed: partnerId };
}

// Returnable, QR-tracked food containers: ops hands a set to a donor (a new live deployment starts with none).
export const CONTAINER_KINDS = { gastronorm_pan: { prefix: 'GN', capacityKg: 8 }, thermal_tote: { prefix: 'TT', capacityKg: 20 } };
export function issueContainers(s, p, by, now) {
  const d = s.donors[p.donorId];
  if (!d) throw new ApiError(404, 'NOT_FOUND', 'Donor not found');
  const kind = CONTAINER_KINDS[p.kind] ? p.kind : null;
  if (!kind) throw new ApiError(400, 'BAD_KIND', 'Kind must be gastronorm_pan or thermal_tote.');
  const count = Math.round(Number(p.count));
  if (!(count >= 1 && count <= 50)) throw new ApiError(400, 'BAD_COUNT', 'Issue between 1 and 50 containers at a time.');
  const { prefix, capacityKg } = CONTAINER_KINDS[kind];
  const ids = [];
  let n = Object.keys(s.containers).length;
  for (let i = 0; i < count; i++) {
    let id;
    do { n += 1; id = `${prefix}-${String(n).padStart(3, '0')}`; } while (s.containers[id]);
    s.containers[id] = {
      id, kind, capacityKg, qrPayload: `AHR-CONT|${id}`, state: 'clean_with_donor', holder: { kind: 'donor', id: d.id },
      depositInr: CFG.billing.depositPerContainerInr, cycles: 0, lastWash: null, sealNo: null, listingId: null, history: [{ at: now, event: 'issued', donorId: d.id }],
    };
    ids.push(id);
  }
  append(s, { type: 'CONTAINERS_ISSUED', actor: { role: 'ops', id: by }, data: { donorId: d.id, kind, count, ids } }, now);
  return { issued: ids };
}
