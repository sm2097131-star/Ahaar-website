// Signed-out screen: sign in, create an account (donor / courier / hub), and one-click demo personas in demo mode.
import { html } from '../util.js';
import { BRAND } from '../config.js';
import { ui } from '../ui/state.js';
import { registerActions, toast } from '../ui/dom.js';
import { render as landing } from './landing.js';
import { getConfig, getStats, login, demoLogin, register, refresh } from '../store.js';

const dr = () => (ui.draft.auth ||= { tab: 'signin', role: 'donor' });
const ROLE_LABEL = { donor: 'Donor', courier: 'Courier', hub: 'Hub', ops: 'Ops' };
const ROLE_HINT = { donor: 'gives food', courier: 'delivers it', hub: 'receives it', ops: 'oversees' };
const HUB_TYPES = [['night_shelter', 'Night shelter'], ['ngo_kitchen', 'NGO community kitchen'], ['childcare_institution', "Children's home (sealed food only)"], ['hospital_kitchen', 'Hospital attendant kitchen'], ['community_fridge', 'Staffed community fridge']];

const input = (id, label, bind, { type = 'text', ph = '', ac = '', attrs = '' } = {}) => html`<div class="field"><label for="${id}">${label}</label><input id="${id}" type="${type}" data-bind="auth.${bind}" value="${dr()[bind] ?? ''}" placeholder="${ph}" autocomplete="${ac || 'off'}" ${attrs}></div>`;
const check = (bind, label, dflt = false) => html`<label class="check"><input type="checkbox" data-bind="auth.${bind}" data-type="bool" ${dr()[bind] ?? dflt ? 'checked' : ''}><span>${label}</span></label>`;

function locationFields() {
  return html`<div class="cols2">${input('a-lat', 'Latitude', 'lat', { type: 'number', ph: 'e.g. 18.5204', attrs: 'step="any"' })}${input('a-lng', 'Longitude', 'lng', { type: 'number', ph: 'e.g. 73.8567', attrs: 'step="any"' })}</div>
    <div class="row"><button type="button" class="btn sm" data-act="auth.locate">Use my current location</button><span class="small muted">Left empty, the city centre is used.</span></div>`;
}
const more = (title, body) => html`<details class="fold"><summary>${title}</summary>${body}</details>`;
const sel = (id, label, bind, options, current) => html`<div class="field"><label for="${id}">${label}</label><select id="${id}" data-bind="auth.${bind}">${options.map(([k, t]) => html`<option value="${k}" ${current === k ? 'selected' : ''}>${t}</option>`)}</select></div>`;

function roleFields(role) {
  const d = dr();
  if (role === 'donor') {
    return html`${input('a-name', 'Name of the household, shop or firm', 'name', { ac: 'organization' })}
      <div class="cols2">${sel('a-type', 'Type', 'type', [['household', 'Household'], ['small_firm', 'Small firm or shop']], d.type === 'small_firm' ? 'small_firm' : 'household')}${input('a-loc', 'Area', 'locality', { ph: 'e.g. Kothrud', ac: 'address-level2' })}</div>
      ${more('Address and location (optional)', html`${input('a-addr', 'Address', 'address', { ac: 'street-address' })}${locationFields()}`)}
      <p class="small muted">New donors can share factory-sealed, labelled food. A licensed kitchen can be upgraded by ops.</p>`;
  }
  if (role === 'courier') {
    return html`${input('a-name', 'Your name', 'name', { ac: 'name' })}
      <div class="cols2">${sel('a-veh', 'Vehicle', 'vehicle', [['bike', 'Bike'], ['three_wheeler', 'Three-wheeler'], ['van', 'Mini-van']], d.vehicle || 'bike')}${input('a-cap', 'Carrying capacity (kg)', 'capacityKg', { type: 'number', ph: '15', attrs: 'min="5" max="1000"' })}</div>
      ${check('hasKit', 'I have a contactless IR thermometer')}${check('hasInsulated', 'I have an insulated food box')}
      ${more('Location (optional)', locationFields())}
      <p class="small muted">Ops approves new couriers after the hygiene module. Offers start once you are approved.</p>`;
  }
  return html`${input('a-name', 'Hub name', 'name', { ac: 'organization' })}
    <div class="cols2">${sel('a-htype', 'Type', 'type', HUB_TYPES, d.type || HUB_TYPES[0][0])}${input('a-loc', 'Area', 'locality', { ph: 'e.g. Deccan', ac: 'address-level2' })}</div>
    <div class="cols2">${input('a-cap', 'Portions per day', 'portionsPerDay', { type: 'number', ph: '150', attrs: 'min="10"' })}${input('a-hours', 'Opening hours', 'hours', { ph: '18:00 - 23:00' })}</div>
    ${more('Registrations and facilities', html`<div class="cols2">${input('a-darpan', 'NGO Darpan ID', 'ngoDarpanId')}${input('a-fssai', 'FSSAI registration no.', 'fssaiReg')}</div>
      ${check('twelveA', 'We hold 12A registration')}${check('eightyG', 'We hold 80G registration')}${check('canReheat', 'We can reheat cooked food to 74 C', true)}${check('coldRoom', 'We have a cold room or fridge')}${check('vegOnly', 'Vegetarian food only')}${locationFields()}`)}
    <p class="small muted">A new hub starts closed. Ops checks the registrations and visits before you can open.</p>`;
}

// The sign-in / sign-up form, shown in a dialog over the front page.
function dialog(cfg) {
  const d = dr();
  const demo = cfg?.mode === 'demo';
  const byRole = {};
  for (const a of cfg?.demoAccounts || []) (byRole[a.role] ||= []).push(a);
  const registering = d.tab === 'register';
  const canRegister = cfg?.openRegistration !== false;
  return html`<div class="modal"><div class="modal-bg" data-act="auth.close"></div>
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="auth-h">
      <button class="modal-x" data-act="auth.close" aria-label="Close">&times;</button>
      ${registering ? html`<h2 id="auth-h">Create an account</h2><form class="stack" data-form="register" autocomplete="on">
          <div class="seg" role="group" aria-label="I am a">${['donor', 'courier', 'hub'].map((r) => html`<button type="button" class="${d.role === r ? 'on' : ''}" data-act="auth.role" data-r="${r}">${ROLE_LABEL[r]}</button>`)}</div>
          ${roleFields(d.role)}
          ${input('a-email', 'Email', 'email', { type: 'email', ac: 'email' })}${input('a-pw', 'Password (8 or more characters)', 'password', { type: 'password', ac: 'new-password' })}
          <p class="small muted" style="margin:0">By creating an account you agree to the <a href="#terms">terms</a> and the <a href="#privacy">privacy notice</a>.</p>
          <div id="autherr"></div>
          <button class="btn primary block" type="submit" data-act="auth.register">Create account</button></form>`
        : html`<h2 id="auth-h">Sign in</h2><form class="stack" data-form="signin" autocomplete="on">
          ${input('s-email', 'Email', 'email', { type: 'email', ac: 'username' })}${input('s-pw', 'Password', 'password', { type: 'password', ac: 'current-password' })}
          ${d.needCode ? html`<div class="banner info">Two-step sign-in is on for this account.</div>${input('s-code', 'Code from your authenticator app', 'code', { ac: 'one-time-code', attrs: 'inputmode="numeric" maxlength="8"' })}` : ''}
          <div id="autherr"></div>
          <button class="btn primary block" type="submit" data-act="auth.signin">Sign in</button></form>`}
      ${canRegister ? html`<p class="small muted" style="margin:16px 0 0;text-align:center">${registering ? 'Already have an account?' : 'New here?'} <button type="button" class="linkbtn" data-act="auth.tab" data-t="${registering ? 'signin' : 'register'}">${registering ? 'Sign in' : 'Create an account'}</button></p>` : ''}
      ${demo && !registering ? html`<div class="divider">or look around with made-up data</div>
        <div class="demogrid">${['donor', 'courier', 'hub', 'ops'].map((r) => (byRole[r] ? html`<button class="btn" data-act="auth.demo" data-email="${byRole[r][0].email}"><strong>${ROLE_LABEL[r]}</strong><small>${ROLE_HINT[r]}</small></button>` : ''))}</div>` : ''}
    </div></div>`;
}

export function render() {
  const cfg = getConfig();
  return html`${landing({ cfg, stats: getStats() })}${dr().open ? dialog(cfg) : ''}`;
}

export const onInput = () => {};

function showError(msg) {
  const el = document.getElementById('autherr');
  if (el) el.innerHTML = msg ? `<div class="banner bad" role="alert">${msg.replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' })[c])}</div>` : '';
  if (msg) toast(msg, 'bad');
}

const REGISTER_FIELDS = ['name', 'type', 'locality', 'address', 'lat', 'lng', 'vehicle', 'capacityKg', 'hasKit', 'hasInsulated', 'portionsPerDay', 'hours', 'ngoDarpanId', 'fssaiReg', 'twelveA', 'eightyG', 'canReheat', 'coldRoom', 'vegOnly'];

registerActions({
  'auth.open': (el) => {
    const d = dr();
    d.open = true;
    if (el.dataset.t) d.tab = el.dataset.t;
    if (el.dataset.r) { d.role = el.dataset.r; d.type = undefined; }
    refresh();
    setTimeout(() => document.querySelector('.modal input')?.focus(), 60);
  },
  'auth.close': () => { dr().open = false; dr().needCode = false; dr().code = ''; refresh(); },
  'auth.tab': (el) => { dr().tab = el.dataset.t; refresh(); },
  'auth.role': (el) => { dr().role = el.dataset.r; dr().type = undefined; refresh(); },
  'auth.locate': () => {
    if (!navigator.geolocation) return toast('This device has no location service.', 'bad');
    navigator.geolocation.getCurrentPosition(
      (p) => { dr().lat = Number(p.coords.latitude.toFixed(6)); dr().lng = Number(p.coords.longitude.toFixed(6)); refresh(); },
      (e) => toast('Could not get your location: ' + e.message, 'bad'),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  },
  'auth.signin': async (el, ev) => {
    ev.preventDefault();
    const d = dr();
    if (!d.email || !d.password) return showError('Enter your email and password.');
    el.disabled = true;
    const r = await login(d.email, d.password, d.needCode ? d.code : undefined);
    el.disabled = false;
    if (r.error?.code === 'TOTP_REQUIRED') { d.needCode = true; d.code = ''; return refresh(); }
    if (r.error) showError(r.error.message); else { d.password = ''; d.code = ''; d.needCode = false; }
  },
  'auth.demo': async (el) => {
    const r = await demoLogin(el.dataset.email);
    if (r.error) toast(r.error.message, 'bad');
  },
  'auth.register': async (el, ev) => {
    ev.preventDefault();
    const d = dr();
    if (!d.email || !d.password) return showError('Enter an email and a password.');
    const payload = { role: d.role, email: d.email, password: d.password };
    for (const k of REGISTER_FIELDS) if (d[k] !== undefined && d[k] !== '') payload[k] = d[k];
    el.disabled = true;
    const r = await register(payload);
    el.disabled = false;
    if (r.error) showError(r.error.message); else { d.password = ''; toast('Account created. Welcome to Ahaar.', 'good'); }
  },
});

// Escape closes the dialog
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && ui.draft.auth?.open) { ui.draft.auth.open = false; refresh(); }
});
