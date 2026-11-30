// AI pre-screening triage for Tier 2 donor photos.
//
// HONESTY NOTE: this is a *simulated* vision provider. Image quality (brightness / sharpness) is measured for
// real in the browser; the semantic checks (seal tampering, label OCR, banned items) are driven by the demo
// scenario the tester selects, because no vision model is wired in. In production replace `analyzePhotos` with a
// real model call and keep the contract: output may only FAIL or FLAG a listing, it never approves one.
// Evidence for that rule: image models see surface cues only and cannot detect pathogens or toxins, and users
// over-trust an "approved" badge (automation bias).

export const PHOTO_SCENARIOS = {
  clean: 'Sealed, label readable, nothing unusual',
  tampered_seal: 'Seal looks tampered or re-glued',
  unsealed: 'Pack is open / not sealed',
  expired_label: 'Label shows an expired date',
  cut_salad_raita: 'Cut salad / raita / cooked food visible',
  buffet_leftovers: 'Buffet or plate leftovers visible',
};

export const AI_DISCLAIMER = 'Passed listing checks. This is not a food-safety test.';

export function analyzePhotos(listing, photos) {
  const checks = [];
  const add = (id, label, status, detail, source) => checks.push({ id, label, status, detail, source });

  if (!photos || photos.length === 0) {
    add('photos', 'Photos provided', 'fail', 'At least one photo of the food and one of the label are required.', 'rule');
  } else {
    add('photos', 'Photos provided', 'pass', `${photos.length} photo(s)`, 'rule');
    const measured = photos.filter((p) => p.quality);
    if (measured.length) {
      const bad = measured.find((p) => p.quality.brightness < 40 || p.quality.brightness > 235 || p.quality.sharpness < 6);
      if (bad) add('photo_quality', 'Photo quality', 'flag', `"${bad.name}" is too dark, too bright or blurred to inspect (brightness ${Math.round(bad.quality.brightness)}, sharpness ${bad.quality.sharpness.toFixed(1)}).`, 'measured');
      else add('photo_quality', 'Photo quality', 'pass', 'Brightness and sharpness are acceptable.', 'measured');
    } else add('photo_quality', 'Photo quality', 'pass', 'Demo photos (not measured).', 'simulated');

    const sc = new Set(photos.map((p) => p.scenario || 'clean'));
    if (sc.has('tampered_seal')) add('seal', 'Seal / tamper check', 'fail', 'Seal appears tampered with or re-glued.', 'simulated');
    else if (sc.has('unsealed')) add('seal', 'Seal / tamper check', 'fail', 'Pack is open or not sealed.', 'simulated');
    else add('seal', 'Seal / tamper check', 'pass', 'Seal looks intact.', 'simulated');

    if (sc.has('expired_label')) add('label_date', 'Label date (OCR)', 'fail', 'Label date reads as already expired.', 'simulated');
    else add('label_date', 'Label date (OCR)', 'pass', 'Date is readable and matches the declaration.', 'simulated');

    if (sc.has('cut_salad_raita') || sc.has('buffet_leftovers')) {
      add('banned_items', 'Restricted items', 'fail', 'Photo shows cut salad / raita / cooked or buffet leftovers: not allowed for Tier 2.', 'simulated');
    } else add('banned_items', 'Restricted items', 'pass', 'No restricted items seen.', 'simulated');
  }

  const overall = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'flag') ? 'flag' : 'pass';
  return { provider: 'simulated-vision-v0', overall, checks, disclaimer: AI_DISCLAIMER, canApprove: false };
}
