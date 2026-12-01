// Client store. The server owns the domain state; this module keeps a read-only, role-scoped copy of it (a "snapshot"),
// refreshes it by polling, and sends every action to the server API. Screens still read `getState()` synchronously.
import { api, setCsrf, isLocalBackend } from './net.js';
import { ui, saveUi } from './ui/state.js';
import { toast } from './ui/dom.js';

let state = null; // scoped snapshot from the server (same shape the engine uses)
let me = null; // signed-in user { id, email, name, role, actorId, demo }
let cfg = null; // /api/config
let rev = 0;
let lastAl = '';
let clockBase = { now: 0, at: 0 };
let netDown = false;
let polling = false;
let pollAgain = false;
// Bumped whenever the signed-in user changes. A response that was requested under an older session (a poll in flight
// while the demo persona switches, say) is thrown away instead of signing the new user out.
let epoch = 0;
const subs = new Set();

const emit = (kind) => subs.forEach((f) => f(kind));
export const getState = () => state;
export const getMe = () => me;
export const getConfig = () => cfg;
export const isDemo = () => cfg?.mode === 'demo';
export const isOffline = () => ui.simOffline || netDown;
export const refresh = () => emit('data');
export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

function adopt(snap, newRev) {
  if (state && newRev < rev) return false; // a slower, older response must not overwrite a newer one
  state = snap;
  rev = newRev;
  clockBase = { now: snap.clock.now, at: performance.now() };
  return true;
}

// Keep countdowns and the clock moving between server snapshots.
export function advance() {
  if (!state) return;
  if (state.clock.running) state.clock.now = clockBase.now + (performance.now() - clockBase.at) * state.clock.speed;
  emit('tick');
}

// ---------- reading state ----------
// The ops console asks for the full event log of the listing it is looking at (the snapshot only carries the latest entries).
const auditKey = () => (me?.role === 'ops' ? (ui.tab.ops === 'audit' ? ui.auditFilter : ui.opsListingId) || '' : '');

function authLost() {
  if (!me) return;
  closeEvents();
  epoch++;
  me = null;
  state = null;
  rev = 0;
  emit('auth');
}

export async function fetchState(force = false) {
  if (!me) return;
  if (polling) { if (force) pollAgain = true; return; }
  polling = true;
  const mine = epoch;
  try {
    const al = auditKey();
    const since = force || al !== lastAl ? 0 : rev;
    const r = await api('GET', `/state?rev=${since}${al ? '&al=' + encodeURIComponent(al) : ''}`);
    if (mine !== epoch) return; // the session changed while this was in flight
    if (r.status === 401) return authLost();
    if (!r.ok) {
      if (r.status === 0 && !netDown) { netDown = true; emit('data'); }
      return;
    }
    if (netDown) { netDown = false; emit('online'); }
    if (r.unchanged) {
      if (state) { state.clock = { ...r.clock }; clockBase = { now: r.clock.now, at: performance.now() }; }
      return;
    }
    lastAl = al;
    if (adopt(r.snapshot, r.rev)) emit('data');
  } finally {
    polling = false;
    if (pollAgain) { pollAgain = false; fetchState(true); }
  }
}

// Live updates: the server says when the revision moves and the page then fetches its snapshot. Polling stays as a slow safety net,
// and becomes the main way again whenever the stream is down (a proxy that will not hold it open, an old browser, the static demo).
let events = null;
let streamUp = false;
function openEvents() {
  if (events || !me || cfg?.serverless || isLocalBackend() || typeof EventSource === 'undefined') return;
  events = new EventSource('/api/events');
  events.addEventListener('hello', () => { streamUp = true; });
  events.addEventListener('rev', () => { streamUp = true; fetchState(); });
  events.onerror = () => { streamUp = false; }; // the browser reconnects by itself
}
function closeEvents() {
  events?.close();
  events = null;
  streamUp = false;
}

export function startPolling() {
  let beat = 0;
  const pollMs = Math.max(1000, Number(cfg?.pollMs) || 1000);
  setInterval(() => { beat += 1; if (!ui.simOffline && !document.hidden && (!streamUp || beat % 15 === 0)) fetchState(); }, pollMs);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchState(); });
  window.addEventListener('online', () => fetchState(true));
}

// ---------- actions ----------
const toResult = (r) => (r.ok ? { status: r.status, data: r.data } : { status: r.status, error: r.error });

// Run an engine route as the signed-in user. The server decides who the user is; `ctx` is only kept so screens read the same.
export async function call(_ctx, spec, body, opts) {
  const [method, path] = spec.split(' ');
  const mine = epoch;
  const r = await api(method, path, body, opts);
  if (mine !== epoch) return toResult(r);
  if (r.status === 401 && r.error?.code === 'AUTH_REQUIRED') authLost();
  if (r.snapshot && adopt(r.snapshot, r.rev)) emit('data');
  return toResult(r);
}
// Same, but never changes the screen (previews, reports, verification).
export async function read(_ctx, spec, body) {
  const [method, path] = spec.split(' ');
  const qs = method === 'GET' && body ? '?' + new URLSearchParams(body) : '';
  return toResult(await api(method, path + qs, method === 'GET' ? undefined : body));
}

// Demo-mode simulation controls (clock, scenarios, faults)
export async function sim(path, body) {
  const mine = epoch;
  const r = await api('POST', '/sim' + path, body ?? {});
  if (mine === epoch && r.snapshot && adopt(r.snapshot, r.rev)) emit('data');
  return r;
}

// ---------- session ----------
let stats = null; // /api/stats: totals shown on the front page
export const getStats = () => stats;
export async function loadStats() {
  const r = await api('GET', '/stats');
  stats = r.ok ? r : null;
  return stats;
}

export async function loadConfig() {
  const r = await api('GET', '/config');
  cfg = r.ok ? r : null;
  return cfg;
}

async function setMe(user) {
  epoch++;
  me = user;
  if (user.role === 'donor') ui.donorId = user.actorId;
  if (user.role === 'courier') ui.courierId = user.actorId;
  if (user.role === 'hub') ui.hubId = user.actorId;
  if (user.demo) ui.demoAs[user.role] = user.email;
  saveUi();
  rev = 0;
  lastAl = '';
  closeEvents();
  openEvents();
  await fetchState(true);
  if (ui.useGps && user.role === 'courier') setGps(true);
}

export async function loadMe() {
  const r = await api('GET', '/me');
  if (r.ok && r.csrf) setCsrf(r.csrf);
  if (r.ok && r.user) await setMe(r.user);
  return me;
}

async function afterAuth(r) {
  if (!r.ok) return { error: r.error };
  if (r.csrf) setCsrf(r.csrf);
  state = null;
  stopGps();
  await setMe(r.user);
  emit('auth');
  return { user: r.user };
}
export const login = async (email, password, code) => afterAuth(await api('POST', '/auth/login', { email, password, ...(code ? { code } : {}) }));
export const demoLogin = async (email) => afterAuth(await api('POST', '/auth/demo', { email }));
export const register = async (payload) => afterAuth(await api('POST', '/auth/register', payload));
export async function logout() {
  stopGps();
  closeEvents();
  epoch++;
  me = null; // stop polling before the cookie is cleared, so no request goes out with a dead session
  state = null;
  rev = 0;
  await api('POST', '/auth/logout', {});
  setCsrf(null);
  emit('auth');
}
export const changePassword = (current, next) => api('POST', '/auth/password', { current, next });
export const adminUsers = () => api('GET', '/admin/users');
export const adminAnchors = () => api('GET', '/admin/anchors');
export const runAnchorNow = () => api('POST', '/admin/anchors/run', {});
export const totpSetup = () => api('POST', '/auth/totp/setup', {});
export const totpEnable = (code) => api('POST', '/auth/totp/enable', { code });
export const totpDisable = (password, code) => api('POST', '/auth/totp/disable', { password, code });
export function setMeTotp(on) { if (me) { me.totp = !!on; emit('data'); } }
export const setUserDisabled = (id, disabled) => api('POST', `/admin/users/${id}/disabled`, { disabled });

// ---------- phone GPS (courier) ----------
let watchId = null;
let lastSent = 0;
export const gpsActive = () => watchId != null;
function stopGps() {
  if (watchId != null) navigator.geolocation?.clearWatch(watchId);
  watchId = null;
}
export function setGps(on) {
  ui.useGps = !!on;
  saveUi();
  if (!on) { stopGps(); emit('data'); return; }
  if (me?.role !== 'courier' || watchId != null) return;
  if (!('geolocation' in navigator)) { ui.useGps = false; saveUi(); return toast('This device has no location service.', 'bad'); }
  watchId = navigator.geolocation.watchPosition(
    async (p) => {
      const t = Date.now();
      if (t - lastSent < 5000) return;
      lastSent = t;
      await api('POST', '/courier/location', { lat: p.coords.latitude, lng: p.coords.longitude });
    },
    (err) => { stopGps(); ui.useGps = false; saveUi(); toast('Location unavailable: ' + err.message, 'bad'); emit('data'); },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
  );
  emit('data');
}
