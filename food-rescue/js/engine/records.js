// Regulatory records, generated automatically from the custody log.
//  - Label: FSS (Recovery and Distribution of Surplus Food) Regulations 2019, Reg 6(3) (prepared food)
//    and Reg 6(2) (pre-packed food).
//  - Schedule-II: the 12-item record BOTH the donor and the distribution organisation must keep (Reg 7).
// NOTE: these records are an evidence trail. They do not transfer legal liability; the donor's duty not to hand
// over unsafe food (Reg 4(3)) and the distributor's duties (Reg 5) both continue.
import { CATEGORIES } from './risk.js';
import { fmtDateTime, fmtDate } from '../util.js';

export function buildLabel(listing, donor) {
  const cat = CATEGORIES[listing.category];
  const p = listing.prep || {};
  if (cat?.cooked) {
    return {
      regulation: 'Reg 6(3) prepared food',
      nameOfFood: listing.title,
      source: `${donor.name}, ${donor.locality} (FSSAI ${donor.fssai?.licenceNo || 'n/a'})`,
      dateOfPreparation: fmtDateTime(p.cookedAt),
      lastDateOfConsumption: fmtDateTime(listing.triage?.clock?.safeUntil),
      vegNonVeg: listing.vegStatus === 'veg' ? 'Vegetarian' : listing.vegStatus === 'egg' ? 'Non-vegetarian (contains egg)' : 'Non-vegetarian',
    };
  }
  return {
    regulation: 'Reg 6(2) pre-packed food: original label must stay intact and unmasked',
    nameOfFood: listing.title,
    source: p.sourceFssaiNo ? `Manufacturer FSSAI ${p.sourceFssaiNo}` : `${donor.name}, ${donor.locality}`,
    dateOfPreparation: fmtDateTime(p.packagedAt) === '-' ? 'As printed on pack' : fmtDateTime(p.packagedAt),
    lastDateOfConsumption: p.useBy ? fmtDate(p.useBy) : 'As printed on pack',
    vegNonVeg: listing.vegStatus === 'veg' ? 'Vegetarian' : listing.vegStatus === 'egg' ? 'Non-vegetarian (contains egg)' : listing.vegStatus === 'nonveg' ? 'Non-vegetarian' : 'As printed on pack',
  };
}

export const SCHEDULE_II_FIELDS = [
  ['donor', '1. Name and address of the food donor organisation'],
  ['sfdo', '2. Name and address of surplus food distribution organisation'],
  ['donationDate', '3. Donation date'],
  ['item', '4. Name of the food product (item)'],
  ['batchNo', '5. Batch number of food product'],
  ['manufacturingDate', '6. Date of manufacturing'],
  ['expiry', '7. Best before date or expiry date'],
  ['quantityDonated', '8. Quantity donated by food donor'],
  ['temperature', '9. Temperature of food'],
  ['quantityDistributed', '10. Quantity distributed by surplus food distribution organisation'],
  ['area', '11. Area where food is distributed'],
  ['distributionDate', '12. Date of distribution'],
];

export function buildScheduleII(state, listing, assignment, hub) {
  const donor = state.donors[listing.donorId];
  const p = listing.prep || {};
  const cat = CATEGORIES[listing.category];
  const org = state.org;
  const tempC = assignment?.gate?.step3?.tempC;
  const rec = listing.scheduleII || {};
  return {
    status: rec.lockedAt ? 'locked' : 'draft',
    lockedAt: rec.lockedAt || null,
    lockedHash: rec.lockedHash || null,
    donor: `${donor.name}, ${donor.address}`,
    sfdo: `${org.name}, ${org.address}`,
    donationDate: fmtDateTime(rec.lockedAt || listing.createdAt),
    item: listing.title,
    batchNo: listing.lotNo,
    manufacturingDate: cat?.cooked ? fmtDateTime(p.cookedAt) : p.packagedAt ? fmtDateTime(p.packagedAt) : 'As printed on pack',
    expiry: cat?.cooked ? `Consume by ${fmtDateTime(listing.triage?.clock?.safeUntil)}` : p.useBy ? fmtDate(p.useBy) : 'As printed on pack',
    quantityDonated: `${listing.portions} portions (~${listing.qtyKg} kg)`,
    temperature: tempC != null ? `${tempC} C (pickup probe)` : cat?.cooked ? 'Not yet measured' : 'Ambient (sealed/dry)',
    quantityDistributed: listing.servedAggregate != null ? `${listing.servedAggregate} portions (hub aggregate count)` : 'Pending hub report',
    area: hub ? `${hub.name}, ${hub.locality}` : 'Pending',
    distributionDate: listing.deliveredAt ? fmtDateTime(listing.deliveredAt) : 'Pending',
  };
}

export function scheduleIICsv(rows) {
  const head = SCHEDULE_II_FIELDS.map(([, l]) => `"${l.replace(/"/g, '""')}"`).join(',');
  const body = rows.map((r) => SCHEDULE_II_FIELDS.map(([k]) => `"${String(r[k] ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  return head + '\n' + body;
}
