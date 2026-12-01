// The public front page. Layout inspired by feedingindia.org (a full-screen illustrated hero, big numbers, tabbed explainers, large rounded
// panels for each audience, a phone mock-up, a four-column footer), in Ahaar's greens. All words and drawings are our own.
import { html, raw } from '../util.js';
import { registerActions } from '../ui/dom.js';
import { ui, saveUi } from '../ui/state.js';
import { refresh } from '../store.js';
import { heroScene, donorScene, courierScene, hubScene, checkIcons as I } from '../ui/art.js';

const num = (n) => (n == null ? '0' : Number(n).toLocaleString('en-IN'));
const arrow = html`<span aria-hidden="true">›</span>`;

const STAGES = [
  { t: 'Listed in a minute', icon: 'box', d: 'A kitchen, canteen, shop or household picks a saved dish or fills a short form: what it is, how much, when it was cooked and how it was kept.', pts: ['Triage runs instantly and explains its decision', 'Cooked food needs a licensed kitchen', 'Households share sealed, labelled food'] },
  { t: 'Matched to a courier', icon: 'pin', d: 'Dispatch offers the pickup to nearby couriers who can carry it, one after another, and widens the offer when the clock is tight.', pts: ['Two minutes to accept an offer', 'Paid and NGO couriers carry hot food', 'No taker in time? The food is diverted, not delivered'] },
  { t: 'Checked at the door', icon: 'shield', d: 'Five ordered checks happen before the courier takes custody, and the server will not let any of them be skipped.', pts: ['Every reading and photo is recorded', 'The courier can refuse without penalty', 'The donor gives a one-time code only at the end'] },
  { t: 'Confirmed at the hub', icon: 'home', d: 'A verified hub inspects the seals and the temperature, then confirms with a one-time code and a photo. The record is locked.', pts: ['Only verified hubs receive food', 'Hubs report one number: portions served', 'The people who eat are never filmed or tracked'] },
];

const CHECKS = [
  { k: 'Hygiene', icon: 'hands', t: 'Clean hands and a ready kit', d: 'Before anything is touched, the courier confirms clean hands or gloves, clean clothing, an insulated box and a working thermometer.' },
  { k: 'Label time', icon: 'clock', t: 'The time on the container', d: 'The courier reads the preparation time written on the container. If it is more than ten minutes away from what the donor declared, the pickup is refused.' },
  { k: 'Temperature', icon: 'temp', t: 'A reading and a photo', d: 'Hot food must be at 60 C or above, cold food at 5 C or below. The courier photographs the thermometer next to the sealed container with the in-app camera.' },
  { k: 'Look and smell', icon: 'eye', t: 'Nothing off, nothing mixed', d: 'No off smell, no mould, slime or leaks, and veg and non-veg sealed apart. Eyes and nose cannot find bacteria, which is why the clock and the thermometer come first.' },
  { k: 'Handover code', icon: 'key', t: 'The donor\'s one-time code', d: 'Only when the other four checks pass does the donor read out a four-digit code. Custody moves to the courier and the clock starts for the hub.' },
];

const WORK = [
  { id: 'donor', eyebrow: 'For kitchens, shops and households', t: 'Donors', tag: 'Turn tomorrow\'s waste into today\'s meal.', scene: donorScene, cta: 'Join as a donor',
    feats: [['box', 'List in under a minute'], ['doc', 'Records made for you'], ['shield', 'Truthful declaration, no waiver']] },
  { id: 'courier', eyebrow: 'For drivers, riders and volunteers', t: 'Couriers', tag: 'Carry good food a short way, safely.', scene: courierScene, cta: 'Become a courier',
    feats: [['pin', 'One tap to navigate'], ['camera', 'Checks with the in-app camera'], ['heart', 'Refuse any pickup, no penalty']] },
  { id: 'hub', eyebrow: 'For shelters, NGO kitchens and children\'s homes', t: 'Hubs', tag: 'Receive safe food the same day.', scene: hubScene, cta: 'Register a hub',
    feats: [['home', 'Verified before you open'], ['key', 'Receipt by one-time code'], ['box', 'Track returnable containers']] },
];

const PROMISES = [
  ['clock', 'Time and temperature decide', 'Not "looks fine". Hot stays hot, cold stays cold, and a clock shows everyone how long is left.'],
  ['heart', 'Couriers can always refuse', 'An unsafe pickup is refused with no penalty. Faking a check leads to a ban.'],
  ['shield', 'Only verified hubs', 'Ops checks the registrations and visits the site before a hub can open for deliveries.'],
  ['eye', 'Nobody is filmed', 'Hubs report portions served. Proof of delivery is at the hub, never of the people eating.'],
];

const FAQ = [
  ['What food can be shared?', 'Cooked food from licensed kitchens, and factory-sealed, labelled packaged food from anyone. Plate leftovers, buffet-tray food, food that has been reheated and anything unsafe are refused.'],
  ['Does the record protect me legally?', 'No. It is evidence of who held the food, when and at what temperature. Donors and distribution organisations keep their own duties under the 2019 Surplus Food Regulations.'],
  ['Who carries cooked food?', 'Paid fleet or NGO couriers with a thermometer and an insulated box. Volunteers carry sealed and dry food.'],
  ['What if the food cannot arrive in time?', 'It is diverted to a composting or biogas partner instead of being delivered. A safe window that closes is never stretched.'],
  ['What if my phone loses signal?', 'Safety steps are saved on your phone and sent in order when the signal returns. Photos and hub check-in need a connection.'],
  ['Can I install it on my phone?', 'Yes. Open the site in Chrome or Safari and choose "Add to home screen" or "Install app". It opens full screen like any other app.'],
  ['What data do you keep?', 'Read the privacy notice and the terms of use linked at the bottom of every page.'],
];

const feat = ([icon, text]) => html`<li><span class="ico">${I[icon]}</span><span>${text}</span></li>`;

function workPanel(w, i) {
  return html`<article class="panel work ${i % 2 ? 'flip' : ''}" id="${w.id}-sec">
    <div class="work-copy"><p class="eyebrow-s">${w.eyebrow}</p><h3>${w.t}</h3><p class="work-tag">${w.tag}</p>
      <ul class="feats">${w.feats.map(feat)}</ul>
      <button class="more" data-act="auth.open" data-t="register" data-r="${w.id}">${w.cta} ${arrow}</button></div>
    <div class="work-art">${w.scene()}</div></article>`;
}

function phone() {
  return html`<div class="phone-mock" aria-hidden="true"><div class="phone-notch"></div>
    <div class="phone-screen"><div class="ph-top"><span>Ahaar</span><span class="chip green">Online</span></div>
      <div class="ph-offer"><strong>Veg biryani</strong><span>90 portions · 36 kg</span><div class="ph-row"><span>Pickup 6 min</span><span class="cd">02:00</span></div><div class="ph-btns"><span class="ph-b main">Accept</span><span class="ph-b">Decline</span></div></div>
      <div class="ph-steps"><span class="on">1</span><span class="on">2</span><span class="on">3</span><span>4</span><span>5</span></div>
      <div class="ph-card"><b>Temperature</b><span>64.0 C · photo saved</span></div></div></div>`;
}

export function render({ cfg, stats }) {
  const city = (cfg?.city?.name || 'your city').replace(/ \(.*/, '');
  const demo = cfg?.mode === 'demo';
  const st = stats || {};
  const empty = !st.meals && !st.donors && !st.hubs;
  const stage = STAGES[ui.landStage ?? 0];
  const chk = CHECKS[ui.landCheck ?? 0];
  return html`
  <section class="hero" aria-labelledby="hero-h">
    ${heroScene()}
    <div class="hero-in"><p class="hero-eyebrow">Surplus food rescue · ${city}</p>
      <h1 id="hero-h">Surplus food,<br>delivered<br>safely</h1>
      <div class="hero-cta"><button class="btn primary lg" data-act="auth.open" data-t="register">Join the movement ${arrow}</button>${demo ? html`<button class="btn lg light" data-act="auth.open" data-t="signin">Try the demo</button>` : html`<button class="btn lg light" data-act="land.go" data-to="how">How it works</button>`}</div>
      <button class="scroll-hint" data-act="land.go" data-to="vision">Scroll down <span aria-hidden="true">⌄</span></button></div>
  </section>

  <section class="vision wrap" id="vision"><p>Ahaar is powered by kitchens, couriers and hubs with one bold vision: <strong>no good food goes to waste</strong></p></section>

  <section class="wrap stats" aria-label="Impact so far">
    <div><b>${num(st.meals)}</b><span>meals rescued</span></div><div><b>${num(st.kg)}</b><span>kg of food saved</span></div>
    <div><b>${num(st.donors)}</b><span>kitchens and shops</span></div><div><b>${num(st.hubs)}</b><span>verified hubs</span></div>
    ${empty ? html`<p class="stats-note">We are just starting out. Be among the first.</p>` : demo ? html`<p class="stats-note">Made-up demo figures.</p>` : ''}
  </section>

  <section class="wrap" id="how"><div class="panel big">
    <div class="big-copy"><h2>We've <em>reimagined</em> how surplus food reaches people</h2><p class="lead">Tracking, dispatching and verifying every handover, from the first listing to the locked record.</p>
      <div class="stage-list">${STAGES.map((s, i) => html`<button class="stage ${(ui.landStage ?? 0) === i ? 'on' : ''}" data-act="land.stage" data-i="${i}" aria-pressed="${(ui.landStage ?? 0) === i}"><span class="ico">${I[s.icon]}</span><span>${s.t}</span><span class="chev" aria-hidden="true">›</span></button>`)}</div></div>
    <div class="big-card"><div class="bc-head"><span class="ico lg">${I[stage.icon]}</span><h3>${stage.t}</h3></div><p>${stage.d}</p><ul class="ticks">${stage.pts.map((p) => html`<li>${p}</li>`)}</ul></div>
  </div></section>

  <section class="wrap checks" id="checks"><h2 class="center">Five checks at every pickup, <em>no exceptions</em></h2>
    <div class="pilltabs" role="tablist">${CHECKS.map((c, i) => html`<button role="tab" class="${(ui.landCheck ?? 0) === i ? 'on' : ''}" data-act="land.check" data-i="${i}" aria-selected="${(ui.landCheck ?? 0) === i}">${c.k}</button>`)}</div>
    <div class="check-card"><span class="ico xl">${I[chk.icon]}</span><div><span class="check-n">Check ${(ui.landCheck ?? 0) + 1} of 5</span><h3>${chk.t}</h3><p>${chk.d}</p></div></div>
  </section>

  <section class="wrap work-sec" aria-labelledby="work-h"><p class="eyebrow"><span>Our work</span></p><h2 id="work-h" class="sr">Who it is for</h2>
    ${WORK.map(workPanel)}</section>

  <section class="wrap promises"><h2 class="center">And this is the difference it makes</h2><p class="center lead">Because safe food, delivered with care, is food people can trust.</p>
    <div class="pgrid">${PROMISES.map(([ic, t, d]) => html`<div class="pcard"><span class="ico lg">${I[ic]}</span><h3>${t}</h3><p>${d}</p></div>`)}</div></section>

  <section class="wrap"><div class="panel cta">
    <div class="cta-copy"><h2>Here's to you, who dares to <em>waste less</em></h2><p class="lead">Create an account in a minute, then put Ahaar on your phone's home screen so it opens like an app.</p>
      <div class="hero-cta"><button class="btn primary lg" data-act="auth.open" data-t="register">Create an account ${arrow}</button>${demo ? html`<button class="btn lg" data-act="auth.open" data-t="signin">Try the demo</button>` : html`<button class="btn lg" data-act="auth.open" data-t="signin">Sign in</button>`}</div></div>
    ${phone()}
  </div></section>

  <section class="wrap faq" id="faq"><p class="eyebrow"><span>Questions</span></p>
    <div class="faq-grid">${FAQ.map(([q, a]) => html`<details class="faq-item"><summary>${q}</summary><p>${a}</p></details>`)}</div></section>`;
}

registerActions({
  'land.go': (el) => document.getElementById(el.dataset.to)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
  'land.stage': (el) => { ui.landStage = Number(el.dataset.i); saveUi(); refresh(); },
  'land.check': (el) => { ui.landCheck = Number(el.dataset.i); saveUi(); refresh(); },
});
