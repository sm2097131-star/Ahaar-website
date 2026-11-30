// HTTP API: authentication, scoped state snapshots, the engine's role-based routes, simulation controls (demo mode),
// and the static front end. Everything is JSON under /api.
import { createServer } from 'node:http';
import { join } from 'node:path';
import { HttpError, sendJson, readJson, checkMutationOrigin, serveStatic, SECURITY_HEADERS } from './http.js';
import {
  hashPassword, verifyPassword, burnTime, checkPassword, normEmail, sha256hex, newToken, randomSecret,
  parseCookies, sessionCookie, clearCookie, COOKIE, RateLimiter,
} from './auth.js';
import { Store } from './db.js';
import { Runtime } from './runtime.js';
import { buildSnapshot } from './scope.js';
import { request as engine } from '../js/api.js';
import { ApiError, AS } from '../js/engine/statemachine.js';
import * as Acc from '../js/engine/accounts.js';
import { hubSetStatus } from '../js/engine/workflow.js';
import { SCENARIOS, runScenario, humanSeen, isHuman } from '../js/sim.js';
import { MIN } from '../js/util.js';
import { BRAND, CITY } from '../js/config.js';

class Reply {
  constructor(status, body, headers) { this.status = status; this.body = body; this.headers = headers; }
}
const COLLECTION = { donor: 'donors', courier: 'couriers', hub: 'hubs' };
// POST routes that only compute (dry-run triage, chain verification): no revision bump, no snapshot.
const READ_ONLY_POSTS = /^\/(donor\/listings\/preview|ops\/audit\/verify)$/;
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actorId, demo: !!u.demo });

// Never let engine objects leak server-only material into an API response.
function scrub(data) {
  return JSON.parse(JSON.stringify(data ?? null, (k, v) => {
    if (k === 'secret' || k === 'otpCommit') return undefined;
    if (k === 'hubOtp' && v && typeof v === 'object' && 'hash' in v) return { issuedAt: v.issuedAt, attempts: v.attempts };
    return v;
  }));
}

export function createApp({ cfg, store, rt, log = console }) {
  const limiter = new RateLimiter();
  const demo = cfg.mode === 'demo';
  const routes = [];
  const ttlMs = cfg.sessionDays * 24 * 3600 * 1000;

  const route = (method, path, opts, handler) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, opts, handler });
  };

  // ---------- helpers ----------
  const clientIp = (req) => (cfg.trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';

  async function sessionUser(req) {
    const tok = parseCookies(req.headers.cookie)[COOKIE];
    if (!tok) return null;
    const hash = sha256hex(tok);
    const sess = store.sessionByHash(hash);
    if (!sess) return null;
    const now = Date.now();
    if (sess.expires_at < now) { store.deleteSession(hash); return null; }
    const u = store.userById(sess.user_id);
    if (!u || u.disabled) return null;
    if (u.role !== 'ops' && !rt.state[COLLECTION[u.role]]?.[u.actor_id]) return null;
    if (now - sess.last_seen_at > 10 * MIN) store.slideSession(hash, now + ttlMs);
    return { id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id, demo: !!u.demo, tokenHash: hash };
  }

  async function startSession(req, u, extra = {}) {
    const token = newToken();
    store.createSession(sha256hex(token), u.id, ttlMs, clientIp(req), req.headers['user-agent']);
    store.touchLogin(u.id);
    return new Reply(200, { ok: true, user: publicUser({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id, demo: u.demo }), ...extra }, { 'Set-Cookie': sessionCookie(token, Math.floor(ttlMs / 1000), cfg.secureCookies) });
  }

  // Couriers and hubs that are actively using the app are driven by the person, not by the simulator's autopilot.
  function touchHuman(user) {
    if (user.role !== 'courier' && user.role !== 'hub') return;
    const key = `${user.role}:${user.actorId}`;
    const was = humanSeen[key] || 0;
    humanSeen[key] = Date.now();
    const s = rt.state;
    if (demo && Date.now() - was > 60000 && s.clock.running && s.clock.speed > 1) { s.clock.speed = 1; rt.bump(); }
  }

  const snapshot = (user, opts = {}) => buildSnapshot(rt, user, { demo, ...opts });
  const withSnapshot = (user, extra = {}) => ({ ok: true, rev: rt.rev, snapshot: snapshot(user), ...extra });
  const demoOnly = () => { if (!demo) throw new HttpError(404, 'DEMO_ONLY', 'Simulation controls exist only in demo mode.'); };

  // ---------- public ----------
  route('GET', '/health', { auth: false }, () => ({ ok: true, mode: cfg.mode, rev: rt.rev, listings: Object.keys(rt.state.listings).length }));

  route('GET', '/config', { auth: false }, () => ({
    ok: true, mode: cfg.mode, brand: BRAND, city: CITY, openRegistration: cfg.openRegistration,
    demoPassword: demo ? cfg.demoPassword : undefined,
    demoAccounts: demo ? store.demoUsers().map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id })) : [],
    scenarios: demo ? SCENARIOS.map(({ id, title, blurb }) => ({ id, title, blurb })) : [],
  }));

  route('GET', '/me', { auth: false }, async (c) => ({ ok: true, user: c.user ? publicUser(c.user) : null }));

  // ---------- auth ----------
  route('POST', '/auth/login', { auth: false }, async (c) => {
    const email = normEmail(c.body.email);
    const pw = String(c.body.password ?? '');
    const ekey = 'login-email:' + email;
    if (!limiter.take('login-ip:' + c.ip, 30, 10 * MIN) || (email && !limiter.take(ekey, 8, 10 * MIN))) {
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many sign-in attempts. Wait a few minutes and try again.');
    }
    const u = email ? store.userByEmail(email) : null;
    if (!u || u.disabled) { await burnTime(pw); throw new HttpError(401, 'BAD_CREDENTIALS', 'Wrong email or password.'); }
    if (!(await verifyPassword(pw, u.password_hash))) throw new HttpError(401, 'BAD_CREDENTIALS', 'Wrong email or password.');
    limiter.reset(ekey);
    if (c.user) store.deleteSession(c.user.tokenHash);
    return startSession(c.req, u);
  });

  // One-click sign-in as a seeded demo persona (demo mode only; those accounts are fictional).
  route('POST', '/auth/demo', { auth: false }, async (c) => {
    demoOnly();
    const u = store.userByEmail(normEmail(c.body.email) || '');
    if (!u || !u.demo || u.disabled) throw new HttpError(404, 'NOT_A_DEMO_ACCOUNT', 'That is not a demo account.');
    if (c.user) store.deleteSession(c.user.tokenHash);
    return startSession(c.req, u);
  });

  route('POST', '/auth/register', { auth: false }, async (c) => {
    if (!cfg.openRegistration) throw new HttpError(403, 'REGISTRATION_CLOSED', 'Registration is closed. Ask the operator for an account.');
    if (!limiter.take('register-ip:' + c.ip, 12, 60 * MIN)) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many sign-ups from this address. Try again later.');
    const b = c.body;
    const role = b.role;
    if (!['donor', 'courier', 'hub'].includes(role)) throw new HttpError(400, 'BAD_ROLE', 'Choose donor, courier or hub.');
    const email = normEmail(b.email);
    if (!email) throw new HttpError(400, 'BAD_EMAIL', 'Enter a valid email address.');
    const pwErr = checkPassword(b.password);
    if (pwErr) throw new HttpError(400, 'BAD_PASSWORD', pwErr);
    if (store.userByEmail(email)) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.');
    const passwordHash = await hashPassword(b.password);
    if (store.userByEmail(email)) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.'); // re-check after the await
    const s = rt.state;
    let ent;
    try {
      ent = role === 'donor' ? Acc.createDonor(s, b, randomSecret(), CITY.center) : role === 'courier' ? Acc.createCourier(s, b, CITY.center) : Acc.createHub(s, b, randomSecret(), CITY.center);
    } catch (e) {
      if (e instanceof ApiError) throw new HttpError(e.status, e.code, e.message, e.extra);
      throw e;
    }
    let u;
    try {
      u = store.createUser({ email, name: ent.name, passwordHash, role, actorId: ent.id });
    } catch (e) {
      delete s[COLLECTION[role]][ent.id];
      throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.');
    }
    rt.bump();
    const reply = await startSession(c.req, u);
    reply.status = 201;
    return reply;
  });

  route('POST', '/auth/logout', { auth: false }, (c) => {
    if (c.user) store.deleteSession(c.user.tokenHash);
    return new Reply(200, { ok: true }, { 'Set-Cookie': clearCookie(cfg.secureCookies) });
  });

  route('POST', '/auth/password', { auth: true }, async (c) => {
    const u = store.userById(c.user.id);
    if (!limiter.take('pw-user:' + u.id, 10, 10 * MIN)) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again later.');
    if (!(await verifyPassword(String(c.body.current ?? ''), u.password_hash))) throw new HttpError(401, 'BAD_CREDENTIALS', 'Current password is wrong.');
    const err = checkPassword(c.body.next);
    if (err) throw new HttpError(400, 'BAD_PASSWORD', err);
    if (u.demo) throw new HttpError(403, 'DEMO_ACCOUNT', 'Demo accounts keep their published password.');
    store.setPassword(u.id, await hashPassword(c.body.next));
    store.deleteUserSessions(u.id, c.user.tokenHash); // sign out every other device
    return { ok: true };
  });

  // ---------- state ----------
  route('GET', '/state', { auth: true }, (c) => {
    touchHuman(c.user);
    const since = Number(c.url.searchParams.get('rev'));
    if (since === rt.rev) return { ok: true, unchanged: true, rev: rt.rev, clock: { ...rt.state.clock }, serverTime: Date.now() };
    const al = c.url.searchParams.get('al') || null;
    return { ok: true, rev: rt.rev, snapshot: snapshot(c.user, { auditListing: c.user.role === 'ops' ? al : null }) };
  });

  // Phone GPS fix. While fresh (30 s) it replaces the simulated courier movement and drives geofence arrival.
  route('POST', '/courier/location', { roles: ['courier'] }, (c) => {
    const lat = Number(c.body.lat);
    const lng = Number(c.body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpError(400, 'BAD_LOCATION', 'Invalid coordinates.');
    if (!limiter.take('gps:' + c.user.actorId, 40, MIN)) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Location updates are too frequent.');
    touchHuman(c.user);
    const s = rt.state;
    const cr = s.couriers[c.user.actorId];
    cr.loc = { lat, lng };
    cr.gpsAt = Date.now();
    const a = s.assignments[cr.currentAssignmentId];
    if (a?.state === AS.EN_ROUTE) engine(s, { role: 'courier', id: cr.id }, `POST /courier/assignments/${a.id}/arrive`, {}, s.clock.now); // geofence error is expected until close enough
    rt.bump();
    return { ok: true };
  });

  // ---------- simulation controls (demo mode) ----------
  route('POST', '/sim/clock', { auth: true, demo: true }, (c) => {
    const s = rt.state;
    if (typeof c.body.running === 'boolean') s.clock.running = c.body.running;
    if (c.body.speed !== undefined) {
      const v = Number(c.body.speed);
      if (![1, 5, 10, 60, 300].includes(v)) throw new HttpError(400, 'BAD_SPEED', 'Speed must be 1, 5, 10, 60 or 300.');
      s.clock.speed = v;
    }
    rt.bump();
    return withSnapshot(c.user);
  });
  route('POST', '/sim/step', { auth: true, demo: true }, (c) => {
    const m = Number(c.body.minutes);
    if (!(m >= 1 && m <= 240)) throw new HttpError(400, 'BAD_MINUTES', 'Minutes must be between 1 and 240.');
    rt.stepBy(m * MIN);
    return withSnapshot(c.user);
  });
  route('POST', '/sim/env', { auth: true, demo: true }, (c) => {
    const s = rt.state;
    const b = c.body;
    if (b.ambientC !== undefined) {
      const t = Number(b.ambientC);
      if (!Number.isFinite(t) || t < -5 || t > 50) throw new HttpError(400, 'BAD_TEMP', 'Ambient temperature must be between -5 and 50 C.');
      s.env.ambientC = t;
    }
    if (b.autopilot && typeof b.autopilot === 'object') {
      for (const k of ['couriers', 'hubs']) if (typeof b.autopilot[k] === 'boolean') s.env.autopilot[k] = b.autopilot[k];
    }
    if (typeof b.thermometerFails === 'boolean') s.env.faults.thermometerFails = b.thermometerFails;
    if (b.ignoreCourier && typeof b.ignoreCourier === 'object' && s.couriers[b.ignoreCourier.id]) {
      const list = s.env.faults.ignoreCouriers;
      const i = list.indexOf(b.ignoreCourier.id);
      if (b.ignoreCourier.on && i < 0) list.push(b.ignoreCourier.id);
      if (!b.ignoreCourier.on && i >= 0) list.splice(i, 1);
    }
    rt.bump();
    return withSnapshot(c.user);
  });
  route('POST', '/sim/scenario', { auth: true, demo: true }, (c) => {
    const s = rt.state;
    const r = runScenario(s, String(c.body.id));
    if (!r) throw new HttpError(404, 'NO_SCENARIO', 'Unknown scenario.');
    // a person is driving a courier or hub right now: keep the clock at real time so they can keep up
    if (Object.values(s.couriers).some((x) => isHuman('courier', x.id)) || Object.values(s.hubs).some((x) => isHuman('hub', x.id))) s.clock.speed = 1;
    rt.bump();
    return withSnapshot(c.user, { scenario: { id: r.scenario.id, title: r.scenario.title }, result: r.result.error ? { error: r.result.error } : { ok: true } });
  });
  route('POST', '/sim/reset', { roles: ['ops'], demo: true }, (c) => {
    rt.resetDemo();
    return withSnapshot(c.user);
  });
  route('POST', '/sim/tamper', { roles: ['ops'], demo: true }, (c) => {
    const s = rt.state;
    rt.mirror(); // make sure the untouched entries are in the append-only table before one is edited in memory
    if (s.env.tamper) throw new HttpError(409, 'ALREADY_TAMPERED', 'An entry is already tampered. Undo it first.');
    const i = s.audit.findIndex((e) => e.type === 'SAFETY_GATE_STEP' && e.data.tempC != null);
    const idx = i >= 0 ? i : Math.floor(s.audit.length / 2);
    if (!s.audit[idx]) throw new HttpError(409, 'NOTHING_TO_TAMPER', 'The audit log is empty. Run a scenario first.');
    s.env.tamper = { idx, seq: s.audit[idx].seq, original: JSON.stringify(s.audit[idx].data) };
    s.audit[idx].data = { ...s.audit[idx].data, tempC: 61 };
    if (s.audit[idx].data.tempC === JSON.parse(s.env.tamper.original).tempC) s.audit[idx].data.tampered = true;
    rt.invalidateChain();
    rt.bump();
    return withSnapshot(c.user);
  });
  route('POST', '/sim/untamper', { roles: ['ops'], demo: true }, (c) => {
    const s = rt.state;
    const t = s.env.tamper;
    if (t) { s.audit[t.idx].data = JSON.parse(t.original); delete s.env.tamper; }
    rt.invalidateChain();
    rt.bump();
    return withSnapshot(c.user);
  });

  // ---------- accounts admin (ops) ----------
  route('GET', '/admin/users', { roles: ['ops'] }, () => ({
    ok: true,
    users: store.listUsers().map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id, demo: !!u.demo, disabled: !!u.disabled, createdAt: u.created_at, lastLoginAt: u.last_login_at })),
  }));
  route('POST', '/admin/users/:id/disabled', { roles: ['ops'] }, (c) => {
    const u = store.userById(Number(c.params.id));
    if (!u) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
    if (u.id === c.user.id) throw new HttpError(400, 'SELF', 'You cannot disable your own account.');
    const off = !!c.body.disabled;
    store.setDisabled(u.id, off);
    const s = rt.state;
    if (off && u.role === 'hub' && s.hubs[u.actor_id]) hubSetStatus(s, u.actor_id, 'closed', s.clock.now);
    if (off && u.role === 'courier' && s.couriers[u.actor_id] && !s.couriers[u.actor_id].currentAssignmentId) s.couriers[u.actor_id].status = 'offline';
    rt.bump();
    return { ok: true };
  });

  // ---------- engine routes (role + ownership checks live in js/api.js) ----------
  function engineRoute(c, path) {
    touchHuman(c.user);
    const spec = `${c.method} ${path}`;
    const s = rt.state;
    const ctx = { role: c.user.role, id: c.user.actorId };
    const input = c.method === 'GET' ? Object.fromEntries(c.url.searchParams) : c.body;
    let res;
    try {
      res = engine(s, ctx, spec, input, s.clock.now);
    } catch (e) {
      rt.bump(); // the engine may have changed state before failing
      log.error?.(`[engine] ${spec} crashed:`, e);
      throw new HttpError(500, 'INTERNAL', 'Something went wrong on the server. The error was logged.');
    }
    const out = { ok: !res.error, status: res.status, rev: rt.rev };
    if (res.error) out.error = res.error; else out.data = scrub(res.data);
    if (c.method !== 'GET' && !READ_ONLY_POSTS.test(path)) {
      // demo shortcut: a human hub manager "tells" the (bot) courier the receipt OTP
      const m = demo && path.match(/^\/hub\/deliveries\/([^/]+)\/otp$/);
      if (m && res.data?.otp) (s.bots[m[1]] ||= {}).heardOtp = res.data.otp;
      rt.bump();
      out.rev = rt.rev;
      out.snapshot = snapshot(c.user);
    }
    return new Reply(res.status, out);
  }

  // ---------- dispatch ----------
  async function api(req, res, url) {
    const ip = clientIp(req);
    if (!limiter.take('api:' + ip, 2400, MIN)) throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Slow down.');
    const method = req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') throw new HttpError(405, 'METHOD', 'Method not allowed.');
    if (method === 'POST') checkMutationOrigin(req);
    const body = method === 'POST' ? await readJson(req, cfg.bodyLimitBytes) : {};
    const user = await sessionUser(req);
    const path = url.pathname.slice(4).replace(/\/+$/, '') || '/';
    const c = { req, res, url, method: method === 'HEAD' ? 'GET' : method, body, user, ip, params: {} };

    for (const r of routes) {
      if (r.method !== c.method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      c.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const o = r.opts;
      if (o.demo) demoOnly();
      if (o.auth !== false && !c.user) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
      if (o.roles && !o.roles.includes(c.user.role)) throw new HttpError(403, 'FORBIDDEN', 'Your account cannot do that.');
      const out = await r.handler(c);
      return out instanceof Reply ? out : new Reply(200, out);
    }
    if (!c.user) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
    return engineRoute(c, path);
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD', 'Method not allowed.');
        return await serveStatic(req, res, cfg.root, url.pathname);
      }
      const reply = await api(req, res, url);
      sendJson(req, res, reply.status, reply.body, reply.headers);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) {
        const headers = e.status === 429 ? { 'Retry-After': '60' } : undefined;
        return sendJson(req, res, e.status, { ok: false, status: e.status, error: { code: e.code, message: e.message, ...(e.extra || {}) } }, headers);
      }
      log.error?.('[http] unhandled:', e);
      sendJson(req, res, 500, { ok: false, status: 500, error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } });
    }
  }

  return { handle, limiter };
}

// ---------- accounts that exist from the start ----------
export async function ensureAccounts({ cfg, store, rt, log = console }) {
  const s = rt.state;
  if (cfg.mode === 'demo') {
    const hash = await hashPassword(cfg.demoPassword);
    const mk = (role, ent) => {
      if (store.userByActor(role, ent.id)) return;
      store.createUser({ email: `${ent.id.replace('_', '.')}@${cfg.demoDomain}`, name: ent.name, passwordHash: hash, role, actorId: ent.id, demo: 1 });
    };
    for (const d of Object.values(s.donors)) mk('donor', d);
    for (const c of Object.values(s.couriers)) if (!c.virtual && c.class !== 'aggregator') mk('courier', c);
    for (const h of Object.values(s.hubs)) mk('hub', h);
    if (!store.userByActor('ops', 'ops')) store.createUser({ email: `ops@${cfg.demoDomain}`, name: 'Ops console (demo)', passwordHash: hash, role: 'ops', actorId: 'ops', demo: 1 });
  } else if (!store.countUsers('ops')) {
    const generated = !cfg.adminPassword;
    const pw = cfg.adminPassword || randomSecret().slice(0, 16);
    store.createUser({ email: cfg.adminEmail, name: 'Operations', passwordHash: await hashPassword(pw), role: 'ops', actorId: 'ops' });
    log.info?.(`[admin] created ops account ${cfg.adminEmail}${generated ? ` with password ${pw}  (shown once: sign in and change it)` : ''}`);
  }
  // an account whose person/hub no longer exists in the state (e.g. after a reset) cannot sign in
  for (const u of store.listUsers()) {
    if (u.role !== 'ops' && !u.disabled && !s[COLLECTION[u.role]]?.[u.actor_id]) {
      store.setDisabled(u.id, true);
      log.warn?.(`[accounts] disabled orphan account ${u.email}`);
    }
  }
}

// ---------- boot ----------
export async function startServer(cfg, log = console) {
  const file = cfg.dbFile || join(cfg.dataDir, `ahaar-${cfg.mode}.db`);
  const store = new Store(file);
  const rt = new Runtime({ store, mode: cfg.mode, log });
  rt.init();
  await ensureAccounts({ cfg, store, rt, log });
  const app = createApp({ cfg, store, rt, log });

  const servers = [];
  const listen = (host) => new Promise((resolve, reject) => {
    const srv = createServer(app.handle);
    srv.once('error', reject);
    srv.listen(cfg.port, host, () => { srv.off('error', reject); servers.push(srv); resolve(srv); });
  });
  let first;
  if (cfg.host) first = await listen(cfg.host);
  else {
    first = await listen('127.0.0.1');
    try { await listen('::1'); } catch { /* no IPv6 loopback: IPv4 only */ }
  }
  const port = first.address().port;

  const tick = setInterval(() => { try { rt.tick(); } catch (e) { log.error?.('[tick] failed:', e); } }, cfg.tickMs);
  const purge = setInterval(() => { try { store.purgeExpiredSessions(); app.limiter.sweep(); } catch { /* ignore */ } }, 30 * MIN);
  tick.unref?.();
  purge.unref?.();

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(tick);
    clearInterval(purge);
    await Promise.all(servers.map((s) => new Promise((r) => { s.close(() => r()); s.closeAllConnections?.(); })));
    rt.persist(true);
    store.close();
  }
  return { cfg, store, rt, app, port, close, servers, SECURITY_HEADERS };
}
