// Privacy notice and terms of use. Plain language. The operator names themselves and a contact address with
// AHAAR_OPERATOR_NAME and AHAAR_CONTACT_EMAIL, and sets AHAAR_LEGAL_REVIEWED=1 once a lawyer has read these pages.
import { html } from '../util.js';
import { getConfig } from '../store.js';

const who = (cfg) => cfg?.operatorName || 'the operator of this site';
const contact = (cfg) => (cfg?.contactEmail ? html`<a href="mailto:${cfg.contactEmail}">${cfg.contactEmail}</a>` : 'the contact address the operator gives you');
const draftNote = (cfg) => (cfg?.legalReviewed ? '' : html`<div class="banner warn">This is template text. ${cfg?.mode === 'demo' ? 'This copy is a demo.' : 'The operator should have a lawyer review it before real use.'}</div>`);

function privacy(cfg) {
  return html`<h1>Privacy notice</h1>
    ${draftNote(cfg)}
    <p class="muted">${who(cfg)} runs this site. Questions about your data go to ${contact(cfg)}.</p>
    <h2>What we collect</h2>
    <ul>
      <li><strong>Your account:</strong> name, email address and a password, which is stored only as a one-way hash.</li>
      <li><strong>Donors:</strong> the address and location you give, and each listing: what the food is, when it was prepared, how it was stored and the truthful-declaration you accept.</li>
      <li><strong>Couriers:</strong> vehicle and equipment, and your position while you are online and have switched on phone GPS. Photos you take in the app at a pickup (thermometer next to the sealed container) and at a hub (sealed containers).</li>
      <li><strong>Hubs:</strong> registration details, capacity and opening hours, and the number of portions you report as served.</li>
      <li><strong>Safety records:</strong> every step of a rescue is written to a record that cannot be edited without detection: times, temperatures, who held the food, and one-way hashes of one-time codes and photos.</li>
      <li><strong>Technical data:</strong> a session cookie, and the address and browser of each sign-in, kept with the session for security.</li>
    </ul>
    <h2>What we do not collect</h2>
    <p>Nothing about the people who eat the food: no names, photos, videos, ID numbers or scans. Hubs report one number, the portions served.</p>
    <h2>Why we use it</h2>
    <p>To run pickups and deliveries safely, to keep the records the food-safety rules ask donors and distribution organisations to keep (Schedule II of the 2019 Surplus Food Regulations), and to keep accounts secure. We do not sell your data and there is no advertising or tracking on this site.</p>
    <h2>Who sees what</h2>
    <p>A donor sees the courier who collects their food. A courier sees the donor's address and the hub's address for the jobs they accept. A hub sees the courier and the food addressed to it. The operator's ops staff see everything needed to run and check the service, including evidence photos. Photos are not shown to other users.</p>
    <h2>How long we keep it</h2>
    <p>Safety records are kept for as long as the rules require. Evidence photos are deleted after ${cfg?.photoKeepDays ?? 90} days; the record keeps their hashes. Sessions end after 14 days without use.</p>
    <h2>Cookies</h2>
    <p>One cookie, <code>ahaar_sid</code>, keeps you signed in. It is strictly necessary, so there is no banner. Your light or dark choice and unsent form drafts are kept in your browser's local storage.</p>
    <h2>Your choices</h2>
    <p>You can ask ${who(cfg)} (${contact(cfg)}) to show, correct or delete your account data. Records the rules require us to keep may have to stay.</p>`;
}

function terms(cfg) {
  return html`<h1>Terms of use</h1>
    ${draftNote(cfg)}
    <p class="muted">These terms are between you and ${who(cfg)}. Contact: ${contact(cfg)}.</p>
    <h2>What the service does</h2>
    <p>Ahaar helps people with surplus food connect with couriers and hubs that can use it, and records each handover. It does not prepare, inspect or certify food.</p>
    <h2>Everyone</h2>
    <ul><li>Give true information and keep your password private.</li><li>Do not use the service for anything unlawful or to harm others.</li><li>The operator can suspend an account that breaks these terms or puts people at risk.</li></ul>
    <h2>Donors</h2>
    <ul><li>Your declaration (when food was prepared, how it was stored, what it contains) must be true. It is a truthful-declaration record, not a waiver of anyone's duties.</li><li>Do not list food that was returned from a plate, taken from a buffet tray, already reheated, or that is unsafe. Households and small firms may share only factory-sealed, labelled packaged food.</li></ul>
    <h2>Couriers</h2>
    <ul><li>Carry out all five safety checks honestly and in order. Refuse a pickup you are not sure is safe: you will not be penalised for refusing.</li><li>Photos you submit must be taken with the in-app camera at the time. Faking a reading or a photo can lead to a ban.</li></ul>
    <h2>Hubs</h2>
    <ul><li>Check seals and temperature on arrival, and confirm receipt only for food you have actually received.</li><li>Report only the number of portions served. Do not film or scan the people you feed.</li></ul>
    <h2>The record is evidence, not a shield</h2>
    <p>The custody record shows who held the food, when and at what temperature. It does not transfer legal responsibility. Donors and distribution organisations keep their own duties under the Food Safety and Standards (Recovery and Distribution of Surplus Food) Regulations, 2019, and the other food-safety rules that apply to them.</p>
    <h2>No guarantees</h2>
    <p>The service is provided as it is. Pickups are not guaranteed, and a safety check lowers risk but cannot remove it. To the extent the law allows, ${who(cfg)} is not liable for loss caused by food that was prepared, stored or declared by others, or by interruptions to the service.</p>
    <h2>Changes and law</h2>
    <p>We may change these terms and will say so on this page. These terms are governed by the laws of India, and the courts of the city in which the operator is registered have jurisdiction.</p>`;
}

export function render(page) {
  const cfg = getConfig();
  return html`<article class="page prose">${page === 'terms' ? terms(cfg) : privacy(cfg)}<p><a href="#">Back</a></p></article>`;
}
