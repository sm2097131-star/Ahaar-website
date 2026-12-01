// In-browser stand-in for the Node server. When the site is served as plain static files (for example on Vercel) there is
// no /api, so net.js loads this module instead: the same engine, the same role-scoped snapshots and the same route shapes,
// with the state and the accounts kept in this browser's localStorage. Nothing leaves the device and nothing is shared
// between visitors. Run `npm start` (or deploy server/ to a Node host) for the real multi-user backend.
import { createSeed } from './seed.js';
import { step, humanSeen, isHuman, runScenario, SCENARIOS } from './sim.js';
import { request as engine } from './api.js';
import { buildSnapshot, scrub } from './scope.js';
import { verifyChain } from './engine/audit.js';
import { ApiError, AS } from './engine/statemachine.js';
import * as Acc from './engine/accounts.js';
import { hubSetStatus } from './engine/workflow.js';
import { sha256, MIN } from './util.js';
import { BRAND, CITY } from './config.js';
import { checkPassword } from './passwords.js';

const KEY = 'ahaar.local.v1';
const SESSION_KEY = 'ahaar.local.session';
const DEMO_PASSWORD = 'demo1234';
const DEMO_DOMAIN = 'demo.ahaar.test';
const COLLECTION = { donor: 'donors', courier: 'couriers', hub: 'hubs' };
const READ_ONLY_POSTS = /^\/(donor\/listings\/preview|ops\/audit\/verify)$/;

class HttpErr extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// ---------- storage ----------
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

let state = null;
let users = [];
let nextUserId = 1;
let rev = 1;
let dirty = false;
let lastSave = 0;
let lastTick = Date.now();
let fp = '';
let chainCache = { key: '', value: null };
let timer = null;

const rt = {
  get state() { return state; },
  mode: 'demo',
  chain() {
    const a = state.audit;
    const key = `${a.length}:${a.length ? a[a.length - 1].hash : ''}:${state.env.tamper ? 't' : ''}`;
    if (chainCache.key !== key) chainCache = { key, value: verifyChain(a) };
    return chainCache.value;
  },
};
const bump = () => { rev += 1; dirty = true; };

function save() {
  const body = () => JSON.stringify({ state, users, nextUserId, rev });
  if (!store.set(KEY, body())) {
    for (const p of Object.values(state.photos)) p.thumb = null; // free space and retry
    store.set(KEY, body());
  }
  dirty = false;
  lastSave = Date.now();
}

function seedAccounts() {
  const mk = (role, ent) => {
    if (users.some((u) => u.role === role && u.actorId === ent.id)) return;
    users.push({ id: nextUserId++, email: `${ent.id.replace('_', '.')}@${DEMO_DOMAIN}`, name: ent.name, role, actorId: ent.id, demo: true, disabled: false, createdAt: Date.now(), lastLoginAt: null });
  };
  for (const d of Object.values(state.donors)) mk('donor', d);
  for (const c of Object.values(state.couriers)) if (!c.virtual && c.class !== 'aggregator') mk('courier', c);
  for (const h of Object.values(state.hubs)) mk('hub', h);
  mk('ops', { id: 'ops', name: 'Ops console (demo)' });
  // an account whose person/hub no longer exists cannot sign in
  for (const u of users) if (u.role !== 'ops' && !state[COLLECTION[u.role]]?.[u.actorId]) u.disabled = true;
}

export function flush() { if (dirty) save(); }

export async function initLocal({ tick = true } = {}) {
  let saved = null;
  try { saved = JSON.parse(store.get(KEY) || 'null'); } catch { /* start fresh */ }
  if (saved?.state?.meta?.version === 1 && saved.state.meta.mode !== 'live') {
    state = saved.state;
    users = saved.users || [];
    nextUserId = saved.nextUserId || users.length + 1;
    rev = (saved.rev || 0) + 1;
  } else {
    state = createSeed();
    users = [];
    nextUserId = 1;
  }
  seedAccounts();
  save();
  lastTick = Date.now();
  if (tick && !timer) {
    timer = setInterval(runTick, 1000);
    if (typeof addEventListener === 'function') addEventListener('pagehide', flush);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  }
}

export function runTick() {
  const now = Date.now();
  const dt = Math.min(Math.max(now - lastTick, 0), 5000);
  lastTick = now;
  if (state.clock.running) { step(state, dt * state.clock.speed); dirty = true; }
  let moved = 0;
  for (const c of Object.values(state.couriers)) if (c.currentAssignmentId) moved += c.loc.lat * 1e5 + c.loc.lng * 1e5;
  const f = `${state.audit.length}|${state.notices.length}|${Object.keys(state.assignments).length}|${state.tickets.length}|${Math.round(moved)}`;
  if (f !== fp) { fp = f; rev += 1; dirty = true; }
  if (dirty && now - lastSave >= 3000) save();
}

// ---------- accounts ----------
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actorId, demo: !!u.demo });
const randomSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const normEmail = (e) => {
  const v = String(e ?? '').trim().toLowerCase();
  return v.length <= 254 && /^[^\s@]{1,64}@[^\s@]{1,255}$/.test(v) && v.includes('.', v.indexOf('@')) ? v : null;
};
const hashPw = (salt, pw) => sha256(`${salt}:${pw}`);
const passwordOk = (u, pw) => (u.demo ? pw === DEMO_PASSWORD : u.pw === hashPw(u.salt, pw));

function currentUser() {
  const id = Number(store.get(SESSION_KEY));
  const u = users.find((x) => x.id === id);
  if (!u || u.disabled) return null;
  if (u.role !== 'ops' && !state[COLLECTION[u.role]]?.[u.actorId]) return null;
  return u;
}
function signIn(u, status = 200) {
  store.set(SESSION_KEY, String(u.id));
  u.lastLoginAt = Date.now();
  dirty = true;
  return { ok: true, status, user: publicUser(u) };
}

function touchHuman(user) {
  if (user.role !== 'courier' && user.role !== 'hub') return;
  const key = `${user.role}:${user.actorId}`;
  const was = humanSeen[key] || 0;
  humanSeen[key] = Date.now();
  if (Date.now() - was > 60000 && state.clock.running && state.clock.speed > 1) { state.clock.speed = 1; bump(); }
}

function resetDemo() {
  const old = state;
  const fresh = createSeed();
  for (const kind of ['donors', 'hubs', 'couriers']) {
    for (const [id, e] of Object.entries(old[kind])) {
      if (fresh[kind][id] || e.virtual) continue;
      if (kind === 'couriers') Object.assign(e, { currentAssignmentId: null, status: 'offline' });
      if (kind === 'hubs') e.capacity.used = 0;
      fresh[kind][id] = e;
    }
  }
  fresh.meta.seq = Math.max(fresh.meta.seq, old.meta.seq);
  state = fresh;
  for (const k of Object.keys(humanSeen)) delete humanSeen[k];
  chainCache = { key: '', value: null };
  bump();
  save();
}

// ---------- request handling (same JSON shapes as the server) ----------
export async function handle(method, fullPath, body = {}) {
  try {
    return await route(method, fullPath, body || {});
  } catch (e) {
    if (e instanceof HttpErr) return { ok: false, status: e.status, error: { code: e.code, message: e.message, ...(e.extra || {}) } };
    console.error(e);
    return { ok: false, status: 500, error: { code: 'INTERNAL', message: 'Something went wrong in the in-browser backend.' } };
  }
}

async function route(method, fullPath, body) {
  const url = new URL(fullPath, 'http://local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const user = currentUser();
  const need = () => { if (!user) throw new HttpErr(401, 'AUTH_REQUIRED', 'Sign in to continue.'); return user; };
  const role = (...r) => { need(); if (!r.includes(user.role)) throw new HttpErr(403, 'FORBIDDEN', 'Your account cannot do that.'); };
  const ok = (extra = {}) => ({ ok: true, status: 200, ...extra });
  const withSnapshot = (extra = {}) => ok({ rev, snapshot: buildSnapshot(rt, user, { demo: true }), ...extra });
  const is = (m, p) => method === m && path === p;

  // --- public ---
  if (is('GET', '/stats')) {
    const s = state;
    return ok({ meals: s.stats.mealsTotal, kg: Math.round(s.stats.kgTotal), rescues: s.stats.rescues, donors: Object.keys(s.donors).length, couriers: Object.values(s.couriers).filter((c) => !c.virtual && c.class !== 'aggregator' && c.trainingDone).length, hubs: Object.values(s.hubs).filter((h) => h.registration.verified).length });
  }
  if (is('GET', '/health')) return ok({ mode: 'demo', local: true });
  if (is('GET', '/config')) {
    return ok({
      mode: 'demo', local: true, brand: BRAND, city: CITY, openRegistration: true, demoPassword: DEMO_PASSWORD, operatorName: null, contactEmail: null, legalReviewed: false, photoKeepDays: 90,
      demoAccounts: users.filter((u) => u.demo && !u.disabled).map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actorId })),
      scenarios: SCENARIOS.map(({ id, title, blurb }) => ({ id, title, blurb })),
    });
  }
  if (is('GET', '/me')) return ok({ user: user ? publicUser(user) : null });

  // --- auth ---
  if (is('POST', '/auth/login')) {
    const email = normEmail(body.email);
    const u = email && users.find((x) => x.email === email);
    if (!u || u.disabled || !passwordOk(u, String(body.password ?? ''))) throw new HttpErr(401, 'BAD_CREDENTIALS', 'Wrong email or password.');
    return signIn(u);
  }
  if (is('POST', '/auth/demo')) {
    const u = users.find((x) => x.email === normEmail(body.email));
    if (!u || !u.demo || u.disabled) throw new HttpErr(404, 'NOT_A_DEMO_ACCOUNT', 'That is not a demo account.');
    return signIn(u);
  }
  if (is('POST', '/auth/register')) {
    const role = body.role;
    if (!['donor', 'courier', 'hub'].includes(role)) throw new HttpErr(400, 'BAD_ROLE', 'Choose donor, courier or hub.');
    const email = normEmail(body.email);
    if (!email) throw new HttpErr(400, 'BAD_EMAIL', 'Enter a valid email address.');
    const pwErr = checkPassword(body.password, { email, name: body.name });
    if (pwErr) throw new HttpErr(400, 'BAD_PASSWORD', pwErr);
    if (users.some((x) => x.email === email)) throw new HttpErr(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.');
    let ent;
    try {
      ent = role === 'donor' ? Acc.createDonor(state, body, randomSecret(), CITY.center) : role === 'courier' ? Acc.createCourier(state, body, CITY.center) : Acc.createHub(state, body, randomSecret(), CITY.center);
    } catch (e) {
      if (e instanceof ApiError) throw new HttpErr(e.status, e.code, e.message, e.extra);
      throw e;
    }
    const salt = randomSecret();
    const u = { id: nextUserId++, email, name: ent.name, role, actorId: ent.id, demo: false, disabled: false, createdAt: Date.now(), lastLoginAt: null, salt, pw: hashPw(salt, body.password) };
    users.push(u);
    bump();
    signIn(u, 201);
    flush(); // a new account must survive an immediate reload
    return { ok: true, status: 201, user: publicUser(u) };
  }
  if (is('POST', '/auth/logout')) {
    store.del(SESSION_KEY);
    return ok();
  }
  if (is('POST', '/auth/password')) {
    need();
    if (user.demo) throw new HttpErr(403, 'DEMO_ACCOUNT', 'Demo accounts keep their published password.');
    if (!passwordOk(user, String(body.current ?? ''))) throw new HttpErr(401, 'BAD_CREDENTIALS', 'Current password is wrong.');
    const err = checkPassword(body.next, { email: user.email, name: user.name });
    if (err) throw new HttpErr(400, 'BAD_PASSWORD', err);
    user.salt = randomSecret();
    user.pw = hashPw(user.salt, body.next);
    dirty = true;
    flush();
    return ok();
  }

  // --- state ---
  if (is('GET', '/state')) {
    need();
    touchHuman(user);
    if (Number(url.searchParams.get('rev')) === rev) return ok({ unchanged: true, rev, clock: { ...state.clock }, serverTime: Date.now() });
    const al = url.searchParams.get('al') || null;
    return ok({ rev, snapshot: buildSnapshot(rt, user, { demo: true, auditListing: user.role === 'ops' ? al : null }) });
  }

  if (is('POST', '/courier/location')) {
    role('courier');
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpErr(400, 'BAD_LOCATION', 'Invalid coordinates.');
    touchHuman(user);
    const cr = state.couriers[user.actorId];
    cr.loc = { lat, lng };
    cr.gpsAt = Date.now();
    const a = state.assignments[cr.currentAssignmentId];
    if (a?.state === AS.EN_ROUTE) engine(state, { role: 'courier', id: cr.id }, `POST /courier/assignments/${a.id}/arrive`, {}, state.clock.now);
    bump();
    return ok();
  }

  // --- simulation controls (always available here: this copy is a demo) ---
  if (method === 'POST' && path.startsWith('/sim/')) {
    need();
    const s = state;
    if (path === '/sim/clock') {
      if (typeof body.running === 'boolean') s.clock.running = body.running;
      if (body.speed !== undefined) {
        const v = Number(body.speed);
        if (![1, 5, 10, 60, 300].includes(v)) throw new HttpErr(400, 'BAD_SPEED', 'Speed must be 1, 5, 10, 60 or 300.');
        s.clock.speed = v;
      }
      bump();
      return withSnapshot();
    }
    if (path === '/sim/step') {
      const m = Number(body.minutes);
      if (!(m >= 1 && m <= 240)) throw new HttpErr(400, 'BAD_MINUTES', 'Minutes must be between 1 and 240.');
      step(s, m * MIN);
      bump();
      return withSnapshot();
    }
    if (path === '/sim/env') {
      if (body.ambientC !== undefined) {
        const t = Number(body.ambientC);
        if (!Number.isFinite(t) || t < -5 || t > 50) throw new HttpErr(400, 'BAD_TEMP', 'Ambient temperature must be between -5 and 50 C.');
        s.env.ambientC = t;
      }
      if (body.autopilot && typeof body.autopilot === 'object') for (const k of ['couriers', 'hubs']) if (typeof body.autopilot[k] === 'boolean') s.env.autopilot[k] = body.autopilot[k];
      if (typeof body.thermometerFails === 'boolean') s.env.faults.thermometerFails = body.thermometerFails;
      if (body.ignoreCourier && typeof body.ignoreCourier === 'object' && s.couriers[body.ignoreCourier.id]) {
        const list = s.env.faults.ignoreCouriers;
        const i = list.indexOf(body.ignoreCourier.id);
        if (body.ignoreCourier.on && i < 0) list.push(body.ignoreCourier.id);
        if (!body.ignoreCourier.on && i >= 0) list.splice(i, 1);
      }
      bump();
      return withSnapshot();
    }
    if (path === '/sim/scenario') {
      const r = runScenario(s, String(body.id));
      if (!r) throw new HttpErr(404, 'NO_SCENARIO', 'Unknown scenario.');
      if (Object.values(s.couriers).some((x) => isHuman('courier', x.id)) || Object.values(s.hubs).some((x) => isHuman('hub', x.id))) s.clock.speed = 1;
      bump();
      return withSnapshot({ scenario: { id: r.scenario.id, title: r.scenario.title }, result: r.result.error ? { error: r.result.error } : { ok: true } });
    }
    if (path === '/sim/reset') { role('ops'); resetDemo(); return withSnapshot(); }
    if (path === '/sim/tamper') {
      role('ops');
      if (s.env.tamper) throw new HttpErr(409, 'ALREADY_TAMPERED', 'An entry is already tampered. Undo it first.');
      const i = s.audit.findIndex((e) => e.type === 'SAFETY_GATE_STEP' && e.data.tempC != null);
      const idx = i >= 0 ? i : Math.floor(s.audit.length / 2);
      if (!s.audit[idx]) throw new HttpErr(409, 'NOTHING_TO_TAMPER', 'The audit log is empty. Run a scenario first.');
      s.env.tamper = { idx, seq: s.audit[idx].seq, original: JSON.stringify(s.audit[idx].data) };
      s.audit[idx].data = { ...s.audit[idx].data, tempC: 61 };
      if (s.audit[idx].data.tempC === JSON.parse(s.env.tamper.original).tempC) s.audit[idx].data.tampered = true;
      chainCache = { key: '', value: null };
      bump();
      return withSnapshot();
    }
    if (path === '/sim/untamper') {
      role('ops');
      const t = s.env.tamper;
      if (t) { s.audit[t.idx].data = JSON.parse(t.original); delete s.env.tamper; }
      chainCache = { key: '', value: null };
      bump();
      return withSnapshot();
    }
    throw new HttpErr(404, 'NO_ROUTE', `No route ${method} ${path}`);
  }

  // --- accounts admin (ops) ---
  if (is('GET', '/admin/users')) {
    role('ops');
    return ok({ users: users.map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actorId, demo: !!u.demo, disabled: !!u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt })) });
  }
  const dis = path.match(/^\/admin\/users\/(\d+)\/disabled$/);
  if (method === 'POST' && dis) {
    role('ops');
    const u = users.find((x) => x.id === Number(dis[1]));
    if (!u) throw new HttpErr(404, 'NOT_FOUND', 'User not found.');
    if (u.id === user.id) throw new HttpErr(400, 'SELF', 'You cannot disable your own account.');
    u.disabled = !!body.disabled;
    if (u.disabled && u.role === 'hub' && state.hubs[u.actorId]) hubSetStatus(state, u.actorId, 'closed', state.clock.now);
    if (u.disabled && u.role === 'courier' && state.couriers[u.actorId] && !state.couriers[u.actorId].currentAssignmentId) state.couriers[u.actorId].status = 'offline';
    bump();
    return ok();
  }

  // --- engine routes ---
  need();
  touchHuman(user);
  const input = method === 'GET' ? Object.fromEntries(url.searchParams) : body;
  let res;
  try {
    res = engine(state, { role: user.role, id: user.actorId }, `${method} ${path}`, input, state.clock.now);
  } catch (e) {
    bump();
    console.error(`[engine] ${method} ${path} crashed:`, e);
    throw new HttpErr(500, 'INTERNAL', 'Something went wrong. The error was logged to the console.');
  }
  const out = { ok: !res.error, status: res.status, rev };
  if (res.error) out.error = res.error; else out.data = scrub(res.data);
  if (method !== 'GET' && !READ_ONLY_POSTS.test(path)) {
    const m = path.match(/^\/hub\/deliveries\/([^/]+)\/otp$/);
    if (m && res.data?.otp) (state.bots[m[1]] ||= {}).heardOtp = res.data.otp; // demo shortcut: the hub "tells" the bot courier
    bump();
    out.rev = rev;
    out.snapshot = buildSnapshot(rt, user, { demo: true });
  }
  return out;
}
