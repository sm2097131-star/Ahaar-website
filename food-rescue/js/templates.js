// Builds a listing request from a donor's saved template (Tier 1 "list in under 30 seconds" flow).
import { MIN, HOUR } from './util.js';
import { CATEGORIES } from './engine/risk.js';

export function listingInputFromTemplate(s, donorId, tplId, o = {}) {
  const d = s.donors[donorId];
  const t = d.templates.find((x) => x.id === tplId);
  const now = s.clock.now;
  const cat = CATEGORIES[t.category];
  return {
    title: t.title,
    category: t.category,
    portions: o.portions ?? t.portions,
    kgPerPortion: t.kgPerPortion,
    vegStatus: t.vegStatus,
    holding: o.holding ?? t.holding,
    cookedAt: cat.cooked ? now - (o.cookedMinAgo ?? 40) * MIN : null,
    coolingLogOk: o.coolingLogOk ?? t.holding === 'chilled',
    donorProbeC: o.donorProbeC ?? (t.holding === 'hot_held' ? 66 : t.holding === 'chilled' ? 3 : null),
    containerMode: o.containerMode ?? (cat.cooked ? 'platform' : 'none'),
    pickupWithinMin: o.pickupWithinMin ?? 45,
    sealIntact: true,
    labelIntact: true,
    useBy: cat.cooked ? null : now + 20 * 24 * HOUR,
    packagedAt: cat.cooked ? null : now - 30 * 24 * HOUR,
    sourceFssaiNo: cat.cooked ? null : '10012345678901',
    flags: o.flags || {},
    attest: true,
  };
}
