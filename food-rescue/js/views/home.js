import { html, raw } from '../util.js';
import { registerActions, toast } from '../ui/dom.js';
import { ui, saveUi } from '../ui/state.js';
import { getConfig, getMe, isDemo, sim } from '../store.js';
import { banner } from '../ui/components.js';
import { LS } from '../engine/statemachine.js';
import { BRAND } from '../config.js';

// counts come from the server, so they cover every listing and not only the ones this user may open
const count = (s, ...st) => st.reduce((n, k) => n + (s.pipeline?.[k] || 0), 0);
const ROLE_OPEN = { donor: 'Open Donor app', courier: 'Open Courier app', hub: 'Open Hub app', ops: 'Open Ops console' };

export function render(s) {
  const demo = isDemo() && !!getMe()?.demo;
  const scenarios = getConfig()?.scenarios || [];
  const nodes = [
    ['Triage / review', count(s, LS.REVIEW), 'Rules + AI triage', false],
    ['Dispatch queue', count(s, LS.QUEUED, LS.OFFERED), 'Offers, 2-min timeout', false],
    ['Assigned', count(s, LS.ASSIGNED, LS.EN_ROUTE), 'Courier on the way', false],
    ['Pickup gate', count(s, LS.AT_PICKUP), '5 steps + OTP', false],
    ['In transit', count(s, LS.IN_TRANSIT), 'Courier custody', false],
    ['At hub', count(s, LS.AT_HUB), 'Geofence + QR + OTP', false],
    ['Delivered', count(s, LS.DELIVERED, LS.CLOSED), 'Records locked', false],
    ['Diverted', count(s, LS.ABORTED), 'Composting / biogas', true],
  ];
  return html`<div class="stack">
    <section class="hero">
      <h1>${BRAND.name}: safe surplus food, delivered to verified hubs</h1>
      <p class="muted">A hyperlocal dispatch platform for Indian cities. Food moves from licensed kitchens to verified hubs inside a strict time and temperature window. Every handover is logged in a tamper-evident chain, and nobody films beneficiaries.</p>
      <div class="row">${demo ? html`<button class="btn primary" data-act="home.scenario" data-id="happy">Run the main demo</button>` : ''}
        ${(demo ? ['donor', 'courier', 'hub', 'ops'] : [getMe().role]).map((p) => html`<button class="btn ${demo ? '' : 'primary'}" data-act="home.go" data-p="${p}">${ROLE_OPEN[p]}</button>`)}</div>
    </section>

    ${banner('warn', html`The custody record (timestamps, temperatures, OTPs, hash-chained log, Schedule-II record) is an <strong>evidence trail</strong>. It does <strong>not</strong> transfer legal liability: under the 2019 Surplus Food Regulations the donor (Reg 4(3)) and the distribution organisation (Reg 5) both keep their duties. The prototype never claims otherwise.`, 'Read this first.')}

    <section class="card"><h2>Live pipeline</h2>
      <div class="flow">${nodes.map(([t, n, sub, bad]) => html`<div class="n ${n ? 'on' : ''} ${bad && n ? 'bad' : ''}"><b>${n}</b>${t}<div class="muted small">${sub}</div></div>`)}</div>
    </section>

    ${demo ? html`<section class="stack"><h2>Run a scenario</h2>
      <p class="muted">Each button creates a real listing through the server API and switches on the autopilot actors (couriers, hubs) so you can watch the whole flow in the Ops console. You can take over any actor at any time from the top bar.</p>
      <div class="grid3">${scenarios.map((sc) => html`<div class="card"><h3>${sc.title}</h3><p class="muted small">${sc.blurb}</p><button class="btn primary sm" data-act="home.scenario" data-id="${sc.id}">Run scenario</button></div>`)}</div>
    </section>` : ''}

    <section class="card"><h2>Where each guardrail lives</h2>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>Guardrail</th><th>How it works in this build</th><th>See it</th></tr></thead><tbody>
        <tr><td>Truthful declaration, no blanket waiver</td><td>Donor attests prep time, storage state, veg/non-veg and ingredients <em>up to handover</em>. The text hash is logged. No death/illness waiver exists.</td><td>Donor: New listing</td></tr>
        <tr><td>Non-skippable 5-step pickup gate</td><td>Server enforces step order. Live thermometer photo must match the typed reading. Custody moves only after donor OTP + sticker.</td><td>Courier: At pickup</td></tr>
        <tr><td>Accountability for bad checks</td><td>Photo mismatch, implausible temperature drop, broken seals at the hub: courier flagged, payout frozen, 3 flags = ban. False declarations: donor strikes, suspend, blacklist.</td><td>Ops: Queue and flags</td></tr>
        <tr><td>Zero beneficiary filming</td><td>No beneficiary table, no recipient camera, no recipient QR. Proof is at the hub: geofence + rotating QR + hub OTP + sealed-container photo. Hubs record aggregate portions only.</td><td>Hub app</td></tr>
        <tr><td>Shelf-life decay guard</td><td>Every offer and every re-assignment recomputes the safe window. If the food cannot reach a hub in time it is diverted to composting.</td><td>Scenario: decay guard</td></tr>
        <tr><td>Tier 2 restrictions</td><td>Questionnaire + AI photo triage + reliability score; only sealed packaged food. AI can reject or send to review, never approve.</td><td>Donor (Tier 2) + Ops review</td></tr>
        <tr><td>Tamper-evident audit</td><td>SHA-256 hash chain over every safety event. Edit one record and verification fails at that entry.</td><td>Ops: Audit</td></tr>
      </tbody></table></div>
    </section>

    <section class="card soft"><h3>What is simulated</h3>
      <ul class="small"><li>AI photo triage: image quality is measured for real; seal, label OCR and banned-item detection are driven by a demo selector (no vision model is wired in).</li>
        <li>Paid fleet API, SMS/WhatsApp, payments and the thermometer camera are simulated. Couriers move along straight lines at city speeds unless they switch on their phone's GPS.</li>
        ${demo ? html`<li>All businesses, hubs, people, licence numbers and history in demo mode are fictional. Costs and prices are planning estimates.</li>` : html`<li>Costs and prices are planning estimates. Photo evidence is not yet cryptographically tied to the camera: see the production gaps in the blueprint.</li>`}</ul>
    </section>
  </div>`;
}

registerActions({
  'home.go': (el) => { location.hash = el.dataset.p; },
  'home.scenario': async (el) => {
    const r = await sim('/scenario', { id: el.dataset.id });
    if (!r.ok) return toast(r.error?.message || 'Could not start the scenario.', 'bad');
    if (r.result?.error) toast(r.result.error.message, 'bad');
    else toast(`Scenario started: ${r.scenario.title}`, 'good');
    ui.tab.ops = 'live';
    saveUi();
    location.hash = 'ops';
  },
});
