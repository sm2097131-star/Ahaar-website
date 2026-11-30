// Donor app: Tier 1 fast listing (< 30 s), Tier 2 screening wizard, listing tracker with handover OTP + custody record.
import { html, raw, esc, fmtTime, fmtDateTime, MIN, HOUR } from '../util.js';
import { getState, call, read, refresh } from '../store.js';
import { ui, ctxFor, saveUi } from '../ui/state.js';
import { registerActions, toast } from '../ui/dom.js';
import { chip, statusChip, tierChip, riskChip, banner, clockCard, auditList, empty, catLabel, rupee } from '../ui/components.js';
import { CATEGORIES } from '../engine/risk.js';
import { PHOTO_SCENARIOS } from '../engine/vision.js';
import { ATTEST_T1, ATTEST_T2 } from '../engine/workflow.js';
import { listingInputFromTemplate } from '../templates.js';
import { demoSealedPhoto, measureFile } from '../ui/photo.js';
import { forListing } from '../engine/audit.js';
import { LS } from '../engine/statemachine.js';
import { scheduleIICsv, SCHEDULE_II_FIELDS, buildScheduleII } from '../engine/records.js';

const ctx = () => ctxFor('donor');
const hub0 = (s, l) => s.hubs[l.currentHubId];
const COOKED_CATS = ['rice_dish', 'dal_curry', 'dairy_sweet', 'egg_meat_fish', 'cold_only', 'roti_dry'];

function score(v) {
  return html`<div class="score ${v < 40 ? 'low' : v < 60 ? 'mid' : ''}" style="--p:${v}" data-v="${v}" role="img" aria-label="Reliability score ${v} of 100"></div>`;
}

function header(s, d) {
  const held = Object.values(s.containers).filter((c) => c.holder.id === d.id && c.state === 'clean_with_donor').length;
  const sub = s.billing.subscriptions[d.id];
  return html`<section class="card"><div class="row between">
    <div class="row">${score(d.reliability.score)}<div><h2 style="margin:0">${d.name}</h2>
      <div class="row">${tierChip(d.tier)}${chip(d.type.replace(/_/g, ' '), 'muted')}${d.status !== 'active' ? chip(d.status.toUpperCase(), 'red') : ''}${d.strikes ? chip(d.strikes + ' strike(s)', 'amber') : ''}</div></div></div>
    <div class="small muted" style="text-align:right">${d.tier === 1 ? html`FSSAI ${d.fssai.licenceNo} · hygiene rating ${d.fssai.hygieneRating}/5<br>${held} clean container(s) on hand${sub ? html` · ${esc(sub.plan)}` : ''}` : html`Reliability: questionnaire ${Math.round((d.reliability.questionnaireCompleteness ?? 0) * 100)}%, AI triage ${d.reliability.triage.passed}/${d.reliability.triage.total}, inspections ${d.reliability.inspections.pass} ok / ${d.reliability.inspections.fail} failed`}</div></div>
    ${d.status !== 'active' ? banner('bad', 'Listings are blocked on this account until ops reviews it.', 'Account ' + d.status + '.') : ''}
  </section>`;
}

// ---------- listings tab ----------
function listingsTab(s, d) {
  const mine = Object.values(s.listings).filter((l) => l.donorId === d.id).sort((a, b) => b.createdAt - a.createdAt);
  if (ui.listingId && s.listings[ui.listingId]?.donorId === d.id) return detail(s, d, s.listings[ui.listingId]);
  const notes = s.notices.filter((n) => n.role === 'donor' && n.id === d.id).slice(-3).reverse();
  return html`<div class="stack">
    ${notes.length ? html`<div class="stack tight">${notes.map((n) => banner(n.level === 'warn' ? 'warn' : 'info', n.text))}</div>` : ''}
    <div class="row between"><h3 style="margin:0">Your listings</h3><button class="btn primary" data-act="donor.tab" data-t="new">+ New surplus listing</button></div>
    ${mine.length ? mine.map((l) => html`<div class="item" data-act="donor.open" data-id="${l.id}" tabindex="0" role="button">
      <div class="row between"><strong>${l.title}</strong>${statusChip(l.status)}</div>
      <div class="muted small">${l.portions} portions · ${l.qtyKg} kg · ${riskChip(l.triage.risk)} · lot ${l.lotNo} · listed ${fmtTime(l.createdAt)}</div></div>`) : empty('No listings yet. Create one to see triage, dispatch and the custody record.')}
  </div>`;
}

function detail(s, d, l) {
  const a = Object.values(s.assignments).find((x) => x.id === l.activeAssignmentId) || null;
  // the handover OTP is derived on the server (it needs the donor's secret) and arrives only while the courier is at the door
  const otpRes = { data: s.derived?.otp?.[l.id] };
  const rec = { label: l.label, scheduleII: buildScheduleII(s, l, a, hub0(s, l)) };
  const hub = s.hubs[l.currentHubId];
  const t = l.triage;
  const cancellable = ![LS.IN_TRANSIT, LS.AT_HUB, LS.DELIVERED, LS.CLOSED, LS.REJECTED, LS.CANCELLED, LS.EXPIRED, LS.ABORTED].includes(l.status);
  return html`<div class="stack">
    <div class="row between"><button class="btn sm" data-act="donor.back">&larr; All listings</button><div class="row">${statusChip(l.status)}${riskChip(t.risk)}</div></div>
    <div class="grid2">
      <div class="stack">
        <section class="card"><h2>${l.title}</h2>
          <dl class="kv"><dt>Quantity</dt><dd>${l.portions} portions (~${l.qtyKg} kg)</dd><dt>Lot no.</dt><dd class="mono">${l.lotNo}</dd>
            <dt>Veg / non-veg</dt><dd>${l.vegStatus === 'veg' ? 'Vegetarian' : l.vegStatus === 'egg' ? 'Contains egg (non-veg)' : l.vegStatus === 'nonveg' ? 'Non-vegetarian' : 'As on pack'}</dd>
            <dt>Category</dt><dd>${catLabel(l.category)}</dd>
            ${l.prep.cookedAt ? html`<dt>Cooked / held</dt><dd>${fmtTime(l.prep.cookedAt)}, ${l.prep.holding.replace('_', '-')}</dd>` : html`<dt>Use-by</dt><dd>${fmtDateTime(l.prep.useBy)}</dd>`}
            <dt>Containers</dt><dd>${l.container.mode === 'platform' ? l.container.containerIds.join(', ') || '-' : l.container.mode === 'own_certified' ? 'Your own certified food-grade packaging' : 'Original sealed packs'}</dd>
            <dt>Courier</dt><dd>${a ? s.couriers[a.courierId].name : '-'}</dd><dt>Destination</dt><dd>${hub ? hub.name : '-'}</dd></dl>
        </section>
        <section class="card"><h3>Why this decision</h3>
          <div class="row">${chip('Verdict: ' + t.verdict.replace('_', ' '), t.verdict === 'reject' ? 'red' : t.verdict === 'review' ? 'amber' : 'green')}</div>
          <ul class="small">${t.reasons.map((r) => html`<li class="${r.level === 'reject' ? 'strong' : ''}">${r.level === 'reject' ? '✗ ' : r.level === 'warn' ? '! ' : '· '}${r.text}</li>`)}</ul>
          ${t.conditions.length ? html`<h4>Conditions</h4><ul class="small">${t.conditions.map((c) => html`<li>${c}</li>`)}</ul>` : ''}
          ${t.ai ? html`<h4>AI photo triage <span class="muted small">(${t.ai.provider}; it can reject or flag, never approve)</span></h4><ul class="small">${t.ai.checks.map((c) => html`<li>${c.status === 'pass' ? '✓' : c.status === 'flag' ? '!' : '✗'} ${c.label}: ${c.detail} <span class="muted">[${c.source}]</span></li>`)}</ul><p class="small muted">${t.ai.disclaimer}</p>` : ''}
        </section>
        <section class="card"><h3>Event log</h3>${auditList(forListing(s, l.id), s, { max: 30 })}</section>
      </div>
      <div class="stack">
        ${clockCard(l, s.clock.now)}
        ${otpRes.data ? html`<section class="card hl"><h3>Handover OTP</h3><p class="small">${otpRes.data.courier} is at your door (safety scan step ${otpRes.data.step} of 5). Give this OTP <strong>only after</strong> they have checked the temperature and sealed the containers.</p><div class="otp">${otpRes.data.otp}</div></section>` : ''}
        ${[LS.IN_TRANSIT, LS.AT_HUB, LS.DELIVERED, LS.CLOSED].includes(l.status) ? banner('good', 'Custody moved to the courier. Your declaration covers the food up to this moment.', 'Handed over.') : ''}
        <section class="card"><h3>Custody record (Schedule-II)</h3>
          ${banner('warn', 'Evidence trail only. It records who held the food, when and at what temperature. It does not transfer legal liability.')}
          <div class="small row"><span>${rec.scheduleII.status === 'locked' ? chip('Locked ' + fmtTime(rec.scheduleII.lockedAt), 'green') : chip('Draft until custody transfers', 'muted')}</span></div>
          <dl class="kv small">${SCHEDULE_II_FIELDS.map(([k, label]) => html`<dt>${label.replace(/^\d+\. /, '')}</dt><dd>${rec.scheduleII[k]}</dd>`)}</dl>
        </section>
        <section class="card"><h3>Label (Reg 6)</h3><dl class="kv small">${Object.entries(rec.label).map(([k, v]) => html`<dt>${k.replace(/([A-Z])/g, ' $1').toLowerCase()}</dt><dd>${v}</dd>`)}</dl></section>
        ${cancellable ? html`<button class="btn danger" data-act="donor.cancel" data-id="${l.id}">Cancel this pickup</button>` : ''}
      </div>
    </div></div>`;
}

// ---------- new listing: Tier 1 ----------
function newTab(s, d) {
  if (d.status !== 'active') return empty('Your account is not active.');
  return d.tier === 1 ? newT1(s, d) : newT2(s, d);
}

// Saved dishes drive the 30-second listing flow. A new Tier 1 kitchen starts with none, so it builds its menu here.
function menuEditor(d) {
  const f = (ui.draft.tpl ||= {});
  const cat = f.category || 'rice_dish';
  return html`<details class="fold" style="margin-top:10px" ${d.templates.length ? '' : 'open'}><summary>${d.templates.length ? 'Edit my saved dishes' : 'Add your first dish'}</summary>
    ${d.templates.length ? html`<ul class="small" style="padding-left:16px">${d.templates.map((t) => html`<li>${t.title} <span class="muted">(${catLabel(t.category).split(' (')[0]}, ${t.portions} portions)</span> <button type="button" class="btn sm ghost" data-act="donor.delTpl" data-id="${t.id}">Remove</button></li>`)}</ul>` : ''}
    <div class="cols2"><div class="field"><label for="tpl-title">Dish name</label><input id="tpl-title" type="text" data-bind="tpl.title" value="${f.title || ''}" placeholder="e.g. Veg biryani"></div>
      <div class="field"><label for="tpl-cat">Category</label><select id="tpl-cat" data-bind="tpl.category">${Object.entries(CATEGORIES).map(([k, c]) => html`<option value="${k}" ${cat === k ? 'selected' : ''}>${c.label}</option>`)}</select></div>
      <div class="field"><label for="tpl-veg">Veg / non-veg</label><select id="tpl-veg" data-bind="tpl.vegStatus"><option value="veg" ${f.vegStatus !== 'nonveg' && f.vegStatus !== 'egg' ? 'selected' : ''}>Vegetarian</option><option value="egg" ${f.vegStatus === 'egg' ? 'selected' : ''}>Contains egg</option><option value="nonveg" ${f.vegStatus === 'nonveg' ? 'selected' : ''}>Non-vegetarian</option></select></div>
      <div class="field"><label for="tpl-hold">Usually held</label><select id="tpl-hold" data-bind="tpl.holding"><option value="hot_held" ${(f.holding || 'hot_held') === 'hot_held' ? 'selected' : ''}>Hot at 60 C or above</option><option value="chilled" ${f.holding === 'chilled' ? 'selected' : ''}>Chilled at 5 C or below</option><option value="ambient" ${f.holding === 'ambient' ? 'selected' : ''}>Room temperature</option></select></div>
      <div class="field"><label for="tpl-kg">Kg per portion</label><input id="tpl-kg" type="number" step="0.01" min="0.02" data-bind="tpl.kgPerPortion" data-type="number" value="${f.kgPerPortion ?? ''}" placeholder="0.30"></div>
      <div class="field"><label for="tpl-n">Usual number of portions</label><input id="tpl-n" type="number" min="1" data-bind="tpl.portions" data-type="number" value="${f.portions ?? ''}" placeholder="50"></div></div>
    <button type="button" class="btn primary sm" data-act="donor.addTpl">Save dish</button></details>`;
}

function newT1(s, d) {
  const dr = ui.draft.listing;
  const tpl = dr && d.templates.find((t) => t.id === dr.tplId);
  return html`<div class="stack">
    <div class="card"><h3>List surplus in under 30 seconds</h3>
      <p class="muted small">Pick a saved dish, confirm the quantity and when it was cooked, accept the declaration. Triage runs instantly.</p>
      <div class="tplgrid">${d.templates.map((t) => html`<div class="item ${dr?.tplId === t.id ? 'sel' : ''}" data-act="donor.tpl" data-id="${t.id}" tabindex="0" role="button">${t.title}<small>${catLabel(t.category).split(' (')[0]}</small></div>`)}</div>
      ${d.recurring.length ? html`<div class="row" style="margin-top:10px"><span class="muted small">Recurring slot:</span>${d.recurring.map((r) => html`<button class="btn sm" data-act="donor.recurring" data-id="${r.id}">${r.label}: list now</button>`)}</div>` : ''}
      ${menuEditor(d)}
    </div>
    ${tpl ? html`<form class="card" data-form="t1" autocomplete="off">
      <h3>${tpl.title}</h3>
      <div class="cols2">
        <div class="field"><label for="f-portions">Portions</label><input id="f-portions" type="number" min="1" data-bind="listing.portions" data-type="number" value="${dr.portions}"></div>
        <div class="field"><label for="f-cooked">Cooked / ended hot-holding</label><select id="f-cooked" data-bind="listing.cookedMinAgo" data-type="number">${[10, 20, 30, 40, 60, 90, 120, 180].map((m) => html`<option value="${m}" ${dr.cookedMinAgo === m ? 'selected' : ''}>${m} min ago</option>`)}</select></div>
        <div class="field"><label for="f-hold">Storage state since cooking</label><select id="f-hold" data-bind="listing.holding"><option value="hot_held" ${dr.holding === 'hot_held' ? 'selected' : ''}>Hot-held at 60 C or above</option><option value="chilled" ${dr.holding === 'chilled' ? 'selected' : ''}>Chilled at 5 C or below (with cooling log)</option><option value="ambient" ${dr.holding === 'ambient' ? 'selected' : ''}>Room temperature</option></select></div>
      </div>
      <details class="fold" style="margin:10px 0"><summary>More options (probe reading, packaging, pickup time, refused items)</summary>
      <div class="cols2" style="margin-top:8px">
        <div class="field"><label for="f-probe">Your probe reading (optional, C)</label><input id="f-probe" type="number" step="0.5" data-bind="listing.donorProbeC" data-type="number" value="${dr.donorProbeC ?? ''}"></div>
        <div class="field"><label for="f-cont">Packaging</label><select id="f-cont" data-bind="listing.containerMode"><option value="platform" ${dr.containerMode === 'platform' ? 'selected' : ''}>Platform returnable containers (QR-tracked)</option><option value="own_certified" ${dr.containerMode === 'own_certified' ? 'selected' : ''}>My own certified food-grade containers</option><option value="none" ${dr.containerMode === 'none' ? 'selected' : ''}>Original sealed packs</option></select></div>
        <div class="field"><label for="f-pick">Pickup within</label><select id="f-pick" data-bind="listing.pickupWithinMin" data-type="number">${[30, 45, 60, 90, 120].map((m) => html`<option value="${m}" ${dr.pickupWithinMin === m ? 'selected' : ''}>${m} min</option>`)}</select></div>
      </div>
      <p class="small" style="margin:8px 0 4px"><strong>Is any of this true?</strong> These are refused:</p>
        ${[['plateLeftover', 'Plate / customer-returned leftovers'], ['buffetTray', 'From a self-service buffet tray'], ['rawEggMayo', 'Contains raw-egg mayonnaise or dips'], ['reheatedBefore', 'Already reheated once']].map(([k, t]) => html`<label class="check"><input type="checkbox" data-bind="listing.flags.${k}" data-type="bool" ${dr.flags[k] ? 'checked' : ''}><span>${t}</span></label>`)}</details>
      <div id="preview" class="stack tight" style="margin:12px 0"></div>
      <label class="check"><input type="checkbox" data-bind="listing.attest" data-type="bool" ${dr.attest ? 'checked' : ''}><span class="small">${ATTEST_T1}</span></label>
      <div id="formerr">${ui.draft.formErr ? banner('bad', ui.draft.formErr) : ''}</div>
      <button class="btn primary block" type="submit" data-act="donor.submit1">Attest and list for pickup</button>
    </form>` : ''}
  </div>`;
}

// ---------- new listing: Tier 2 ----------
function t2Defaults() {
  return { category: 'packaged_sealed', title: '', portions: 1, useByDate: '', sourceFssaiNo: '', storage: 'Dry cupboard, unopened', ingredients: '', allergens: '', quantityNote: '', handlingNote: '', vegStatus: 'veg', sealIntact: true, labelIntact: true, photos: [], scenario: 'clean', attest: false };
}

function newT2(s, d) {
  const dr = (ui.draft.t2 ||= t2Defaults());
  const photos = dr.photos;
  return html`<form class="stack" data-form="t2" autocomplete="off">
    ${banner('warn', html`Households and small firms can donate <strong>factory-sealed, labelled packaged food only</strong>. Cooked or perishable food is refused: it must come from a registered source (Reg 5(1)), and there is no temperature history for home kitchens.`, 'Tier 2 restriction.')}
    <div class="card"><h3>1. What are you donating?</h3>
      <div class="field"><label for="t2c">Category</label><select id="t2c" data-bind="t2.category">${Object.entries(CATEGORIES).map(([k, c]) => html`<option value="${k}" ${dr.category === k ? 'selected' : ''}>${c.label}${c.tier2 ? '' : ' (not allowed for Tier 2)'}</option>`)}</select></div>
      <div class="cols2"><div class="field"><label for="t2t">Item name</label><input id="t2t" type="text" data-bind="t2.title" value="${dr.title}" placeholder="e.g. Biscuit packs"></div>
        <div class="field"><label for="t2q">Number of packs</label><input id="t2q" type="number" min="1" data-bind="t2.portions" data-type="number" value="${dr.portions}"></div></div>
    </div>
    <div class="card"><h3>2. Screening questionnaire (mandatory)</h3>
      <div class="cols2"><div class="field"><label for="t2u">Use-by / expiry date on the pack</label><input id="t2u" type="date" data-bind="t2.useByDate" value="${dr.useByDate}"></div>
        <div class="field"><label for="t2f">Manufacturer FSSAI licence no. (from the label)</label><input id="t2f" type="text" data-bind="t2.sourceFssaiNo" value="${dr.sourceFssaiNo}" inputmode="numeric"></div></div>
      <div class="field"><label for="t2s">Storage condition</label><select id="t2s" data-bind="t2.storage">${['Dry cupboard, unopened', 'Refrigerator, unopened', 'Kept in the sun or humid place', 'Not sure'].map((o) => html`<option ${dr.storage === o ? 'selected' : ''}>${o}</option>`)}</select></div>
      <div class="field"><label for="t2i">Full ingredient list (copy from the label)</label><textarea id="t2i" data-bind="t2.ingredients">${dr.ingredients}</textarea></div>
      <div class="cols2"><div class="field"><label for="t2a">Allergens (milk, nuts, gluten, soy, egg...)</label><input id="t2a" type="text" data-bind="t2.allergens" value="${dr.allergens}"></div>
        <div class="field"><label for="t2n">Quantity note</label><input id="t2n" type="text" data-bind="t2.quantityNote" value="${dr.quantityNote}" placeholder="e.g. 6 packs of 2"></div></div>
      <div class="field"><label for="t2h">How was it handled? (opened, shared, repacked?)</label><input id="t2h" type="text" data-bind="t2.handlingNote" value="${dr.handlingNote}"></div>
      <label class="check"><input type="checkbox" data-bind="t2.sealIntact" data-type="bool" ${dr.sealIntact ? 'checked' : ''}><span>All packs are sealed and undamaged</span></label>
      <label class="check"><input type="checkbox" data-bind="t2.labelIntact" data-type="bool" ${dr.labelIntact ? 'checked' : ''}><span>The complete original label is intact and readable</span></label>
    </div>
    <div class="card"><h3>3. Photos (AI pre-screening)</h3>
      <p class="small muted">Photograph the packs and the label. Brightness and sharpness of uploaded photos are measured for real. For the demo you can also add a sample photo and choose what the (simulated) vision model "sees".</p>
      <div class="photos">${photos.map((p, i) => html`<div><img class="photo" alt="${p.name}" src="${p.thumb || ''}"><div class="small muted">${p.name}${p.quality ? ` · brightness ${Math.round(p.quality.brightness)}, sharpness ${p.quality.sharpness.toFixed(1)}` : ` · demo: ${PHOTO_SCENARIOS[p.scenario]}`}</div><button type="button" class="btn sm" data-act="donor.rmPhoto" data-i="${i}">Remove</button></div>`)}</div>
      <div class="row" style="margin-top:8px"><label class="btn sm">Upload a photo<input type="file" accept="image/*" capture="environment" class="hide" data-act="donor.photoFile"></label>
        <select data-bind="t2.scenario" aria-label="What the demo vision model sees">${Object.entries(PHOTO_SCENARIOS).map(([k, t]) => html`<option value="${k}" ${dr.scenario === k ? 'selected' : ''}>Demo sees: ${t}</option>`)}</select>
        <button type="button" class="btn sm" data-act="donor.demoPhoto">Add demo photo</button></div>
    </div>
    <div id="preview" class="stack tight"></div>
    <label class="check"><input type="checkbox" data-bind="t2.attest" data-type="bool" ${dr.attest ? 'checked' : ''}><span class="small">${ATTEST_T2}</span></label>
    <div id="formerr">${ui.draft.formErr ? banner('bad', ui.draft.formErr) : ''}</div>
    <button class="btn primary block" type="submit" data-act="donor.submit2">Submit for screening</button>
  </form>`;
}

function t2Input(s, dr) {
  const useBy = dr.useByDate ? Date.parse(dr.useByDate + 'T00:00:00Z') : null;
  return {
    title: dr.title || catLabel(dr.category), category: dr.category, portions: dr.portions, kgPerPortion: 0.3, vegStatus: dr.vegStatus, sealIntact: dr.sealIntact, labelIntact: dr.labelIntact,
    useBy, packagedAt: null, sourceFssaiNo: dr.sourceFssaiNo || null, containerMode: 'none', pickupWithinMin: 120, attest: dr.attest,
    questionnaire: { storage: dr.storage, ingredients: dr.ingredients, allergens: dr.allergens, quantityNote: dr.quantityNote, handlingNote: dr.handlingNote, sourceFssaiNo: dr.sourceFssaiNo, packedOrUseBy: dr.useByDate },
    photos: dr.photos.map((p) => ({ id: p.id, name: p.name, scenario: p.scenario, quality: p.quality, thumb: p.thumb })),
  };
}

function currentInput(s, d) {
  if (d.tier === 2) return t2Input(s, ui.draft.t2 || t2Defaults());
  const dr = ui.draft.listing;
  if (!dr) return null;
  return { ...listingInputFromTemplate(s, d.id, dr.tplId, { portions: dr.portions, cookedMinAgo: dr.cookedMinAgo, holding: dr.holding, donorProbeC: dr.donorProbeC ?? null, containerMode: dr.containerMode, pickupWithinMin: dr.pickupWithinMin, flags: dr.flags }), attest: dr.attest };
}

function previewHtml(res) {
  if (res.error) return html`${banner('bad', res.error.message)}`;
  const t = res.data.triage;
  const cls = t.verdict === 'reject' ? 'bad' : t.verdict === 'review' ? 'warn' : 'good';
  const title = { reject: 'Would be refused', review: 'Would go to human review', accept: 'Passes listing rules', accept_conditions: 'Passes with conditions' }[t.verdict];
  return html`<div class="banner ${cls}"><strong>${title}.</strong> ${t.reasons.filter((r) => r.level !== 'info').map((r) => html`<div>${r.level === 'reject' ? '✗' : '!'} ${r.text}</div>`)}
    ${t.conditions.map((c) => html`<div>· ${c}</div>`)}<div class="small" style="margin-top:4px">Passing triage is not a food-safety test. Temperature and seals are verified by the courier at pickup.</div></div>`;
}

let previewSeq = 0;
let previewTimer = 0;
export function refreshPreview() {
  const el = document.getElementById('preview');
  if (!el) return;
  const s = getState();
  const d = s.donors[ui.donorId];
  const input = currentInput(s, d);
  if (!input) { el.innerHTML = ''; return; }
  // dry-run triage runs on the server; debounce typing and ignore answers that arrive out of order
  const seq = ++previewSeq;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const res = await read(ctx(), 'POST /donor/listings/preview', input);
    if (seq !== previewSeq) return;
    const target = document.getElementById('preview');
    if (target) target.innerHTML = res.error?.code === 'NETWORK' ? '' : previewHtml(res).__raw;
  }, 150);
}

// ---------- records ----------
function recordsTab(s, d) {
  const rows = Object.values(s.listings).filter((l) => l.donorId === d.id && l.scheduleII?.lockedAt).sort((a, b) => b.createdAt - a.createdAt);
  return html`<div class="stack"><div class="row between"><h3 style="margin:0">Locked Schedule-II records</h3><button class="btn sm" data-act="donor.csv" ${rows.length ? '' : 'disabled'}>Download CSV</button></div>
    <p class="muted small">FSS (Recovery and Distribution of Surplus Food) Regulations 2019, Reg 7: both donor and distribution organisation must keep these 12 items. They are generated automatically when custody transfers.</p>
    ${rows.length ? html`<div class="tblwrap card"><table class="tbl"><thead><tr><th>Lot</th><th>Item</th><th>Qty</th><th>Temp</th><th>Hash</th></tr></thead><tbody>${rows.map((l) => {
      const a = Object.values(s.assignments).find((x) => x.listingId === l.id && x.custody);
      return html`<tr><td class="mono">${l.lotNo}</td><td>${l.title}</td><td>${l.portions}</td><td>${a?.pickupTempC != null ? a.pickupTempC + ' C' : 'ambient'}</td><td class="mono">${l.scheduleII.lockedHash.slice(0, 10)}…</td></tr>`;
    })}</tbody></table></div>` : empty('Records appear after the first custody transfer.')}</div>`;
}

export function render(s) {
  const d = s.donors[ui.donorId];
  const tab = ui.tab.donor;
  return html`<div class="stack phone" style="max-width:980px">${header(s, d)}
    <div class="seg" role="tablist">${[['listings', 'Listings'], ['new', 'New listing'], ['records', 'Records']].map(([k, t]) => html`<button role="tab" class="${tab === k ? 'on' : ''}" data-act="donor.tab" data-t="${k}">${t}</button>`)}</div>
    ${tab === 'listings' ? listingsTab(s, d) : tab === 'new' ? newTab(s, d) : recordsTab(s, d)}</div>`;
}
export const afterRender = () => { if (ui.tab.donor === 'new') refreshPreview(); };
export const onInput = () => refreshPreview();

async function submit(tier) {
  const s = getState();
  const d = s.donors[ui.donorId];
  const input = currentInput(s, d);
  const res = await call(ctx(), 'POST /donor/listings', input);
  if (res.error) {
    ui.draft.formErr = res.error.message + (res.error.missing ? ' Missing: ' + res.error.missing.join(', ') : '');
    toast(res.error.message, 'bad');
    refresh();
    return;
  }
  const l = res.data;
  ui.draft.listing = null;
  ui.draft.t2 = null;
  ui.draft.formErr = null;
  ui.listingId = l.id;
  ui.tab.donor = 'listings';
  saveUi();
  toast(l.status === LS.REJECTED ? 'Listing refused at triage: see the reasons.' : l.status === LS.REVIEW ? 'Sent to human review.' : 'Listed. Dispatch is offering it to couriers.', l.status === LS.REJECTED ? 'bad' : 'good');
  refresh(); // re-render
}

registerActions({
  'donor.tab': (el) => { ui.tab.donor = el.dataset.t; ui.listingId = null; ui.draft.formErr = null; saveUi(); refresh(); },
  'donor.open': (el) => { ui.listingId = el.dataset.id; saveUi(); refresh(); },
  'donor.back': () => { ui.listingId = null; saveUi(); refresh(); },
  'donor.tpl': (el) => {
    ui.draft.formErr = null;
    const t = getState().donors[ui.donorId].templates.find((x) => x.id === el.dataset.id);
    ui.draft.listing = { tplId: t.id, portions: t.portions, cookedMinAgo: 40, holding: t.holding, donorProbeC: t.holding === 'hot_held' ? 66 : t.holding === 'chilled' ? 3 : null, containerMode: 'platform', pickupWithinMin: 45, flags: {}, attest: false };
    if (!['rice_dish', 'dal_curry', 'dairy_sweet', 'egg_meat_fish', 'cold_only', 'roti_dry'].includes(t.category)) ui.draft.listing.containerMode = 'none';
    refresh();
  },
  'donor.recurring': (el) => {
    const s = getState();
    const d = s.donors[ui.donorId];
    const r = d.recurring.find((x) => x.id === el.dataset.id);
    ui.draft.listing = { tplId: r.template, flags: {} };
    const t = d.templates.find((x) => x.id === r.template);
    ui.draft.listing = { tplId: t.id, portions: t.portions, cookedMinAgo: 40, holding: t.holding, donorProbeC: t.holding === 'hot_held' ? 66 : null, containerMode: ['bakery_packaged', 'packaged_sealed'].includes(t.category) ? 'none' : 'platform', pickupWithinMin: 45, flags: {}, attest: true };
    submit(1);
  },
  'donor.submit1': (el, ev) => { ev.preventDefault(); submit(1); },
  'donor.submit2': (el, ev) => { ev.preventDefault(); submit(2); },
  'donor.cancel': async (el) => {
    const r = await call(ctx(), `POST /donor/listings/${el.dataset.id}/cancel`);
    toast(r.error ? r.error.message : 'Pickup cancelled.', r.error ? 'bad' : 'info');
  },
  'donor.addTpl': async () => {
    const f = (ui.draft.tpl ||= {});
    const r = await call(ctx(), 'POST /donor/templates', { title: f.title, category: f.category || 'rice_dish', vegStatus: f.vegStatus || 'veg', holding: f.holding || 'hot_held', kgPerPortion: f.kgPerPortion, portions: f.portions });
    if (r.error) return toast(r.error.message, 'bad');
    ui.draft.tpl = null;
    toast('Dish saved to your menu.', 'good');
    refresh();
  },
  'donor.delTpl': async (el) => {
    const r = await call(ctx(), `POST /donor/templates/${el.dataset.id}/delete`);
    if (r.error) toast(r.error.message, 'bad');
    else { if (ui.draft.listing?.tplId === el.dataset.id) ui.draft.listing = null; toast('Dish removed.', 'info'); }
  },
  'donor.demoPhoto': () => {
    const s = getState();
    const dr = ui.draft.t2;
    const p = demoSealedPhoto(s.clock.now, 'pack + label (demo)');
    dr.photos.push({ id: p.id, name: `demo-photo-${dr.photos.length + 1}.jpg`, scenario: dr.scenario, quality: null, thumb: p.thumb });
    refresh();
  },
  'donor.photoFile': async (el) => {
    const f = el.files?.[0];
    if (!f) return;
    try {
      const m = await measureFile(f);
      ui.draft.t2.photos.push({ id: 'ph_up_' + Date.now(), name: f.name, scenario: ui.draft.t2.scenario, quality: m.quality, thumb: m.thumb });
      refresh();
    } catch { toast('Could not read that image.', 'bad'); }
  },
  'donor.rmPhoto': (el) => { ui.draft.t2.photos.splice(Number(el.dataset.i), 1); refresh(); },
  'donor.csv': () => {
    const s = getState();
    const rows = Object.values(s.listings).filter((l) => l.donorId === ui.donorId && l.scheduleII?.lockedAt).map((l) => buildScheduleII(s, l, Object.values(s.assignments).find((a) => a.listingId === l.id && a.custody), s.hubs[l.currentHubId]));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([scheduleIICsv(rows)], { type: 'text/csv' }));
    a.download = 'schedule-ii-records.csv';
    a.click();
  },
});
