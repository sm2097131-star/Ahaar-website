// HTTP API: authentication, scoped state snapshots, the engine's role-based routes, simulation controls (demo mode),
// and the static front end. Everything is JSON under /api.
import { createServer } from 'node:http';
import { randomBytes, createHash, createHmac } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { newTotpSecret, otpauthUri, verifyTotp, seal, unseal, loadAppKey, csrfToken, sameToken } from './crypto.js';
import { basename, join } from 'node:path';
import { HttpError, sendJson, readJson, checkMutationOrigin, serveStatic, SECURITY_HEADERS } from './http.js';
import {
  hashPassword, verifyPassword, needsRehash, burnTime, checkPassword, normEmail, sha256hex, newToken, randomSecret,
  parseCookies, sessionCookie, clearCookie, COOKIE, RateLimiter,
} from './auth.js';
import { Store } from './db.js';
import { Runtime } from './runtime.js';
import { Metrics, routeKey } from './metrics.js';
import { buildSnapshot, scrub } from '../js/scope.js';
import { request as engine } from '../js/api.js';
import { verifyChain } from '../js/engine/audit.js';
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
const publicStats = (s) => ({
  meals: s.stats.mealsTotal, kg: Math.round(s.stats.kgTotal), rescues: s.stats.rescues,
  donors: Object.keys(s.donors).length,
  couriers: Object.values(s.couriers).filter((c) => !c.virtual && c.class !== 'aggregator' && c.trainingDone).length,
  hubs: Object.values(s.hubs).filter((h) => h.registration.verified).length,
});
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actorId, demo: !!u.demo, totp: !!(u.totpEnabled ?? u.totp_enabled) });
const STREAM = Symbol('stream'); // a route that keeps the connection open and writes to it itself

// Problems with the way the server is being run (not errors): printed once at start.
export function configWarnings(cfg) {
  const out = [];
  const loopback = !cfg.host || ['127.0.0.1', '::1', 'localhost'].includes(cfg.host);
  if (!loopback && !cfg.secureCookies && !cfg.trustProxy) out.push('Listening on a public interface without HTTPS settings: set AHAAR_SECURE_COOKIES=1 (and AHAAR_TRUST_PROXY=1 behind a proxy) so session cookies carry the Secure flag.');
  if (!loopback && cfg.mode === 'demo') out.push('Demo mode on a public interface: the demo accounts and their published password are open to everyone who can reach this server.');
  if (cfg.mode === 'live' && !cfg.backupEveryMin) out.push('Live mode with scheduled backups switched off (AHAAR_BACKUP_EVERY_MIN=0): a damaged disk would lose everything.');
  if (cfg.mode === 'live' && !cfg.requireOps2fa) out.push('Two-step sign-in for ops is switched off (AHAAR_REQUIRE_OPS_2FA=0): one stolen password would let someone approve hubs and couriers.');
  if (cfg.mode === 'live' && !cfg.anchorUrl && !cfg.anchorDir && cfg.anchorEveryMin) out.push('Audit anchoring has no outside target (AHAAR_ANCHOR_URL or AHAAR_ANCHOR_DIR): the operator could rewrite history without anyone outside noticing.');
  if (cfg.mode === 'live' && !cfg.secretKey) out.push('AHAAR_SECRET_KEY is not set: two-step secrets are sealed with a key stored in the same database file.');
  if (cfg.trustProxy && loopback) out.push('AHAAR_TRUST_PROXY is on but the server listens on loopback only: check that a proxy really sits in front, or callers can choose their own IP address.');
  return out;
}

export function createApp({ cfg, store, rt, log = console, limiter = new RateLimiter() }) {
  const metrics = (rt.metrics ||= new Metrics());
  const appKey = loadAppKey(store, cfg.secretKey);
  const csrfFor = (tokenHash) => csrfToken(appKey, tokenHash);
  const streams = new Set(); // open GET /events connections
  const inflight = new Map(); // idempotency: requests being worked on right now
  const demo = cfg.mode === 'demo';
  const routes = [];
  const ttlMs = cfg.sessionDays * 24 * 3600 * 1000;

  const route = (method, path, opts, handler) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, opts, handler, key: `${method} ${path}` });
  };

  // ---------- helpers ----------
  // Behind N trusted proxies the client is the Nth entry from the right of X-Forwarded-For; entries further left are whatever the caller wrote.
  const clientIp = (req) => {
    const peer = req.socket.remoteAddress || 'unknown';
    if (!cfg.trustProxy) return peer;
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    return hops[hops.length - (cfg.proxyHops || 1)] || peer;
  };
  const isSecure = (req) => cfg.secureCookies || (cfg.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
  const tooMany = (message, ...keys) => {
    metrics.inc('rateLimited');
    return new HttpError(429, 'TOO_MANY_ATTEMPTS', message, { retryAfterSec: limiter.retryAfterMax(...keys) });
  };
  function backupNow(label = '') {
    const t0 = performance.now();
    rt.persist(true); // the copy must hold the current state, not the one from up to 5 s ago
    const r = store.backupTo(cfg.backupDir, { prefix: `ahaar-${cfg.mode}`, keep: cfg.backupKeep, label });
    metrics.time('backup', performance.now() - t0);
    metrics.gauge('lastBackupAt', Date.now());
    return r;
  }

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
    return { id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id, demo: !!u.demo, totpEnabled: !!u.totp_enabled, tokenHash: hash };
  }

  async function startSession(req, u, extra = {}) {
    const token = newToken();
    store.createSession(sha256hex(token), u.id, ttlMs, clientIp(req), req.headers['user-agent'], cfg.maxSessionsPerUser);
    store.touchLogin(u.id);
    return new Reply(200, { ok: true, user: publicUser({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id, demo: u.demo, totp_enabled: u.totp_enabled }), csrf: csrfFor(sha256hex(token)), ...extra }, { 'Set-Cookie': sessionCookie(token, Math.floor(ttlMs / 1000), isSecure(req)) });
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
  // Liveness + a database check, and nothing else: counts and revisions are for the signed-in ops account (/admin/metrics).
  route('GET', '/health', { auth: false }, () => {
    let ok = false;
    try { ok = store.ping(); } catch { /* reported below */ }
    return new Reply(ok ? 200 : 503, { ok, mode: cfg.mode, uptimeSec: Math.round(process.uptime()) });
  });

  route('GET', '/config', { auth: false }, () => ({
    ok: true, mode: cfg.mode, brand: BRAND, city: CITY, openRegistration: cfg.openRegistration,
    serverless: !!cfg.serverless, pollMs: cfg.serverless ? 5000 : 1000,
    operatorName: cfg.operatorName, contactEmail: cfg.contactEmail, legalReviewed: cfg.legalReviewed, photoKeepDays: cfg.photoKeepDays, ops2fa: cfg.requireOps2fa,
    demoPassword: demo ? cfg.demoPassword : undefined,
    demoAccounts: demo ? store.demoUsers().map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actorId: u.actor_id })) : [],
    scenarios: demo ? SCENARIOS.map(({ id, title, blurb }) => ({ id, title, blurb })) : [],
  }));

  // Totals only, no names or places: the front page shows them to anyone.
  route('GET', '/stats', { auth: false }, () => ({ ok: true, ...publicStats(rt.state) }));

  route('GET', '/me', { auth: false }, async (c) => ({ ok: true, user: c.user ? publicUser(c.user) : null, csrf: c.user ? csrfFor(c.user.tokenHash) : undefined }));

  // ---------- auth ----------
  route('POST', '/auth/login', { auth: false }, async (c) => {
    const email = normEmail(c.body.email);
    const pw = String(c.body.password ?? '');
    const ekey = 'login-email:' + email;
    const ikey = 'login-ip:' + c.ip;
    if (!limiter.take(ikey, 30, 10 * MIN) || (email && !limiter.take(ekey, 8, 10 * MIN))) {
      throw tooMany('Too many sign-in attempts. Wait a few minutes and try again.', ikey, ekey);
    }
    const u = email ? store.userByEmail(email) : null;
    if (!u || u.disabled) { await burnTime(pw); metrics.inc('loginFailures'); throw new HttpError(401, 'BAD_CREDENTIALS', 'Wrong email or password.'); }
    if (!(await verifyPassword(pw, u.password_hash))) { metrics.inc('loginFailures'); throw new HttpError(401, 'BAD_CREDENTIALS', 'Wrong email or password.'); }
    if (u.totp_enabled) {
      const code = String(c.body.code ?? '').replace(/\s/g, '');
      if (!code) throw new HttpError(401, 'TOTP_REQUIRED', 'Enter the 6-digit code from your authenticator app.');
      const step = verifyTotp(unseal(appKey, u.totp_secret), code, u.totp_step);
      if (step == null) { metrics.inc('totpFailures'); throw new HttpError(401, 'BAD_CODE', 'That code is wrong or has already been used. Wait for the next one.'); }
      store.markTotpStep(u.id, step);
    }
    limiter.reset(ekey);
    metrics.inc('loginSuccess');
    // Hashes made with weaker settings than today's are upgraded the moment the person proves they know the password.
    if (needsRehash(u.password_hash)) { store.setPassword(u.id, await hashPassword(pw)); metrics.inc('passwordsRehashed'); }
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
    if (!limiter.take('register-ip:' + c.ip, 12, 60 * MIN)) throw tooMany('Too many sign-ups from this address. Try again later.', 'register-ip:' + c.ip);
    const b = c.body;
    const role = b.role;
    if (!['donor', 'courier', 'hub'].includes(role)) throw new HttpError(400, 'BAD_ROLE', 'Choose donor, courier or hub.');
    const email = normEmail(b.email);
    if (!email) throw new HttpError(400, 'BAD_EMAIL', 'Enter a valid email address.');
    const pwErr = checkPassword(b.password, { email, name: b.name });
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
    metrics.inc('registrations');
    const reply = await startSession(c.req, u);
    reply.status = 201;
    return reply;
  });

  route('POST', '/auth/logout', { auth: false }, (c) => {
    if (c.user) store.deleteSession(c.user.tokenHash);
    return new Reply(200, { ok: true }, { 'Set-Cookie': clearCookie(isSecure(c.req)) });
  });

  route('POST', '/auth/password', { auth: true }, async (c) => {
    const u = store.userById(c.user.id);
    if (!limiter.take('pw-user:' + u.id, 10, 10 * MIN)) throw tooMany('Too many attempts. Try again later.', 'pw-user:' + u.id);
    if (!(await verifyPassword(String(c.body.current ?? ''), u.password_hash))) throw new HttpError(401, 'BAD_CREDENTIALS', 'Current password is wrong.');
    const err = checkPassword(c.body.next, { email: u.email, name: u.name });
    if (err) throw new HttpError(400, 'BAD_PASSWORD', err);
    if (c.body.next === c.body.current) throw new HttpError(400, 'BAD_PASSWORD', 'Choose a password different from the current one.');
    if (u.demo) throw new HttpError(403, 'DEMO_ACCOUNT', 'Demo accounts keep their published password.');
    store.setPassword(u.id, await hashPassword(c.body.next));
    store.deleteUserSessions(u.id, c.user.tokenHash); // sign out every other device
    return { ok: true };
  });

  // ---------- two-step sign-in (ops) ----------
  const notDemoUser = (u) => { if (u.demo) throw new HttpError(403, 'DEMO_ACCOUNT', 'Demo accounts do not use two-step sign-in.'); };
  route('POST', '/auth/totp/setup', { roles: ['ops'] }, (c) => {
    notDemoUser(c.user);
    const u = store.userById(c.user.id);
    if (u.totp_enabled) throw new HttpError(409, 'ALREADY_ON', 'Two-step sign-in is already on. Turn it off first to enrol a new phone.');
    const secret = newTotpSecret();
    store.setTotpPending(u.id, seal(appKey, secret));
    return { ok: true, secret, uri: otpauthUri(secret, u.email) };
  });
  route('POST', '/auth/totp/enable', { roles: ['ops'] }, (c) => {
    notDemoUser(c.user);
    if (!limiter.take('totp-user:' + c.user.id, 10, 10 * MIN)) throw tooMany('Too many attempts. Try again later.', 'totp-user:' + c.user.id);
    const u = store.userById(c.user.id);
    if (!u.totp_secret || u.totp_enabled) throw new HttpError(409, 'NO_SETUP', 'Start the set-up first.');
    const step = verifyTotp(unseal(appKey, u.totp_secret), String(c.body.code ?? '').replace(/\s/g, ''), 0);
    if (step == null) throw new HttpError(400, 'BAD_CODE', 'That code is wrong. Check the time on your phone and try the next code.');
    store.enableTotp(u.id, step);
    store.deleteUserSessions(u.id, c.user.tokenHash); // other devices sign in again with the code
    return { ok: true };
  });
  route('POST', '/auth/totp/disable', { roles: ['ops'] }, async (c) => {
    notDemoUser(c.user);
    if (!limiter.take('totp-user:' + c.user.id, 10, 10 * MIN)) throw tooMany('Too many attempts. Try again later.', 'totp-user:' + c.user.id);
    const u = store.userById(c.user.id);
    if (!u.totp_enabled) throw new HttpError(409, 'NOT_ON', 'Two-step sign-in is not on.');
    if (!(await verifyPassword(String(c.body.password ?? ''), u.password_hash))) throw new HttpError(401, 'BAD_CREDENTIALS', 'Wrong password.');
    if (verifyTotp(unseal(appKey, u.totp_secret), String(c.body.code ?? '').replace(/\s/g, ''), u.totp_step) == null) throw new HttpError(400, 'BAD_CODE', 'That code is wrong or already used.');
    store.clearTotp(u.id);
    return { ok: true };
  });

  // ---------- audit anchoring ----------
  // The head of the chain (its sequence number and hash) goes somewhere the operator cannot quietly rewrite: a signed POST to a URL, an append-only file, or both.
  async function runAnchor() {
    rt.mirror();
    const log = rt.state.audit;
    if (!log.length) return { skipped: 'empty' };
    const head = log[log.length - 1];
    const last = store.lastAnchor();
    if (last && last.seq === head.seq && last.hash === head.hash) return { skipped: 'unchanged', anchor: last };
    const rec = { at: Date.now(), seq: head.seq, hash: head.hash };
    const id = store.addAnchor(rec);
    const payload = JSON.stringify({ service: 'ahaar', mode: cfg.mode, seq: rec.seq, hash: rec.hash, at: new Date(rec.at).toISOString() });
    const notes = [];
    let delivered = false;
    if (cfg.anchorDir) {
      try { mkdirSync(cfg.anchorDir, { recursive: true }); appendFileSync(join(cfg.anchorDir, `anchors-${cfg.mode}.jsonl`), payload + '\n'); delivered = true; notes.push('file ok'); } catch (e) { notes.push('file failed: ' + e.message); }
    }
    if (cfg.anchorUrl) {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (cfg.anchorSecret) headers['X-Ahaar-Signature'] = createHmac('sha256', cfg.anchorSecret).update(payload).digest('hex');
        const r = await fetch(cfg.anchorUrl, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(8000) });
        if (r.ok) { delivered = true; notes.push('url ok'); } else notes.push('url answered ' + r.status);
      } catch (e) { notes.push('url failed: ' + (e.cause?.code || e.message)); }
    }
    if (!cfg.anchorDir && !cfg.anchorUrl) notes.push('no outside target configured: kept in this database only');
    store.markAnchor(id, delivered, notes.join('; '));
    metrics.inc(delivered ? 'anchorsDelivered' : 'anchorsUndelivered');
    return { anchor: { id, ...rec, delivered, note: notes.join('; ') } };
  }
  function anchorStatuses() {
    const log = rt.state.audit;
    const chain = rt.chain();
    return store.listAnchors().map((a) => {
      let status = 'OK';
      if (a.seq > log.length) status = 'MISSING';
      else if (log[a.seq - 1].hash !== a.hash) status = 'MISMATCH';
      else if (!chain.ok && a.seq - 1 >= chain.brokenAt) status = 'CHAIN_BROKEN';
      return { id: a.id, at: a.at, seq: a.seq, hash: a.hash, delivered: !!a.delivered, note: a.note, status };
    });
  }
  route('GET', '/admin/anchors', { roles: ['ops'] }, () => ({ ok: true, configured: { url: !!cfg.anchorUrl, dir: !!cfg.anchorDir, everyMin: cfg.anchorEveryMin }, anchors: anchorStatuses() }));
  route('POST', '/admin/anchors/run', { roles: ['ops'] }, async () => ({ ok: true, ...(await runAnchor()) }));

  // ---------- live updates ----------
  // The page keeps one connection open and is told "the revision moved"; it then fetches its own scoped snapshot as before.
  const sendRev = () => { const chunk = `event: rev\ndata: ${JSON.stringify({ rev: rt.rev })}\n\n`; for (const cl of streams) cl.res.write(chunk); };
  let revQueued = false;
  rt.subscribe?.(() => { if (revQueued || !streams.size) return; revQueued = true; setTimeout(() => { revQueued = false; sendRev(); }, 80); });
  function beat() {
    for (const cl of [...streams]) {
      const sess = store.sessionByHash(cl.tokenHash);
      const u = sess && sess.expires_at >= Date.now() ? store.userById(sess.user_id) : null;
      if (!u || u.disabled) { cl.res.end(); streams.delete(cl); continue; }
      cl.res.write(': ping\n\n');
    }
    metrics.gauge('sseClients', streams.size);
  }
  function closeStreams() { for (const cl of streams) cl.res.end(); streams.clear(); }
  route('GET', '/events', { auth: true }, (c) => {
    const mine = [...streams].filter((x) => x.userId === c.user.id).length;
    if (mine >= 5 || streams.size >= cfg.maxStreams) throw new HttpError(429, 'TOO_MANY_STREAMS', 'Too many open live-update connections.');
    const { req, res } = c;
    req.socket.setTimeout(0);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const cl = { res, userId: c.user.id, tokenHash: c.user.tokenHash };
    streams.add(cl);
    metrics.gauge('sseClients', streams.size);
    res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ rev: rt.rev })}\n\n`);
    req.on('close', () => { streams.delete(cl); metrics.gauge('sseClients', streams.size); });
    return STREAM;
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
    if (!limiter.take('gps:' + c.user.actorId, 40, MIN)) throw tooMany('Location updates are too frequent.', 'gps:' + c.user.actorId);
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

  // ---------- evidence photos ----------
  // The app sends a JPEG taken with the in-app camera. The server stamps it (so a phone clock cannot make an old photo look fresh),
  // hashes it, keeps the bytes, and later swaps the client's photo description for this record before the engine sees it.
  route('POST', '/photos', { roles: ['courier', 'hub'] }, (c) => {
    if (!limiter.take('photo:' + c.user.id, 30, MIN)) throw tooMany('Too many photos. Wait a moment.', 'photo:' + c.user.id);
    const kind = c.body.kind;
    if (!['thermometer', 'sealed'].includes(kind)) throw new HttpError(400, 'BAD_PHOTO', 'Say what the photo shows.');
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(c.body.data ?? ''));
    if (!m) throw new HttpError(400, 'BAD_PHOTO', 'Send a JPEG photo.');
    const bytes = Buffer.from(m[1], 'base64');
    if (bytes.length > cfg.photoMaxBytes) throw new HttpError(413, 'PHOTO_TOO_LARGE', 'That photo is too large.');
    if (bytes.length < 1500 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) throw new HttpError(400, 'BAD_PHOTO', 'That is not a usable JPEG photo.');
    const id = 'ph_' + randomBytes(8).toString('hex');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    store.addPhoto({ id, userId: c.user.id, kind, mime: 'image/jpeg', bytes, sha256 });
    metrics.inc('photosStored');
    return new Reply(201, { ok: true, id, kind, capturedAt: Date.now(), sha256 });
  });

  route('GET', '/photos/:id', { auth: true }, (c) => {
    const meta = store.photoMeta(c.params.id);
    if (!meta || (c.user.role !== 'ops' && meta.user_id !== c.user.id)) throw new HttpError(404, 'NOT_FOUND', 'Photo not found.');
    return { ok: true, id: meta.id, kind: meta.kind, capturedAt: meta.created_at, sha256: meta.sha256, data: `data:${meta.mime};base64,${Buffer.from(store.photoBytes(meta.id)).toString('base64')}` };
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

  // Runtime health for the operator: traffic and latency per route, state size, save time, database and process figures.
  route('GET', '/admin/metrics', { roles: ['ops'] }, () => {
    const s = rt.state;
    const mb = (b) => +(b / 1048576).toFixed(1);
    const mem = process.memoryUsage();
    return {
      ok: true, mode: cfg.mode, rev: rt.rev, node: process.version, generatedAt: new Date().toISOString(),
      process: { rssMb: mb(mem.rss), heapUsedMb: mb(mem.heapUsed), uptimeSec: Math.round(process.uptime()) },
      state: {
        listings: Object.keys(s.listings).length, assignments: Object.keys(s.assignments).length, donors: Object.keys(s.donors).length,
        couriers: Object.keys(s.couriers).length, hubs: Object.keys(s.hubs).length, auditEntries: s.audit.length,
        notices: s.notices.length, tickets: s.tickets.length, ledger: s.ledger.length,
      },
      db: { users: store.countUsers(), activeSessions: store.countSessions(), auditMirrorRows: store.auditCount(), photos: store.countPhotos() },
      limiter: { trackedKeys: limiter.hits.size },
      ...metrics.snapshot(),
    };
  });

  // Consistent copy of the database in the backup folder (the file name is returned, never the server's path).
  route('POST', '/admin/backup', { roles: ['ops'] }, () => {
    if (store.managedBackups) throw new HttpError(501, 'MANAGED_BACKUP', 'Database backups are managed by the PostgreSQL provider.');
    const r = backupNow('manual');
    return { ok: true, file: basename(r.file), bytes: r.bytes, kept: r.kept };
  });

  // The safety audit log as evidence: every entry from the append-only table, with both chains checked and compared.
  route('GET', '/admin/audit/export', { roles: ['ops'] }, () => {
    rt.mirror();
    const rows = store.auditRows();
    const entries = rows.map((r) => JSON.parse(r.json));
    const stored = new Map(rows.map((r) => [r.seq, r.json]));
    const diverged = rt.state.audit.filter((e) => stored.get(e.seq) !== JSON.stringify(e)).length; // content, not just hash: a tampered entry keeps its old hash
    return new Reply(200, {
      ok: true, generatedAt: new Date().toISOString(), mode: cfg.mode,
      mirrorChain: verifyChain(entries), liveChain: rt.chain(),
      entriesInMirror: entries.length, entriesInMemory: rt.state.audit.length, memoryEntriesDifferingFromMirror: diverged,
      entries,
    }, { 'Content-Disposition': `attachment; filename="ahaar-audit-${cfg.mode}.json"` });
  });

  // A photo the client names by id is replaced by the server's own record of it: it must be the caller's, and its time is the server's.
  function bindPhoto(ph, user) {
    if (!ph || typeof ph !== 'object' || !ph.id) return ph;
    const row = store.photoMeta(String(ph.id));
    if (!row) return ph; // not stored here: the demo camera's drawn photo (live mode refuses these in the engine)
    if (row.user_id !== user.id) throw new HttpError(403, 'PHOTO_NOT_YOURS', 'That photo was not taken by you.');
    return { id: row.id, source: 'live', capturedAt: row.created_at, readingC: null, stored: true, sha256: row.sha256 };
  }
  function bindPhotos(input, user) {
    if (!input || typeof input !== 'object') return;
    if (input.photo) input.photo = bindPhoto(input.photo, user);
    if (Array.isArray(input.ops)) for (const op of input.ops) if (op?.body?.photo) op.body.photo = bindPhoto(op.body.photo, user);
  }

  // ---------- engine routes (role + ownership checks live in js/api.js) ----------
  function engineRoute(c, path) {
    touchHuman(c.user);
    const spec = `${c.method} ${path}`;
    const s = rt.state;
    const ctx = { role: c.user.role, id: c.user.actorId };
    const input = c.method === 'GET' ? Object.fromEntries(c.url.searchParams) : c.body;
    bindPhotos(input, c.user);
    let res;
    try {
      res = engine(s, ctx, spec, input, s.clock.now);
    } catch (e) {
      rt.bump(); // the engine may have changed state before failing
      metrics.inc('engineCrashes');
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
  async function api(req, res, url, meta) {
    const ip = clientIp(req);
    if (!limiter.take('api:' + ip, cfg.apiPerIpPerMin, MIN)) throw tooMany('Too many requests. Slow down.', 'api:' + ip);
    const method = req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') throw new HttpError(405, 'METHOD', 'Method not allowed.');
    if (method === 'POST') checkMutationOrigin(req);
    const path = url.pathname.slice(4).replace(/\/+$/, '') || '/';
    // sign-in and sign-up bodies are tiny: refuse big ones before reading them
    const body = method === 'POST' ? await readJson(req, path.startsWith('/auth/') ? cfg.authBodyLimitBytes : cfg.bodyLimitBytes) : {};
    const user = await sessionUser(req);
    meta.role = user?.role ?? null;
    // sign-in/out and the health probe keep their own limits: a throttled account must still be able to sign out
    if (user && path !== '/health' && !path.startsWith('/auth/') && !limiter.take('api-user:' + user.id, cfg.apiPerUserPerMin, MIN)) throw tooMany('Too many requests from this account. Slow down.', 'api-user:' + user.id);
    const c = { req, res, url, method: method === 'HEAD' ? 'GET' : method, body, user, ip, params: {} };
    meta.route = routeKey(c.method, path); // refined below when a registered route matches

    if (method === 'POST' && user) {
      // A page on another site cannot read this token, so it cannot make a request that passes. Sign-in and sign-up have no session yet.
      if (cfg.requireCsrf && !['/auth/login', '/auth/register', '/auth/demo'].includes(path) && !sameToken(req.headers['x-csrf-token'], csrfFor(user.tokenHash))) {
        metrics.inc('csrfRefused');
        throw new HttpError(403, 'BAD_CSRF', 'This page is out of date. Reload it and try again.');
      }
      if (cfg.requireOps2fa && user.role === 'ops' && !user.totpEnabled && !path.startsWith('/auth/')) {
        throw new HttpError(403, 'TOTP_ENROLL_REQUIRED', 'Turn on two-step sign-in on your account page before you change anything as ops.');
      }
    }
    const idem = method === 'POST' && user ? String(req.headers['idempotency-key'] || '') : '';
    if (/^[\w.:-]{8,100}$/.test(idem)) return withIdempotency(c, path, idem, () => dispatch(c, path, meta));
    return dispatch(c, path, meta);
  }

  // The same request sent twice (a retry, a double tap) is answered with the first reply instead of being carried out twice.
  async function withIdempotency(c, path, key, run) {
    const route = `${c.method} ${path}`;
    const replay = (status, body) => { metrics.inc('idempotentReplays'); return new Reply(status, body, { 'Idempotent-Replay': 'true' }); };
    const hit = store.getIdem(c.user.id, key);
    if (hit) {
      if (hit.route !== route) throw new HttpError(422, 'KEY_REUSED', 'That Idempotency-Key was used for a different request.');
      return replay(hit.status, JSON.parse(hit.body));
    }
    const slot = `${c.user.id}:${key}`;
    if (inflight.has(slot)) { const first = await inflight.get(slot); return first ? replay(first.status, first.body) : run(); }
    const p = (async () => {
      const out = await run(); // what is kept is the result, not a stale copy of the screen
      if (out instanceof Reply && out.status < 500) { const { snapshot, ...rest } = out.body; const body = JSON.stringify(rest); if (body.length < 512 * 1024) store.putIdem(c.user.id, key, route, out.status, body); }
      return out;
    })();
    inflight.set(slot, p.catch(() => null));
    try { return await p; } finally { inflight.delete(slot); }
  }

  async function dispatch(c, path, meta) {
    for (const r of routes) {
      if (r.method !== c.method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      meta.route = r.key;
      try {
        c.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      } catch {
        throw new HttpError(400, 'BAD_PATH', 'The address contains an invalid escape sequence.');
      }
      const o = r.opts;
      if (o.demo) demoOnly();
      if (o.auth !== false && !c.user) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
      if (o.roles && !o.roles.includes(c.user.role)) throw new HttpError(403, 'FORBIDDEN', 'Your account cannot do that.');
      const out = await r.handler(c);
      return out === STREAM || out instanceof Reply ? out : new Reply(200, out);
    }
    if (!c.user) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
    return engineRoute(c, path);
  }

  const REQUEST_ID = /^[\w.-]{8,64}$/;

  async function handle(req, res) {
    const t0 = performance.now();
    const meta = { route: 'static', role: null, id: REQUEST_ID.test(String(req.headers['x-request-id'] || '')) ? req.headers['x-request-id'] : randomBytes(8).toString('hex') };
    res.setHeader('X-Request-Id', meta.id);
    if (isSecure(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    res.once('close', () => {
      const ms = performance.now() - t0;
      metrics.request(meta.route, res.statusCode, ms);
      if (cfg.accessLog) log.info?.(JSON.stringify({ t: new Date().toISOString(), id: meta.id, ip: clientIp(req), method: req.method, route: meta.route, status: res.statusCode, ms: +ms.toFixed(1), role: meta.role }));
    });
    try {
      let url;
      try { url = new URL(req.url, 'http://localhost'); } catch { throw new HttpError(400, 'BAD_URL', 'The address is not valid.'); }
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD', 'Method not allowed.');
        return await serveStatic(req, res, cfg.root, url.pathname);
      }
      meta.route = 'API unmatched';
      const reply = await api(req, res, url, meta);
      if (reply === STREAM) return; // the route is writing to the open connection itself
      sendJson(req, res, reply.status, reply.body, reply.headers);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) {
        const headers = e.status === 429 ? { 'Retry-After': String(e.extra?.retryAfterSec ?? 60) } : undefined;
        return sendJson(req, res, e.status, { ok: false, status: e.status, error: { code: e.code, message: e.message, ...(e.extra || {}) } }, headers);
      }
      metrics.inc('unhandledErrors');
      log.error?.(`[http] unhandled (request ${meta.id}):`, e);
      sendJson(req, res, 500, { ok: false, status: 500, error: { code: 'INTERNAL', message: `Something went wrong on the server. Reference: ${meta.id}` } });
    }
  }

  const describe = () => routes.map((r) => ({ spec: r.key, auth: r.opts.auth !== false, roles: r.opts.roles ?? null, demoOnly: !!r.opts.demo }));
  return { handle, limiter, metrics, backupNow, describe, runAnchor, beat, closeStreams, streams };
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
    if (cfg.adminPassword && (cfg.adminPassword.length < 12 || checkPassword(cfg.adminPassword, { email: cfg.adminEmail }))) throw new Error('AHAAR_ADMIN_PASSWORD must be at least 12 characters and not a common password.');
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
  const metrics = new Metrics();
  const safeguard = (reason) => store.backupTo(cfg.backupDir, { prefix: `ahaar-${cfg.mode}`, keep: cfg.backupKeep, label: reason }).file;
  const rt = new Runtime({ store, mode: cfg.mode, log, safeguard, metrics, saveEveryMs: cfg.saveEveryMs });
  try {
    rt.init();
    await ensureAccounts({ cfg, store, rt, log });
  } catch (e) {
    store.close(); // do not leave the database file locked when start-up is refused
    throw e;
  }
  const app = createApp({ cfg, store, rt, log });
  for (const w of configWarnings(cfg)) log.warn?.(`[config] ${w}`);

  const servers = [];
  const listen = (host) => new Promise((resolve, reject) => {
    const srv = createServer(app.handle);
    // Slow or stalled clients must not hold sockets open forever (slowloris).
    srv.headersTimeout = 15_000;
    srv.requestTimeout = 30_000;
    srv.keepAliveTimeout = 5_000;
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

  const tick = setInterval(() => {
    const t0 = performance.now();
    try { rt.tick(); } catch (e) { metrics.inc('tickFailures'); log.error?.('[tick] failed:', e); }
    metrics.time('tick', performance.now() - t0);
  }, cfg.tickMs);
  const purge = setInterval(() => { try { store.purgeExpiredSessions(); app.limiter.sweep(); store.purgePhotos(Date.now() - cfg.photoKeepDays * 24 * 3600 * 1000); store.purgeIdem(Date.now() - 24 * 3600 * 1000); } catch { /* ignore */ } }, 30 * MIN);
  const backup = cfg.backupEveryMin > 0 ? setInterval(() => {
    try { const r = app.backupNow('auto'); log.info?.(`[backup] ${r.file} (${r.bytes} bytes)`); } catch (e) { metrics.inc('backupFailures'); log.error?.('[backup] failed:', e); }
  }, cfg.backupEveryMin * MIN) : null;
  const heartbeat = setInterval(() => { try { app.beat(); } catch (e) { log.error?.('[events] heartbeat failed:', e); } }, 20_000);
  const anchor = cfg.anchorEveryMin > 0 ? setInterval(() => { app.runAnchor().catch((e) => log.error?.('[anchor] failed:', e)); }, cfg.anchorEveryMin * MIN) : null;
  const firstAnchor = cfg.anchorEveryMin > 0 ? setTimeout(() => { app.runAnchor().catch((e) => log.error?.('[anchor] failed:', e)); }, 30_000) : null;
  tick.unref?.();
  purge.unref?.();
  backup?.unref?.();
  heartbeat.unref?.();
  anchor?.unref?.();
  firstAnchor?.unref?.();

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(tick);
    clearInterval(purge);
    if (backup) clearInterval(backup);
    clearInterval(heartbeat);
    if (anchor) clearInterval(anchor);
    if (firstAnchor) clearTimeout(firstAnchor);
    app.closeStreams();
    await Promise.all(servers.map((s) => new Promise((r) => { s.close(() => r()); s.closeAllConnections?.(); })));
    rt.persist(true);
    store.close();
  }
  return { cfg, store, rt, app, port, close, servers, SECURITY_HEADERS };
}
