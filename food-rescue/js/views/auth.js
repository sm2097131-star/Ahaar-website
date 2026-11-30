// Signed-out screen: sign in, create an account (donor / courier / hub), and one-click demo personas in demo mode.
import { html } from '../util.js';
import { BRAND } from '../config.js';
import { ui } from '../ui/state.js';
import { registerActions, toast } from '../ui/dom.js';
import { banner } from '../ui/components.js';
import { getConfig, login, demoLogin, register, refresh } from '../store.js';

const dr = () => (ui.draft.auth ||= { tab: 'signin', role: 'donor' });
const ROLE_LABEL = { donor: 'Donor', courier: 'Courier', hub: 'Hub', ops: 'Ops' };
const HUB_TYPES = [['night_shelter', 'Night shelter'], ['ngo_kitchen', 'NGO community kitchen'], ['childcare_institution', "Children's home (sealed food only)"], ['hospital_kitchen', 'Hospital attendant kitchen'], ['community_fridge', 'Staffed community fridge']];

const input = (id, label, bind, { type = 'text', ph = '', ac = '', attrs = '' } = {}) => html`<div class="field"><label for="${id}">${label}</label><input id="${id}" type="${type}" data-bind="auth.${bind}" value="${dr()[bind] ?? ''}" placeholder="${ph}" autocomplete="${ac || 'off'}" ${attrs}></div>`;
const check = (bind, label, dflt = false) => html`<label class="check"><input type="checkbox" data-bind="auth.${bind}" data-type="bool" ${dr()[bind] ?? dflt ? 'checked' : ''}><span>${label}</span></label>`;

function locationFields() {
  return html`<div class="cols2">${input('a-lat', 'Latitude', 'lat', { type: 'number', ph: 'e.g. 18.5204', attrs: 'step="any"' })}${input('a-lng', 'Longitude', 'lng', { type: 'number', ph: 'e.g. 73.8567', attrs: 'step="any"' })}</div>
    <div class="row" style="margin-bottom:8px"><button type="button" class="btn sm" data-act="auth.locate">Use my current location</button><span class="small muted">Left empty, the city centre is used. Dispatch distances and geofences depend on this point.</span></div>`;
}

function roleFields(role) {
  if (role === 'donor') {
    return html`${input('a-name', 'Name of the household, shop or firm', 'name', { ac: 'organization' })}
      <div class="cols2"><div class="field"><label for="a-type">Type</label><select id="a-type" data-bind="auth.type"><option value="household" ${dr().type !== 'small_firm' ? 'selected' : ''}>Household</option><option value="small_firm" ${dr().type === 'small_firm' ? 'selected' : ''}>Small firm / shop</option></select></div>
        ${input('a-loc', 'Locality', 'locality', { ph: 'e.g. Kothrud', ac: 'address-level2' })}</div>
      ${input('a-addr', 'Address (optional)', 'address', { ac: 'street-address' })}${locationFields()}
      <p class="small muted">New donors start as Tier 2: factory-sealed, labelled packaged food only. A licensed kitchen can be upgraded to Tier 1 by ops after checking its FSSAI licence.</p>`;
  }
  if (role === 'courier') {
    return html`${input('a-name', 'Your name', 'name', { ac: 'name' })}
      <div class="cols2"><div class="field"><label for="a-veh">Vehicle</label><select id="a-veh" data-bind="auth.vehicle"><option value="bike" ${dr().vehicle !== 'three_wheeler' && dr().vehicle !== 'van' ? 'selected' : ''}>Bike</option><option value="three_wheeler" ${dr().vehicle === 'three_wheeler' ? 'selected' : ''}>Three-wheeler</option><option value="van" ${dr().vehicle === 'van' ? 'selected' : ''}>Mini-van</option></select></div>
        ${input('a-cap', 'Carrying capacity (kg)', 'capacityKg', { type: 'number', ph: '15', attrs: 'min="5" max="1000"' })}</div>
      ${check('hasKit', 'I have a contactless IR thermometer')}${check('hasInsulated', 'I have an insulated food box')}${locationFields()}
      <p class="small muted">Couriers start as volunteers. Ops approves your account after the hygiene module; offers begin once you are approved.</p>`;
  }
  return html`${input('a-name', 'Hub name', 'name', { ac: 'organization' })}
    <div class="cols2"><div class="field"><label for="a-htype">Type</label><select id="a-htype" data-bind="auth.type">${HUB_TYPES.map(([k, t]) => html`<option value="${k}" ${dr().type === k ? 'selected' : ''}>${t}</option>`)}</select></div>
      ${input('a-loc', 'Locality', 'locality', { ph: 'e.g. Deccan', ac: 'address-level2' })}</div>
    <div class="cols2">${input('a-cap', 'Portions you can take per day', 'portionsPerDay', { type: 'number', ph: '150', attrs: 'min="10"' })}${input('a-hours', 'Opening hours', 'hours', { ph: '18:00 - 23:00' })}</div>
    <div class="cols2">${input('a-darpan', 'NGO Darpan ID', 'ngoDarpanId')}${input('a-fssai', 'FSSAI registration no.', 'fssaiReg')}</div>
    ${check('twelveA', 'We hold 12A registration')}${check('eightyG', 'We hold 80G registration')}${check('canReheat', 'We can reheat cooked food to 74 C', true)}${check('coldRoom', 'We have a cold room / fridge')}${check('vegOnly', 'Vegetarian food only')}${locationFields()}
    <p class="small muted">A new hub starts closed. Ops checks the registrations and visits the site before you can open for deliveries.</p>`;
}

export function render() {
  const cfg = getConfig();
  const d = dr();
  const demo = cfg?.mode === 'demo';
  const byRole = {};
  for (const a of cfg?.demoAccounts || []) (byRole[a.role] ||= []).push(a);
  const registering = d.tab === 'register';
  return html`<div class="stack authwrap">
    <section class="hero"><h1>${BRAND.name}: safe surplus food, delivered to verified hubs</h1>
      <p class="muted">Hotels, canteens and households list surplus food. Dispatch finds a courier, the courier runs a mandatory safety scan at the door, and a verified hub confirms receipt. Every handover goes into a tamper-evident record.</p></section>
    <div class="grid2">
      <section class="card"><div class="seg" role="tablist"><button role="tab" class="${registering ? '' : 'on'}" data-act="auth.tab" data-t="signin">Sign in</button>${cfg?.openRegistration === false ? '' : html`<button role="tab" class="${registering ? 'on' : ''}" data-act="auth.tab" data-t="register">Create account</button>`}</div>
        ${registering ? html`<form class="stack" data-form="register" style="margin-top:12px" autocomplete="on">
            <div class="seg" role="group" aria-label="I am a">${['donor', 'courier', 'hub'].map((r) => html`<button type="button" class="${d.role === r ? 'on' : ''}" data-act="auth.role" data-r="${r}">${ROLE_LABEL[r]}</button>`)}</div>
            ${roleFields(d.role)}
            <div class="cols2">${input('a-email', 'Email', 'email', { type: 'email', ac: 'email' })}${input('a-pw', 'Password (8+ characters)', 'password', { type: 'password', ac: 'new-password' })}</div>
            <div id="autherr"></div>
            <button class="btn primary block" type="submit" data-act="auth.register">Create ${ROLE_LABEL[d.role].toLowerCase()} account</button></form>`
          : html`<form class="stack" data-form="signin" style="margin-top:12px" autocomplete="on">
            ${input('s-email', 'Email', 'email', { type: 'email', ac: 'username' })}${input('s-pw', 'Password', 'password', { type: 'password', ac: 'current-password' })}
            <div id="autherr"></div>
            <button class="btn primary block" type="submit" data-act="auth.signin">Sign in</button></form>`}
      </section>
      ${demo ? html`<section class="card soft"><h3>Try it as a demo persona</h3>
        <p class="small muted">Demo mode: fictional businesses and people, a simulated clock and autopilot couriers and hubs. One click signs you in as that persona (password for all: <span class="mono">${cfg.demoPassword}</span>).</p>
        ${['donor', 'courier', 'hub', 'ops'].map((r) => (byRole[r] ? html`<h4 style="margin:10px 0 4px">${ROLE_LABEL[r]}</h4><div class="row">${byRole[r].map((a) => html`<button class="btn sm" data-act="auth.demo" data-email="${a.email}">${a.name.replace(/ \(.*/, '')}</button>`)}</div>` : ''))}
      </section>` : html`<section class="card soft"><h3>How it works</h3><ol class="small"><li><strong>Donors</strong> list surplus and accept a truthful declaration.</li><li><strong>Couriers</strong> accept offers and complete a five-step safety gate before taking custody.</li><li><strong>Hubs</strong> inspect on arrival and confirm with a one-time code.</li><li><strong>Ops</strong> reviews flagged cases and approves new couriers, hubs and kitchens.</li></ol>
        ${banner('warn', 'The custody record is an evidence trail. It does not transfer legal liability.', 'Read this.')}</section>`}
    </div></div>`;
}

export const onInput = () => {};

function showError(msg) {
  const el = document.getElementById('autherr');
  if (el) el.innerHTML = msg ? `<div class="banner bad" role="alert">${msg.replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' })[c])}</div>` : '';
  if (msg) toast(msg, 'bad');
}

const REGISTER_FIELDS = ['name', 'type', 'locality', 'address', 'lat', 'lng', 'vehicle', 'capacityKg', 'hasKit', 'hasInsulated', 'portionsPerDay', 'hours', 'ngoDarpanId', 'fssaiReg', 'twelveA', 'eightyG', 'canReheat', 'coldRoom', 'vegOnly'];

registerActions({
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
    const r = await login(d.email, d.password);
    el.disabled = false;
    if (r.error) showError(r.error.message); else d.password = '';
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
