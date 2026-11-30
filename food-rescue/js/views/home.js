import { html } from '../util.js';
import { registerActions, toast } from '../ui/dom.js';
import { ui, saveUi } from '../ui/state.js';
import { getConfig, getMe, isDemo, sim } from '../store.js';
import { banner } from '../ui/components.js';
import { LS } from '../engine/statemachine.js';

// counts come from the server, so they cover every listing and not only the ones this user may open
const count = (s, ...st) => st.reduce((n, k) => n + (s.pipeline?.[k] || 0), 0);
const ROLE_OPEN = { donor: 'Open my Donor app', courier: 'Open my Courier app', hub: 'Open my Hub app', ops: 'Open the Ops console' };

export function render(s) {
  const demo = isDemo() && !!getMe()?.demo;
  const scenarios = getConfig()?.scenarios || [];
  const stages = [
    ['Finding a courier', count(s, LS.REVIEW, LS.QUEUED, LS.OFFERED)],
    ['Courier on the way', count(s, LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP)],
    ['In transit', count(s, LS.IN_TRANSIT)],
    ['At the hub', count(s, LS.AT_HUB)],
    ['Delivered', count(s, LS.DELIVERED, LS.CLOSED)],
  ];
  const diverted = count(s, LS.ABORTED);
  return html`<div class="stack">
    <section class="hero">
      <h1>Safe surplus food, delivered to verified hubs</h1>
      <p class="muted">A donor lists surplus food. A courier collects it after a safety check. A verified hub confirms it arrived.</p>
      <div class="row">${demo ? html`<button class="btn primary" data-act="home.scenario" data-id="happy">Run the demo</button>` : html`<button class="btn primary" data-act="home.go" data-p="${getMe().role}">${ROLE_OPEN[getMe().role]}</button>`}</div>
    </section>

    <section class="card"><h2>Right now</h2>
      <div class="flow">${stages.map(([t, n]) => html`<div class="n ${n ? 'on' : ''}"><b>${n}</b>${t}</div>`)}</div>
      ${diverted ? html`<p class="small muted" style="margin:8px 0 0">${diverted} batch(es) were diverted to composting because they could not be delivered safely.</p>` : ''}
    </section>

    ${banner('warn', 'The custody record is an evidence trail. It does not transfer legal liability: the donor and the distribution organisation keep their duties under the 2019 Surplus Food Regulations.')}

    ${demo && scenarios.length ? html`<details class="fold"><summary>More demo scenarios</summary>
      <p class="muted small">Each one creates a real listing and switches on the autopilot couriers and hubs. Watch it in the Ops console.</p>
      <div class="grid3">${scenarios.map((sc) => html`<div class="card"><h3>${sc.title}</h3><p class="muted small">${sc.blurb}</p><button class="btn primary sm" data-act="home.scenario" data-id="${sc.id}">Run</button></div>`)}</div>
    </details>` : ''}

    <details class="fold"><summary>How the safety rules work</summary>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>Rule</th><th>How it works</th></tr></thead><tbody>
        <tr><td>Truthful declaration</td><td>The donor attests prep time, storage and veg/non-veg up to handover. No blanket waiver exists.</td></tr>
        <tr><td>Five-step pickup check</td><td>The server enforces the order. The thermometer photo must match the typed reading. Custody moves only after the donor OTP.</td></tr>
        <tr><td>Accountability</td><td>Bad checks flag the courier and freeze the payout; three flags is a ban. False declarations give the donor strikes.</td></tr>
        <tr><td>No beneficiary filming</td><td>Proof of delivery is at the hub (location, rotating QR, OTP, photo of sealed containers). Hubs report a headcount only.</td></tr>
        <tr><td>Shelf-life guard</td><td>If food cannot reach a hub in time it is diverted to composting.</td></tr>
        <tr><td>Tier 2 donors</td><td>Households send sealed packaged food only, after a questionnaire and photo triage. AI can reject or flag, never approve.</td></tr>
        <tr><td>Tamper-evident log</td><td>Every safety event is in a SHA-256 hash chain; editing one record breaks verification.</td></tr>
      </tbody></table></div>
    </details>

    <details class="fold"><summary>What is simulated</summary>
      <ul class="small"><li>Photo triage: image quality is measured for real; seal, label and banned-item detection use a demo selector.</li>
        <li>The paid fleet, SMS, payments and the thermometer camera are simulated. Couriers move in straight lines unless they switch on phone GPS.</li>
        ${demo ? html`<li>All businesses, hubs and people in demo mode are fictional.</li>` : html`<li>Photo evidence is not yet tied to the camera: see the production gaps in the blueprint.</li>`}</ul>
    </details>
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
