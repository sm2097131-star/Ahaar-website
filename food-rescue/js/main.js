// Bootstrap: sign-in gate, top bar, role navigation, demo controls, render loop, event delegation.
import { html, str, fmtTimeSec, fmtDur, MIN } from './util.js';
import { BRAND } from './config.js';
import {
  getState, getMe, getConfig, isDemo, isOffline, subscribe, advance, refresh, sim, demoLogin, logout, loadConfig, loadMe, loadStats, startPolling, fetchState,
} from './store.js';
import { detectBackend } from './net.js';
import { ui, saveUi, setPath } from './ui/state.js';
import { actions, registerActions, toast } from './ui/dom.js';
import { logoSvg } from './ui/components.js';
import * as auth from './views/auth.js';
import * as home from './views/home.js';
import * as donor from './views/donor.js';
import * as courier from './views/courier.js';
import * as hub from './views/hub.js';
import * as ops from './views/ops.js';
import * as legal from './views/legal.js';
import * as account from './views/account.js';

const views = { auth, home, donor, courier, hub, ops };
const ROLE_PAGES = ['donor', 'courier', 'hub', 'ops'];
// pages that exist outside the role apps: open to everyone (privacy, terms) or to anyone signed in (account)
const PUBLIC_PAGES = new Set(['privacy', 'terms', 'account']);
const publicPage = () => { const h = location.hash.slice(1); return PUBLIC_PAGES.has(h) ? h : null; };
const PAGE_NAME = { home: 'Start', donor: 'Donor', courier: 'Courier', hub: 'Hub', ops: 'Ops' };
const $ = (s) => document.querySelector(s);
const viewEl = $('#view');
let pending = false;
let raf = 0;

const inDemo = () => isDemo() && !!getMe()?.demo;
// pages this user may open: demo personas can hop between roles; everyone else sees only their own app
const allowedPages = () => (inDemo() ? ['home', ...ROLE_PAGES] : [getMe()?.role].filter(Boolean));

// ---------- chrome ----------
const logo = () => logoSvg;
const themeBtn = html`<button class="btn sm ghost" data-act="theme" aria-label="Switch between light and dark">◐</button>`;

function renderTop() {
  const me = getMe();
  const s = getState();
  const brand = html`<a class="brand" href="#" aria-label="${BRAND.name} home">${logo()}${BRAND.name}${isDemo() ? html` <span class="chip">Demo</span>` : ''}</a>`;
  if (!me || !s) {
    const demo = isDemo();
    $('#top').innerHTML = str(html`<div class="topin">${brand}
      <nav class="nav pubnav" aria-label="Sections"><button data-act="land.go" data-to="how">How it works</button><button data-act="land.go" data-to="checks">Safety</button><button data-act="land.go" data-to="donor-sec">Our work</button><button data-act="land.go" data-to="faq">Questions</button></nav>
      <div class="tools">${themeBtn}<button class="btn sm ghost" data-act="auth.open" data-t="signin">Sign in</button><button class="btn sm primary" data-act="auth.open" data-t="register">${demo ? 'Join' : 'Join now'}</button></div></div>`);
    return;
  }
  const pages = allowedPages();
  $('#top').innerHTML = str(html`<div class="topin">${brand}
    ${pages.length > 1 ? html`<nav class="nav" aria-label="Pages">${pages.map((k) => html`<button class="${ui.persona === k ? 'active' : ''}" data-act="nav" data-p="${k}" ${ui.persona === k ? 'aria-current="page"' : ''}>${PAGE_NAME[k]}</button>`)}</nav>` : ''}
    <div class="tools">${isOffline() ? html`<span class="chip amber" title="Reconnecting automatically">offline</span>` : ''}
      <button class="linkbtn who" data-act="nav" data-p="account" title="Your account">${me.name.replace(/ \(.*/, '')}</button>
      <button class="btn sm ghost" data-act="logout">Sign out</button>${themeBtn}</div></div>`);
}

// Demo controls live in one small button in the corner; the panel opens on demand.
function renderDock() {
  const dock = $('#dock');
  const s = getState();
  if (!inDemo() || !s) {
    dock.innerHTML = '';
    dock.hidden = true;
    return;
  }
  dock.hidden = false;
  const me = getMe();
  const c = ui.persona === 'courier' && me.role === 'courier' ? s.couriers[ui.courierId] : null;
  const open = !!ui.dockOpen;
  const demoSwitch = ['donor', 'courier', 'hub'].includes(ui.persona);
  const accounts = demoSwitch ? (getConfig().demoAccounts || []).filter((a) => a.role === ui.persona) : [];
  const clockLabel = s.clock.running ? '×' + s.clock.speed : 'paused';
  const fab = html`<button class="fab" data-act="dock.toggle" aria-expanded="${open}" aria-controls="demo-panel">Demo controls <span class="mono"><span id="simclock">${fmtTimeSec(s.clock.now)}</span> · <span id="simspeed">${clockLabel}</span></span></button>`;
  const more = html`<label>Air <select data-chg="sim.ambient" aria-label="Ambient temperature">${[24, 32, 38].map((t) => html`<option value="${t}" ${s.env.ambientC === t ? 'selected' : ''}>${t} C</option>`)}</select></label>
    <label><input type="checkbox" data-chg="sim.apc" ${s.env.autopilot.couriers ? 'checked' : ''}> Automatic couriers</label>
    <label><input type="checkbox" data-chg="sim.aph" ${s.env.autopilot.hubs ? 'checked' : ''}> Automatic hubs</label>
    <label><input type="checkbox" data-chg="sim.offline" ${ui.simOffline ? 'checked' : ''}> Network down</label>
    ${c ? html`<label><input type="checkbox" data-chg="sim.ignore" ${s.env.faults.ignoreCouriers.includes(c.id) ? 'checked' : ''}> ${c.name.split(' ')[0]} ignores offers</label>` : ''}
    <label><input type="checkbox" data-chg="sim.therm" ${s.env.faults.thermometerFails ? 'checked' : ''}> Thermometers fail</label>
    ${me.role === 'ops' ? html`<button class="btn sm" data-act="sim.reset">Reset demo data</button>` : ''}`;
  dock.innerHTML = str(html`${open ? html`<div class="dpanel" id="demo-panel">
      <h4>Time</h4>
      <div class="row"><button class="btn" data-act="sim.toggle">${s.clock.running ? 'Pause' : 'Play'}</button><button class="btn" data-act="sim.step" data-m="5">+5 min</button><button class="btn" data-act="sim.step" data-m="30">+30 min</button></div>
      <label>Speed <select data-chg="sim.speed" aria-label="Clock speed">${[[1, 'Real time'], [5, '×5'], [10, '×10'], [60, '×60'], [300, '×300']].map(([v, t]) => html`<option value="${v}" ${s.clock.speed === v ? 'selected' : ''}>${t}</option>`)}</select></label>
      ${accounts.length ? html`<h4>Acting as</h4><select id="actor" data-chg="actor" aria-label="Demo account">${accounts.map((a) => html`<option value="${a.email}" ${a.email === me.email ? 'selected' : ''}>${a.name.replace(/ \(.*/, '')}</option>`)}</select>` : ''}
      <details class="fold" ${ui.dockMore ? 'open' : ''}><summary data-act="dock.more">Conditions and faults</summary><div class="stack tight">${more}</div></details>
    </div>` : ''}${fab}`);
}

function renderFoot() {
  const cfg = getConfig();
  const out = !getMe();
  $('#foot').innerHTML = str(html`<div class="footin">
    <div class="foot-top"><a class="foot-brand" href="#" aria-label="${BRAND.name} home">${logo()}<span>${BRAND.name}</span></a>
      <p>${out ? 'Surplus food, collected safely and delivered to verified hubs.' : 'Surplus food rescue.'}</p></div>
    <div class="foot-cols">
      <div><h4>Contact</h4><p>${cfg?.operatorName ? html`Run by ${cfg.operatorName}.<br>` : ''}${cfg?.contactEmail ? html`<a href="mailto:${cfg.contactEmail}">${cfg.contactEmail}</a>` : 'Contact details are set by the operator.'}</p>${isDemo() ? html`<p class="small">Demo with made-up data.</p>` : ''}</div>
      <div><h4>Explore</h4><ul>${out ? html`<li><button class="linkbtn plain" data-act="land.go" data-to="how">How it works</button></li><li><button class="linkbtn plain" data-act="land.go" data-to="checks">Safety checks</button></li><li><button class="linkbtn plain" data-act="land.go" data-to="faq">Questions</button></li>` : html`<li><a href="#account">Your account</a></li>`}</ul></div>
      <div><h4>Resources</h4><ul><li><a href="#privacy">Privacy</a></li><li><a href="#terms">Terms of use</a></li></ul></div>
    </div></div>`);
}

// ---------- render loop ----------
function inputFocused() {
  const ae = document.activeElement;
  return ae && viewEl.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && ae.type !== 'checkbox' && ae.type !== 'file';
}
const currentView = () => (publicPage() === 'account' && getMe() ? account : getMe() ? views[ui.persona] || home : auth);

function renderView(force = false) {
  if (!force && inputFocused()) { pending = true; return; }
  pending = false;
  const s = getState();
  const y = window.scrollY;
  viewEl.classList.toggle('bleed', !getMe() && !publicPage());
  // a re-render must not snap open "details" sections shut: remember which are open (by their title) and reopen them
  const openFolds = new Set([...viewEl.querySelectorAll('details[open] > summary')].map((x) => x.textContent.trim()));
  try {
    const pub = publicPage();
    if (pub === 'privacy' || pub === 'terms') viewEl.innerHTML = str(legal.render(pub));
    else if (pub === 'account' && getMe()) viewEl.innerHTML = str(account.render());
    else if (!getMe()) viewEl.innerHTML = str(auth.render());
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
  for (const d of viewEl.querySelectorAll('details')) if (openFolds.has(d.querySelector('summary')?.textContent.trim())) d.open = true;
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
    renderFoot();
    if (!dockFocused()) renderDock();
    renderView();
    updateLive();
  };
  raf = requestAnimationFrame(run);
  renderTimer = setTimeout(run, 100);
}

subscribe((kind) => {
  if (kind === 'auth') { onAuth(); if (!getMe()) loadStats().then(() => scheduleRender()); scheduleRender(); }
  else if (kind === 'data') scheduleRender();
  else if (kind === 'online') { courier.syncAll(); scheduleRender(); }
  else { updateCountdowns(); updateLive(); }
});

// ---------- navigation ----------
function onAuth() {
  document.activeElement?.blur?.(); // a focused sign-in field must not hold back the first render of the signed-in screen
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
  if (!views[p] || p === 'auth') p = inDemo() ? 'home' : me.role;
  if (p === 'home' && !inDemo()) p = me.role;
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
window.addEventListener('hashchange', () => { if (publicPage()) { window.scrollTo(0, 0); return scheduleRender(); } setPersona(location.hash.slice(1)); });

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
  'dock.toggle': () => { ui.dockOpen = !ui.dockOpen; saveUi(); renderDock(); },
  'dock.more': (el, ev) => { ev.preventDefault(); ui.dockMore = !ui.dockMore; saveUi(); renderDock(); },
  nav: (el) => { if (location.hash.slice(1) === el.dataset.p) setPersona(el.dataset.p); else location.hash = el.dataset.p; },
  theme: () => {
    const root = document.documentElement;
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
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
  if (!getMe()) await loadStats();
  const me = getMe();
  const want = location.hash.slice(1);
  if (me) {
    ui.persona = allowedPages().includes(want) ? want : allowedPages().includes(ui.persona) ? ui.persona : me.role;
    history.replaceState(null, '', '#' + ui.persona);
  }
  saveUi();
  renderTop();
  renderFoot();
  renderDock();
  renderView(true);
  updateLive();
  startPolling();
  setInterval(advance, 1000);
}
boot();
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
window.__app = { getState, getMe, ui, views };
