// Bootstrap: sign-in gate, top bar, role navigation, demo simulation dock, render loop, event delegation.
import { html, str, fmtTimeSec, fmtDur, MIN } from './util.js';
import { BRAND } from './config.js';
import {
  getState, getMe, getConfig, isDemo, isOffline, subscribe, advance, refresh, sim, demoLogin, logout, loadConfig, loadMe, startPolling, fetchState,
} from './store.js';
import { detectBackend } from './net.js';
import { ui, saveUi, setPath } from './ui/state.js';
import { actions, registerActions, toast } from './ui/dom.js';
import * as auth from './views/auth.js';
import * as home from './views/home.js';
import * as donor from './views/donor.js';
import * as courier from './views/courier.js';
import * as hub from './views/hub.js';
import * as ops from './views/ops.js';

const views = { auth, home, donor, courier, hub, ops };
const ROLE_PAGES = ['donor', 'courier', 'hub', 'ops'];
const PAGE_NAME = { home: 'Overview', donor: 'Donor', courier: 'Courier', hub: 'Hub', ops: 'Ops' };
const $ = (s) => document.querySelector(s);
const viewEl = $('#view');
let pending = false;
let raf = 0;

const inDemo = () => isDemo() && !!getMe()?.demo;
// pages this user may open: demo personas can hop between roles; everyone else sees Overview and their own app
const allowedPages = () => (inDemo() ? ['home', ...ROLE_PAGES] : ['home', getMe()?.role].filter(Boolean));

// ---------- chrome ----------
function renderTop() {
  const me = getMe();
  const s = getState();
  const cfg = getConfig();
  if (!me || !s) {
    $('#top').innerHTML = str(html`<div class="topin"><div class="brand">${logo()}<div>${BRAND.name}<small>${cfg?.mode === 'demo' ? 'Demo · fictional data' : 'Surplus food rescue'}</small></div></div><div class="tools"><button class="btn sm ghost" data-act="theme" aria-label="Toggle dark mode">◐</button></div></div>`);
    return;
  }
  const demoSwitch = inDemo() && ['donor', 'courier', 'hub'].includes(ui.persona);
  const accounts = demoSwitch ? (cfg.demoAccounts || []).filter((a) => a.role === ui.persona) : [];
  const clockLabel = isDemo() ? (s.clock.running ? '×' + s.clock.speed : 'paused') : 'live';
  $('#top').innerHTML = str(html`<div class="topin">
    <div class="brand">${logo()}<div>${BRAND.name}<small>${isDemo() ? 'Demo · fictional data' : 'Surplus food rescue'}</small></div></div>
    <nav class="nav" aria-label="Pages">${allowedPages().map((k) => html`<button class="${ui.persona === k ? 'active' : ''}" data-act="nav" data-p="${k}" ${ui.persona === k ? 'aria-current="page"' : ''}>${PAGE_NAME[k]}</button>`)}</nav>
    <div class="tools">${accounts.length ? html`<label class="small muted" for="actor">Acting as</label><select id="actor" data-chg="actor">${accounts.map((a) => html`<option value="${a.email}" ${a.email === me.email ? 'selected' : ''}>${a.name.replace(/ \(.*/, '')}</option>`)}</select>` : ''}
      <span class="simchip" title="${isDemo() ? 'Simulated clock (IST)' : 'Server time (IST)'}"><b id="simclock">${fmtTimeSec(s.clock.now)}</b> · <span id="simspeed">${clockLabel}</span></span>
      ${isOffline() ? html`<span class="chip amber" title="Reconnecting automatically">offline</span>` : ''}
      <span class="userchip" title="${me.email}">${me.name.replace(/ \(.*/, '')} <small>${me.role}</small></span>
      <button class="btn sm ghost" data-act="logout">Sign out</button>
      <button class="btn sm ghost" data-act="theme" aria-label="Toggle dark mode">◐</button></div></div>`);
}
const logo = () => html`<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="var(--green)"/><path d="M8 17h16a8 8 0 0 1-16 0z" fill="#fff"/><path d="M10 14c1-3 3-4 6-4s5 1 6 4" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/><circle cx="16" cy="8" r="1.6" fill="var(--saffron)"/></svg>`;

function renderDock() {
  const dock = $('#dock');
  const s = getState();
  if (!inDemo() || !s) {
    dock.innerHTML = '';
    dock.hidden = true;
    document.body.style.paddingBottom = '';
    return;
  }
  dock.hidden = false;
  const me = getMe();
  const c = ui.persona === 'courier' && me.role === 'courier' ? s.couriers[ui.courierId] : null;
  const open = ui.dockOpen ?? false; // collapsed by default: just play/pause and +5 min
  const clock = html`<span class="lab">Clock</span>
    <button class="btn" data-act="sim.toggle" aria-label="${s.clock.running ? 'Pause' : 'Play'}">${s.clock.running ? '⏸ Pause' : '▶ Play'}</button>
    <button class="btn" data-act="sim.step" data-m="5">+5 min</button>`;
  const toggle = html`<button class="btn" data-act="dock.toggle" aria-expanded="${open}" aria-controls="dock">${open ? 'Hide ▾' : 'More controls ▴'}</button>`;
  dock.innerHTML = str(open ? html`<div class="dockin">${clock}
    <label>Speed <select data-chg="sim.speed" aria-label="Clock speed">${[[1, '×1 (real time)'], [5, '×5'], [10, '×10'], [60, '×60'], [300, '×300']].map(([v, t]) => html`<option value="${v}" ${s.clock.speed === v ? 'selected' : ''}>${t}</option>`)}</select></label>
    <button class="btn" data-act="sim.step" data-m="30">+30 min</button>
    <span class="lab">Conditions</span>
    <label>Air <select data-chg="sim.ambient" aria-label="Ambient temperature">${[24, 32, 38].map((t) => html`<option value="${t}" ${s.env.ambientC === t ? 'selected' : ''}>${t} C</option>`)}</select></label>
    <label><input type="checkbox" data-chg="sim.apc" ${s.env.autopilot.couriers ? 'checked' : ''}> Auto couriers</label>
    <label><input type="checkbox" data-chg="sim.aph" ${s.env.autopilot.hubs ? 'checked' : ''}> Auto hubs</label>
    <label><input type="checkbox" data-chg="sim.offline" ${ui.simOffline ? 'checked' : ''}> Network down</label>
    ${c ? html`<label><input type="checkbox" data-chg="sim.ignore" ${s.env.faults.ignoreCouriers.includes(c.id) ? 'checked' : ''}> ${c.name.split(' ')[0]} ignores offers</label>` : ''}
    <label><input type="checkbox" data-chg="sim.therm" ${s.env.faults.thermometerFails ? 'checked' : ''}> Thermometers fail</label>
    ${me.role === 'ops' ? html`<button class="btn" data-act="sim.reset">Reset demo</button>` : ''}${toggle}</div>` : html`<div class="dockin">${clock}${toggle}${isOffline() ? html`<span class="chip amber">network down</span>` : ''}</div>`);
  document.body.style.paddingBottom = dock.offsetHeight + 12 + 'px';
}

// ---------- render loop ----------
function inputFocused() {
  const ae = document.activeElement;
  return ae && viewEl.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && ae.type !== 'checkbox' && ae.type !== 'file';
}
const currentView = () => (getMe() ? views[ui.persona] || home : auth);

function renderView(force = false) {
  if (!force && inputFocused()) { pending = true; return; }
  pending = false;
  const s = getState();
  const y = window.scrollY;
  try {
    if (!getMe()) viewEl.innerHTML = str(auth.render());
    else if (!s) viewEl.innerHTML = '<div class="empty">Loading…</div>';
    else {
      const v = currentView();
      viewEl.innerHTML = str(v.render(s));
      v.afterRender?.(s);
    }
  } catch (e) {
    console.error(e);
    viewEl.innerHTML = `<div class="banner bad" role="alert"><strong>This screen could not be drawn.</strong> ${String(e.message || e).replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' })[c])} <button class="btn sm" data-act="reload">Reload</button></div>`;
  }
  updateCountdowns();
  window.scrollTo(0, y);
}

function updateCountdowns() {
  const s = getState();
  if (!s) return;
  const now = s.clock.now;
  for (const el of document.querySelectorAll('[data-cd]')) {
    const left = Number(el.dataset.cd) - now;
    el.textContent = fmtDur(left);
    el.classList.toggle('bad', left < 0);
    el.classList.toggle('warn', left >= 0 && left < 10 * MIN);
  }
  const clk = $('#simclock');
  if (clk) clk.textContent = fmtTimeSec(now);
  const sp = $('#simspeed');
  if (sp && isDemo()) sp.textContent = s.clock.running ? '×' + s.clock.speed : 'paused';
}

function updateLive() {
  const s = getState();
  if (!s || !getMe()) return;
  const parts = currentView().liveParts?.(s);
  if (!parts) return;
  for (const [name, tpl] of Object.entries(parts)) {
    const el = document.querySelector(`[data-live="${name}"]`);
    if (!el) continue;
    const next = str(tpl);
    if (el.__last !== next) { el.innerHTML = next; el.__last = next; }
  }
}

const dockFocused = () => { const ae = document.activeElement; return ae && $('#dock').contains(ae) && ae.tagName === 'SELECT'; };
// Render on the next frame, or after 100 ms if frames are not being produced (a background tab pauses requestAnimationFrame).
let renderTimer = 0;
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  const run = () => {
    if (!renderQueued) return;
    renderQueued = false;
    cancelAnimationFrame(raf);
    clearTimeout(renderTimer);
    renderTop();
    if (!dockFocused()) renderDock();
    renderView();
    updateLive();
  };
  raf = requestAnimationFrame(run);
  renderTimer = setTimeout(run, 100);
}

subscribe((kind) => {
  if (kind === 'auth') { onAuth(); scheduleRender(); }
  else if (kind === 'data') scheduleRender();
  else if (kind === 'online') { courier.syncAll(); scheduleRender(); }
  else { updateCountdowns(); updateLive(); }
});

// ---------- navigation ----------
function onAuth() {
  ui.draft = { listing: null, t2: null };
  ui.listingId = null;
  ui.opsListingId = null;
  const me = getMe();
  if (me) {
    ui.persona = me.role;
    if (location.hash.slice(1) !== me.role) history.replaceState(null, '', '#' + me.role);
  }
  saveUi();
}

async function setPersona(p) {
  const me = getMe();
  if (!me) return scheduleRender();
  if (!views[p] || p === 'auth') p = 'home';
  if (ROLE_PAGES.includes(p) && me.role !== p) {
    if (inDemo()) {
      const email = ui.demoAs[p] || getConfig().demoAccounts.find((a) => a.role === p)?.email;
      const r = email ? await demoLogin(email) : { error: { message: 'No demo account for that role.' } };
      if (r.error) toast(r.error.message, 'bad');
      return; // demoLogin emits 'auth', which opens the new role's page
    }
    p = me.role;
  }
  ui.persona = p;
  if (location.hash.slice(1) !== p) history.replaceState(null, '', '#' + p);
  saveUi();
  scheduleRender();
}
window.addEventListener('hashchange', () => setPersona(location.hash.slice(1)));

// ---------- events ----------
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.type === 'file') return;
  const fn = actions[el.dataset.act];
  if (fn) fn(el, ev);
});
document.addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('[role=button][data-act]')) { ev.preventDefault(); ev.target.click(); }
});
document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.type === 'file' && t.dataset.act) return actions[t.dataset.act]?.(t, ev);
  if (t.dataset.chg) return actions[t.dataset.chg]?.(t, ev);
  bindInput(t);
});
document.addEventListener('input', (ev) => { if (ev.target.type !== 'checkbox' && ev.target.type !== 'select-one') bindInput(ev.target); });
function bindInput(t) {
  if (t.dataset.bind) {
    let v = t.type === 'checkbox' ? t.checked : t.value;
    if (t.dataset.type === 'number') v = t.value === '' ? null : parseFloat(t.value);
    if (t.dataset.type === 'bool') v = t.type === 'checkbox' ? t.checked : v === 'true';
    setPath(ui.draft, t.dataset.bind, v);
    currentView().onInput?.(t);
  } else if (t.dataset.bindUi) currentView().onInput?.(t);
}
document.addEventListener('focusout', () => { setTimeout(() => { if (pending && !inputFocused()) renderView(); }, 250); });

const simDo = async (path, body) => {
  const r = await sim(path, body);
  if (!r.ok) toast(r.error?.message || 'That control failed.', 'bad');
  return r;
};

registerActions({
  reload: () => location.reload(),
  'dock.toggle': () => { ui.dockOpen = !(ui.dockOpen ?? false); saveUi(); renderDock(); },
  nav: (el) => { if (location.hash.slice(1) === el.dataset.p) setPersona(el.dataset.p); else location.hash = el.dataset.p; },
  theme: () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    ui.theme = root.dataset.theme;
    saveUi();
  },
  logout: async () => { await logout(); history.replaceState(null, '', location.pathname); },
  actor: async (el) => { const r = await demoLogin(el.value); if (r.error) toast(r.error.message, 'bad'); },
  'sim.toggle': () => simDo('/clock', { running: !getState().clock.running }),
  'sim.speed': (el) => simDo('/clock', { speed: Number(el.value) }),
  'sim.step': (el) => simDo('/step', { minutes: Number(el.dataset.m) }),
  'sim.ambient': (el) => simDo('/env', { ambientC: Number(el.value) }),
  'sim.apc': (el) => simDo('/env', { autopilot: { couriers: el.checked } }),
  'sim.aph': (el) => simDo('/env', { autopilot: { hubs: el.checked } }),
  'sim.therm': (el) => simDo('/env', { thermometerFails: el.checked }),
  'sim.offline': (el) => {
    ui.simOffline = el.checked;
    saveUi();
    if (!el.checked) { fetchState(true); courier.syncAll(); }
    refresh();
  },
  'sim.ignore': (el) => simDo('/env', { ignoreCourier: { id: ui.courierId, on: el.checked } }),
  'sim.reset': async () => {
    const r = await simDo('/reset');
    if (r.ok) { ui.listingId = null; ui.opsListingId = null; ui.draft = { listing: null, t2: null }; saveUi(); toast('Demo data reset.', 'info'); }
  },
});

// ---------- go ----------
async function boot() {
  if (ui.theme) document.documentElement.dataset.theme = ui.theme;
  viewEl.innerHTML = '<div class="empty">Loading…</div>';
  await detectBackend();
  const cfg = await loadConfig();
  if (!cfg) {
    viewEl.innerHTML = '<div class="banner bad" role="alert"><strong>Cannot reach the server.</strong> Start it with <code>npm start</code> and reload.</div>';
    return;
  }
  await loadMe();
  const me = getMe();
  const want = location.hash.slice(1);
  if (me) {
    ui.persona = allowedPages().includes(want) ? want : allowedPages().includes(ui.persona) ? ui.persona : me.role;
    history.replaceState(null, '', '#' + ui.persona);
  }
  saveUi();
  renderTop();
  renderDock();
  renderView(true);
  updateLive();
  startPolling();
  setInterval(advance, 1000);
}
boot();
window.__app = { getState, getMe, ui, views };
