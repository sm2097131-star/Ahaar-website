// Start page (demo only): run the main scenario and see where things stand.
import { html } from '../util.js';
import { registerActions, toast } from '../ui/dom.js';
import { ui, saveUi } from '../ui/state.js';
import { getConfig, sim } from '../store.js';
import { LS } from '../engine/statemachine.js';

// counts come from the server, so they cover every listing and not only the ones this user may open
const count = (s, ...st) => st.reduce((n, k) => n + (s.pipeline?.[k] || 0), 0);

export function render(s) {
  const scenarios = (getConfig()?.scenarios || []).filter((sc) => sc.id !== 'happy');
  const stages = [
    ['Finding a courier', count(s, LS.REVIEW, LS.QUEUED, LS.OFFERED)],
    ['On the way', count(s, LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP, LS.IN_TRANSIT)],
    ['At the hub', count(s, LS.AT_HUB)],
    ['Delivered', count(s, LS.DELIVERED, LS.CLOSED)],
  ];
  return html`<div class="stack page">
    <section class="hero">
      <h1>See a rescue from start to finish</h1>
      <p>A donor lists surplus food, a courier collects it after a safety check, and a verified hub confirms it arrived. The demo runs one rescue for you; open Ops to watch it.</p>
      <button class="btn primary" data-act="home.scenario" data-id="happy">Run the demo</button>
    </section>
    <section class="counts" aria-label="Right now">${stages.map(([t, n]) => html`<div class="${n ? 'on' : ''}"><b>${n}</b><span>${t}</span></div>`)}</section>
    <section class="card">
      ${scenarios.length ? html`<details class="fold"><summary>Try other situations</summary>
        <div class="stack tight">${scenarios.map((sc) => html`<div class="row between"><div><strong>${sc.title}</strong><div class="small muted">${sc.blurb}</div></div><button class="btn sm" data-act="home.scenario" data-id="${sc.id}">Run</button></div>`)}</div></details>` : ''}
      <details class="fold"><summary>How it stays safe</summary>
        <ul class="small">
          <li>A donor declares prep time and storage truthfully. There is no blanket waiver.</li>
          <li>The courier runs five ordered checks before taking custody: hygiene, label time, temperature photo, look and smell, donor code.</li>
          <li>The hub inspects seals and temperature and confirms with a one-time code. People who eat the food are never filmed or tracked.</li>
          <li>Food that cannot arrive in time is sent to composting instead.</li>
          <li>Every safety event goes into a tamper-evident record. It is evidence, not a legal shield: donor and hub keep their duties under the 2019 Surplus Food Regulations.</li>
        </ul></details>
      <details class="fold"><summary>What is simulated</summary>
        <ul class="small"><li>Everything here is made-up data.</li><li>Photo checks, the paid fleet, SMS, payments and the thermometer camera are simulated. Couriers move in straight lines unless they switch on phone GPS.</li></ul></details>
    </section>
  </div>`;
}

registerActions({
  'home.scenario': async (el) => {
    const r = await sim('/scenario', { id: el.dataset.id });
    if (!r.ok) return toast(r.error?.message || 'Could not start the scenario.', 'bad');
    if (r.result?.error) toast(r.result.error.message, 'bad');
    else toast(`Started: ${r.scenario.title}`, 'good');
    ui.tab.ops = 'live';
    saveUi();
    location.hash = 'ops';
  },
});
