// Demo data. EVERYTHING here is fictional: businesses, hubs, people, licence numbers and history.
import { CFG, CITY } from './config.js';
import { HOUR } from './util.js';

// Sim start: 21:30 IST on today's date (16:00 UTC), when hostel/canteen/banquet surplus appears
export function defaultStart() {
  const d = new Date();
  d.setUTCHours(16, 0, 0, 0);
  return d.getTime();
}

const T = (id, title, category, vegStatus, holding, kgPerPortion, portions) => ({ id, title, category, vegStatus, holding, kgPerPortion, portions });

function donor(id, code, name, type, tier, locality, loc, extra = {}) {
  return {
    id, code, name, type, tier, locality, loc, address: `${locality}, Pune (demo address)`,
    secret: 'sec-' + id, status: 'active', strikes: 0, lotSeq: 0,
    fssai: tier === 1 ? { licenceNo: 'DEMO-LIC-' + code, category: 'State licence', valid: true, supervisor: true, hygieneRating: 4 } : { licenceNo: null, valid: false },
    reliability: tier === 1
      ? { score: 88, questionnaireCompleteness: 1, triage: { passed: 18, total: 19 }, inspections: { pass: 17, fail: 1 } }
      : { score: 65, questionnaireCompleteness: 0.5, triage: { passed: 0, total: 0 }, inspections: { pass: 0, fail: 0 } },
    templates: [], recurring: [], ...extra,
  };
}

// A production-style start: no fictional businesses, hubs, couriers or history. Real accounts register themselves;
// ops approves couriers, hubs and Tier 1 kitchens. The two partners are placeholders: replace them with real
// composting / biogas partners (POST /ops/partners) before the first pickup, and delete these.
export function createEmptyState(now = Date.now()) {
  const c = CITY.center;
  return {
    meta: { version: 1, seq: 0, createdAt: now, mode: 'live' },
    clock: { now, speed: 1, running: true },
    env: { ambientC: 30, offline: false, autopilot: { couriers: false, hubs: false }, faults: { ignoreCouriers: [], closeHubOnCustody: false, thermometerFails: false, disableFallback: true } },
    org: { name: 'Ahaar Food Rescue (set your SFDO name)', address: 'Set the registered address', note: 'Surplus food distribution organisation details are configured by the operator.' },
    donors: {}, hubs: {}, couriers: {}, containers: {}, listings: {}, assignments: {},
    partners: {
      ptn_placeholder_1: { id: 'ptn_placeholder_1', name: 'Composting partner (placeholder, replace)', type: 'composting', loc: { lat: c.lat - 0.03, lng: c.lng - 0.02 } },
      ptn_placeholder_2: { id: 'ptn_placeholder_2', name: 'Biogas partner (placeholder, replace)', type: 'biogas', loc: { lat: c.lat + 0.03, lng: c.lng + 0.03 } },
    },
    audit: [], tickets: [], photos: {}, ledger: [], outbox: {}, notices: [], bots: {},
    billing: { subscriptions: {}, csrPool: { name: 'CSR sponsor pool', balance: 0, spent: 0 }, depositForfeitedInr: 0 },
    stats: { mealsTotal: 0, kgTotal: 0, rescues: 0, abortedDiverted: 0, daily: [0, 0, 0, 0, 0, 0, 0], note: 'Live counters.' },
    cityName: CITY.name,
  };
}

export function createSeed(now = defaultStart()) {
  const s = {
    meta: { version: 1, seq: 0, createdAt: now, mode: 'demo' },
    clock: { now, speed: 60, running: false },
    env: { ambientC: 24, offline: false, autopilot: { couriers: true, hubs: true }, faults: { ignoreCouriers: [], closeHubOnCustody: false, thermometerFails: false } },
    org: { name: 'Ahaar Food Rescue Trust (demo SFDO)', address: 'Demo address, Pune', note: 'Registered as a surplus food distribution organisation under the FSS (Recovery and Distribution of Surplus Food) Regulations 2019 (registration pending in this demo)' },
    donors: {}, hubs: {}, couriers: {}, containers: {}, partners: {}, listings: {}, assignments: {},
    audit: [], tickets: [], photos: {}, ledger: [], outbox: {}, notices: [], bots: {},
    billing: { subscriptions: {}, csrPool: { name: 'Demo CSR sponsor pool', balance: CFG.billing.csrPoolInr, spent: 0 }, depositForfeitedInr: 0 },
    stats: { mealsTotal: 1840, kgTotal: 640, rescues: 41, abortedDiverted: 3, daily: [210, 260, 198, 305, 280, 322, 265], note: 'Historical figures are fictional demo data.' },
  };

  // ---- Tier 1 donors ----
  const banquet = donor('don_banquet', 'SRB', 'Spice Route Banquets', 'banquet', 1, 'Kothrud', { lat: 18.5074, lng: 73.8077 });
  banquet.templates = [
    T('t1', 'Veg biryani', 'rice_dish', 'veg', 'hot_held', 0.4, 90),
    T('t2', 'Dal tadka', 'dal_curry', 'veg', 'hot_held', 0.25, 80),
    T('t3', 'Paneer butter masala', 'dairy_sweet', 'veg', 'hot_held', 0.2, 60),
    T('t4', 'Chicken curry', 'egg_meat_fish', 'nonveg', 'hot_held', 0.25, 50),
    T('t5', 'Phulka rotis', 'roti_dry', 'veg', 'ambient', 0.06, 200),
  ];
  banquet.recurring = [{ id: 'rec1', label: 'Fri / Sat 23:30', template: 't1' }];
  const hostel = donor('don_hostel', 'SBH', "Sunrise Boys' Hostel Mess", 'hostel_mess', 1, 'Shivajinagar', { lat: 18.5308, lng: 73.8474 });
  hostel.templates = [
    T('t1', 'Veg khichdi', 'rice_dish', 'veg', 'hot_held', 0.35, 60),
    T('t2', 'Mixed veg sabzi', 'dal_curry', 'veg', 'hot_held', 0.2, 70),
    T('t3', 'Chapati', 'roti_dry', 'veg', 'ambient', 0.05, 150),
    T('t4', 'Curd (chilled)', 'cold_only', 'veg', 'chilled', 0.15, 40),
  ];
  hostel.recurring = [{ id: 'rec1', label: 'Daily 21:45', template: 't1' }];
  const canteen = donor('don_canteen', 'TPC', 'TechPark Canteen, Tower B', 'corporate_canteen', 1, 'Baner', { lat: 18.559, lng: 73.7868 });
  canteen.templates = [
    T('t1', 'Veg pulao', 'rice_dish', 'veg', 'hot_held', 0.35, 70),
    T('t2', 'Rajma curry', 'dal_curry', 'veg', 'hot_held', 0.25, 60),
    T('t3', 'Egg curry', 'egg_meat_fish', 'egg', 'hot_held', 0.25, 40),
    T('t4', 'Packaged juice cartons', 'packaged_sealed', 'veg', 'ambient', 0.2, 100),
  ];
  canteen.recurring = [{ id: 'rec1', label: 'Mon-Fri 15:30', template: 't1' }];
  const bakery = donor('don_bakery', 'DBB', 'Daily Bread Bakery', 'shop', 1, 'Deccan', { lat: 18.5167, lng: 73.8412 });
  bakery.templates = [
    T('t1', 'Packaged bread loaves', 'bakery_packaged', 'veg', 'ambient', 0.4, 40),
    T('t2', 'Biscuit packs', 'packaged_sealed', 'veg', 'ambient', 0.15, 60),
    T('t3', 'Plain cake slices (no cream)', 'roti_dry', 'veg', 'ambient', 0.1, 50),
  ];
  bakery.recurring = [{ id: 'rec1', label: 'Daily 20:45', template: 't1' }];
  // ---- Tier 2 donors ----
  const house = donor('don_house', 'MKH', 'Meera K. (household)', 'household', 2, 'Swargate', { lat: 18.5018, lng: 73.8636 });
  const kirana = donor('don_kirana', 'GBK', 'Green Basket Kirana', 'small_firm', 2, 'Viman Nagar', { lat: 18.5362, lng: 73.875 });
  for (const d of [banquet, hostel, canteen, bakery, house, kirana]) s.donors[d.id] = d;
  for (const d of [banquet, hostel, canteen]) s.billing.subscriptions[d.id] = { plan: 'Scheduled pickups + compliance logs', feeInr: CFG.billing.subscriptionInrPerSiteMonth, since: now - 40 * 24 * HOUR };
  s.billing.subscriptions[bakery.id] = { plan: 'Pay per pickup', feeInr: 0, since: now - 12 * 24 * HOUR };

  // ---- hubs (verified drop-off points) ----
  const hub = (id, name, type, locality, loc, caps, cap, extra = {}) => ({
    id, name, type, locality, loc, address: `${locality}, Pune (demo address)`, geofenceM: CFG.dispatch.geofenceM,
    status: 'open', secret: 'hub-' + id, acceptRate: 0.95,
    capacity: { portionsPerDay: cap, used: 0 },
    caps: { acceptsCooked: true, canReheat: true, coldRoom: false, sealedOnly: false, diet: ['veg', 'nonveg'], ...caps },
    registration: { ngoDarpanId: 'DEMO/2021/' + id.slice(-4).toUpperCase(), twelveA: true, eightyG: true, fssaiReg: 'DEMO-REG-' + id.slice(-4).toUpperCase(), siteVisit: '2026-09-14', verified: true },
    hours: '18:00 - 01:00', stats: { servedTotal: 0, coldChainLog: [] }, ...extra,
  });
  const hubs = [
    hub('hub_shanti', 'Shanti Night Shelter', 'night_shelter', 'Deccan', { lat: 18.5195, lng: 73.8553 }, { diet: ['veg', 'nonveg'] }, 160, { hours: '19:00 - 00:30' }),
    hub('hub_asha', 'Asha Community Kitchen (NGO)', 'ngo_kitchen', 'Kothrud', { lat: 18.512, lng: 73.818 }, { coldRoom: true }, 400, { hours: '18:00 - 02:00' }),
    hub('hub_stars', "Little Stars Children's Home", 'childcare_institution', 'Shivajinagar', { lat: 18.54, lng: 73.83 }, { acceptsCooked: false, canReheat: false, sealedOnly: true, diet: ['veg'] }, 80, { hours: '10:00 - 20:00', note: 'Sealed / packaged food only. Child-care institutions are closing to outside cooked food after recent incidents.' }),
    hub('hub_seva', 'Seva Hospital Attendant Kitchen', 'hospital_kitchen', 'Yerwada', { lat: 18.53, lng: 73.866 }, { coldRoom: true }, 220, { status: 'closed', hours: '18:00 - 23:00' }),
    hub('hub_fridge', 'Chowk Community Fridge (staffed)', 'community_fridge', 'Deccan', { lat: 18.5235, lng: 73.8478 }, { acceptsCooked: false, canReheat: false, coldRoom: true, sealedOnly: true }, 60, { hours: '24 h, attendant 09:00-22:00', note: 'Staffed point. Unstaffed community fridges are not counted as verified hubs.' }),
  ];
  for (const h of hubs) s.hubs[h.id] = h;

  // ---- couriers ----
  const courier = (id, name, cls, vehicle, cap, kit, ins, loc, score, extra = {}) => ({
    id, name, class: cls, vehicle, capacityKg: cap, hasKit: kit, hasInsulated: ins, trainingDone: true, loc,
    speedKmph: vehicle === 'bike' ? 26 : vehicle === 'three_wheeler' ? 22 : 24, status: 'available', currentAssignmentId: null, banned: false,
    reliability: { score, flags: 0, noShows: 0, delivered: Math.round(score / 4) }, ...extra,
  });
  const cs = [
    courier('cou_arjun', 'Arjun (paid fleet, bike)', 'paid_fleet', 'bike', 25, true, true, { lat: 18.512, lng: 73.812 }, 91),
    courier('cou_sana', 'Sana (paid fleet, 3-wheeler)', 'paid_fleet', 'three_wheeler', 150, true, true, { lat: 18.525, lng: 73.845 }, 88),
    courier('cou_vikram', 'Vikram (paid fleet, mini-van)', 'paid_fleet', 'van', 400, true, true, { lat: 18.55, lng: 73.795 }, 84),
    courier('cou_ngo', 'Asha NGO Team 1 (van)', 'ngo_team', 'van', 220, true, true, { lat: 18.514, lng: 73.822 }, 90),
    courier('cou_rohan', 'Rohan (volunteer, bike, no kit)', 'volunteer', 'bike', 12, false, false, { lat: 18.508, lng: 73.862 }, 76),
    courier('cou_priya', 'Priya (volunteer, bike + kit)', 'volunteer', 'bike', 15, true, false, { lat: 18.532, lng: 73.85 }, 80),
    courier('agg_template', 'QuickFleet partner (paid API)', 'aggregator', 'bike', 25, true, true, { lat: 18.52, lng: 73.85 }, 85, { virtual: false, status: 'offline' }),
  ];
  for (const c of cs) s.couriers[c.id] = c;

  // ---- reusable containers (QR-tracked) ----
  let n = 0;
  const addContainers = (kind, count, holder, cap) => {
    for (let i = 0; i < count; i++) {
      n++;
      const id = (kind === 'gastronorm_pan' ? 'GN-' : 'TT-') + String(n).padStart(3, '0');
      s.containers[id] = {
        id, kind, capacityKg: cap, qrPayload: `AHR-CONT|${id}`, state: holder.kind === 'donor' ? 'clean_with_donor' : 'clean_at_hub',
        holder, depositInr: CFG.billing.depositPerContainerInr, cycles: 3, lastWash: { at: now - 6 * HOUR, by: 'hub:seed', method: 'Rinse, detergent wash, hot rinse, sanitise, air-dry' }, sealNo: null, listingId: null, history: [],
      };
    }
  };
  addContainers('gastronorm_pan', 6, { kind: 'donor', id: 'don_banquet' }, 8);
  addContainers('thermal_tote', 4, { kind: 'donor', id: 'don_banquet' }, 20);
  addContainers('gastronorm_pan', 5, { kind: 'donor', id: 'don_hostel' }, 8);
  addContainers('thermal_tote', 2, { kind: 'donor', id: 'don_hostel' }, 20);
  addContainers('gastronorm_pan', 5, { kind: 'donor', id: 'don_canteen' }, 8);
  addContainers('thermal_tote', 2, { kind: 'donor', id: 'don_canteen' }, 20);
  addContainers('gastronorm_pan', 4, { kind: 'hub', id: 'hub_shanti' }, 8);
  addContainers('gastronorm_pan', 6, { kind: 'hub', id: 'hub_asha' }, 8);

  // ---- waste-valorisation partners (fallback when food cannot be delivered safely) ----
  s.partners = {
    ptn_green: { id: 'ptn_green', name: 'GreenLoop Composting (demo)', type: 'composting', loc: { lat: 18.49, lng: 73.84 } },
    ptn_bio: { id: 'ptn_bio', name: 'BioGas Collective (demo)', type: 'biogas', loc: { lat: 18.552, lng: 73.885 } },
  };
  s.cityName = CITY.name;
  return s;
}
