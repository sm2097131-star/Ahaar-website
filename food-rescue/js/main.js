// Bootstrap: top bar, persona routing, simulation dock, render loop, event delegation.
import { html, str, fmtTimeSec, fmtDur, MIN } from './util.js';
import { BRAND } from './config.js';
import { getState, subscribe, advance, mutate, stepBy, resetAll, refresh } from './store.js';
import { ui, saveUi, setPath } from './ui/state.js';
import { actions, registerActions, toast } from './ui/dom.js';
import * as home from './views/home.js';
import * as donor from './views/donor.js';
import * as courier from './views/courier.js';
import * as hub from './views/hub.js';
import * as ops from './views/ops.js';
import { SCENARIOS } from './sim.js';

const views = { home, donor, courier, hub, ops };
const PERSONAS = [['home', 'Overview'], ['donor', 'Donor'], ['courier', 'Courier'], ['hub', 'Hub'], ['ops', 'Ops']];
const $ = (s) => document.querySelector(s);
const viewEl = $('#view');
let pending = false;
let raf = 0;

// ---------- chrome ----------
function actorOptions(s) {
  if (ui.persona === 'donor') return Object.values(s.donors).map((d) => [d.id, `${d.name} (Tier ${d.tier})`, ui.donorId]);
  if (ui.persona === 'courier') return Object.values(s.couriers).filter((c) => !c.virtual && c.class !== 'aggregator').map((c) => [c.id, c.name, ui.courierId]);
  if (ui.persona === 'hub') return Object.values(s.hubs).map((h) => [h.id, h.name, ui.hubId]);
  return [];
}

function renderTop() {
  const s = getState();
  const opts = actorOptions(s);
  $('#top').innerHTML = str(html`<div class="topin">
    <div class="brand"><svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="var(--green)"/><path d="M8 17h16a8 8 0 0 1-16 0z" fill="#fff"/><path d="M10 14c1-3 3-4 6-4s5 1 6 4" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/><circle cx="16" cy="8" r="1.6" fill="var(--saffron)"/></svg><div>${BRAND.name}<small>Prototype · fictional data</small></div></div>
    <nav class="nav" aria-label="Role">${PERSONAS.map(([k, t]) => html`<button class="${ui.persona === k ? 'active' : ''}" data-act="nav" data-p="${k}" ${ui.persona === k ? 'aria-current="page"' : ''}>${t}</button>`)}</nav>
    <div class="tools">${opts.length ? html`<label class="small muted" for="actor">Acting as</label><select id="actor" data-chg="actor">${opts.map(([id, name, cur]) => html`<option value="${id}" ${id === cur ? 'selected' : ''}>${name}</option>`)}</select>` : ''}
      <span class="simchip" title="Simulated clock (IST)"><b id="simclock">${fmtTimeSec(s.clock.now)}</b> · <span id="simspeed">${s.clock.running ? '×' + s.clock.speed : 'paused'}</span></span>
      <button class="btn sm ghost" data-act="theme" aria-label="Toggle dark mode">◐</button></div></div>`);
}

function renderDock() {
  const s = getState();
  const c = ui.persona === 'courier' ? s.couriers[ui.courierId] : null;
  const open = ui.dockOpen ?? !matchMedia('(max-width: 700px)').matches;
  const clock = html`<span class="lab">Clock</span>
    <button class="btn" data-act="sim.toggle" aria-label="${s.clock.running ? 'Pause' : 'Play'}">${s.clock.running ? '⏸ Pause' : '▶ Play'}</button>
    <button class="btn" data-act="sim.step" data-m="5">+5 min</button>`;
  const toggle = html`<button class="btn" data-act="dock.toggle" aria-expanded="${open}" aria-controls="dock">${open ? 'Hide controls ▾' : 'Simulation controls ▴'}</button>`;
  $('#dock').innerHTML = str(open ? html`<div class="dockin">${clock}
    <label>Speed <select data-chg="sim.speed" aria-label="Clock speed">${[[1, '×1 (real time)'], [5, '×5'], [10, '×10'], [60, '×60'], [300, '×300']].map(([v, t]) => html`<option value="${v}" ${s.clock.speed === v ? 'selected' : ''}>${t}</option>`)}</select></label>
    <button class="btn" data-act="sim.step" data-m="30">+30 min</button>
    <span class="lab">Conditions</span>
    <label>Air <select data-chg="sim.ambient" aria-label="Ambient temperature">${[24, 32, 38].map((t) => html`<option value="${t}" ${s.env.ambientC === t ? 'selected' : ''}>${t} C</option>`)}</select></label>
    <label><input type="checkbox" data-chg="sim.apc" ${s.env.autopilot.couriers ? 'checked' : ''}> Auto couriers</label>
    <label><input type="checkbox" data-chg="sim.aph" ${s.env.autopilot.hubs ? 'checked' : ''}> Auto hubs</label>
    <label><input type="checkbox" data-chg="sim.offline" ${s.env.offline ? 'checked' : ''}> Network down</label>
    ${c ? html`<label><input type="checkbox" data-chg="sim.ignore" ${s.env.faults.ignoreCouriers.includes(c.id) ? 'checked' : ''}> ${c.name.split(' ')[0]} ignores offers</label>` : ''}
    <label><input type="checkbox" data-chg="sim.therm" ${s.env.faults.thermometerFails ? 'checked' : ''}> Thermometers fail</label>
    <button class="btn" data-act="sim.reset">Reset demo</button>${toggle}</div>` : html`<div class="dockin">${clock}${toggle}${s.env.offline ? html`<span class="chip amber">network down</span>` : ''}</div>`);
  document.body.style.paddingBottom = $('#dock').offsetHeight + 12 + 'px';
}

// ---------- render loop ----------
function inputFocused() {
  const ae = document.activeElement;
  return ae && viewEl.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && ae.type !== 'checkbox' && ae.type !== 'file';
}

function renderView(force = false) {
  if (!force && inputFocused()) { pending = true; return; }
  pending = false;
  const s = getState();
  const v = views[ui.persona];
  const y = window.scrollY;
  viewEl.innerHTML = str(v.render(s));
  v.afterRender?.(s);
  updateCountdowns();
  window.scrollTo(0, y);
}

function updateCountdowns() {
  const now = getState().clock.now;
  for (const el of document.querySelectorAll('[data-cd]')) {
    const left = Number(el.dataset.cd) - now;
    el.textContent = fmtDur(left);
    el.classList.toggle('bad', left < 0);
    el.classList.toggle('warn', left >= 0 && left < 10 * MIN);
  }
  const s = getState();
  const clk = $('#simclock');
  if (clk) clk.textContent = fmtTimeSec(s.clock.now);
  const sp = $('#simspeed');
  if (sp) sp.textContent = s.clock.running ? '×' + s.clock.speed : 'paused';
}

function updateLive() {
  const s = getState();
  const parts = views[ui.persona].liveParts?.(s);
  if (!parts) return;
  for (const [name, tpl] of Object.entries(parts)) {
    const el = document.querySelector(`[data-live="${name}"]`);
    if (!el) continue;
    const next = str(tpl);
    if (el.__last !== next) { el.innerHTML = next; el.__last = next; }
  }
}

function scheduleRender() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => { renderTop(); if (!dockFocused()) renderDock(); renderView(); updateLive(); });
}
const dockFocused = () => { const ae = document.activeElement; return ae && $('#dock').contains(ae) && ae.tagName === 'SELECT'; };

subscribe((kind) => {
  if (kind === 'data') scheduleRender();
  else { updateCountdowns(); updateLive(); }
});

// ---------- persona routing ----------
function setPersona(p) {
  if (!views[p]) p = 'home';
  ui.persona = p;
  saveUi();
  mutate((s) => {
    s.env.manual = { courier: p === 'courier' ? ui.courierId : null, hub: p === 'hub' ? ui.hubId : null };
    if ((p === 'courier' || p === 'hub') && s.clock.running && s.clock.speed > 1 && !s.env.slowedFor?.[p]) {
      s.clock.speed = 1;
      (s.env.slowedFor ||= {})[p] = true;
      queueMicrotask(() => toast('Clock set to ×1 so you can act in real time. Use +5 min, +30 min or the speed menu to move faster.', 'info'));
    }
  });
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
    views[ui.persona].onInput?.(t);
  } else if (t.dataset.bindUi) views[ui.persona].onInput?.(t);
}
document.addEventListener('focusout', () => { setTimeout(() => { if (pending && !inputFocused()) renderView(); }, 250); });

registerActions({
  'dock.toggle': () => { ui.dockOpen = !(ui.dockOpen ?? !matchMedia('(max-width: 700px)').matches); saveUi(); renderDock(); },
  nav: (el) => { if (location.hash.slice(1) === el.dataset.p) setPersona(el.dataset.p); else location.hash = el.dataset.p; },
  theme: () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    ui.theme = root.dataset.theme;
    saveUi();
  },
  actor: (el) => {
    if (ui.persona === 'donor') { ui.donorId = el.value; ui.listingId = null; ui.draft.listing = null; ui.draft.t2 = null; }
    if (ui.persona === 'courier') { ui.courierId = el.value; ui.draft.courier = null; }
    if (ui.persona === 'hub') { ui.hubId = el.value; ui.draft.hub = null; }
    saveUi();
    setPersona(ui.persona);
  },
  'sim.toggle': () => mutate((s) => { s.clock.running = !s.clock.running; }),
  'sim.speed': (el) => mutate((s) => { s.clock.speed = Number(el.value); }),
  'sim.step': (el) => stepBy(Number(el.dataset.m) * MIN),
  'sim.ambient': (el) => mutate((s) => { s.env.ambientC = Number(el.value); }),
  'sim.apc': (el) => mutate((s) => { s.env.autopilot.couriers = el.checked; }),
  'sim.aph': (el) => mutate((s) => { s.env.autopilot.hubs = el.checked; }),
  'sim.therm': (el) => mutate((s) => { s.env.faults.thermometerFails = el.checked; }),
  'sim.offline': (el) => {
    mutate((s) => { s.env.offline = el.checked; });
    if (!el.checked) courier.syncAll();
  },
  'sim.ignore': (el) => mutate((s) => {
    const list = s.env.faults.ignoreCouriers;
    const i = list.indexOf(ui.courierId);
    if (el.checked && i < 0) list.push(ui.courierId);
    if (!el.checked && i >= 0) list.splice(i, 1);
  }),
  'sim.reset': () => { resetAll(); ui.listingId = null; ui.opsListingId = null; ui.draft = { listing: null, t2: null }; saveUi(); toast('Demo data reset.', 'info'); setPersona(ui.persona); },
});

// ---------- go ----------
if (ui.theme) document.documentElement.dataset.theme = ui.theme;
const start = location.hash.slice(1);
if (views[start]) ui.persona = start;
else location.hash = ui.persona;
setPersona(ui.persona);
renderTop(); renderDock(); renderView(true); updateLive();
setInterval(() => advance(1000), 1000);
window.__app = { getState, ui, views };
