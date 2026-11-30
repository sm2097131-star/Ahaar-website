// Reliability scoring for donors and couriers. Simple, explainable formulas (no black box).
import { CFG } from '../config.js';
import { clamp } from '../util.js';

// Donor score (0-100) = 30 x questionnaire completeness + 30 x AI-triage pass rate + 40 x on-site inspection pass rate - 15 x strikes.
// Missing history counts as 0.5 (neutral) so a brand-new donor lands near 65, above the human-review threshold (40).
export function donorScore(d) {
  const r = d.reliability;
  const comp = r.questionnaireCompleteness ?? 0.5;
  const tp = r.triage.total ? r.triage.passed / r.triage.total : 0.5;
  const insTotal = r.inspections.pass + r.inspections.fail;
  const ip = insTotal ? r.inspections.pass / insTotal : 0.5;
  return Math.round(clamp(30 * comp + 30 * tp + 40 * ip - 15 * (d.strikes || 0), 0, 100));
}

export function recordDonorTriage(d, passed) {
  d.reliability.triage.total += 1;
  if (passed) d.reliability.triage.passed += 1;
  d.reliability.score = donorScore(d);
}
export function recordDonorInspection(d, ok) {
  d.reliability.inspections[ok ? 'pass' : 'fail'] += 1;
  d.reliability.score = donorScore(d);
}
export function donorStrike(d) {
  d.strikes = (d.strikes || 0) + 1;
  d.reliability.score = donorScore(d);
  if (d.strikes >= CFG.reliability.donorStrikesBlacklist) d.status = 'blacklisted';
  else if (d.strikes >= CFG.reliability.donorStrikesSuspend) d.status = 'suspended';
  return d.status;
}

export const COURIER_DELTAS = {
  delivered: +2,
  decline: -1,
  timeout: -3,
  no_depart: -12,
  no_show: -15,
  cancel_midroute: -15,
  flag: -12,
  hub_reject_fault: -15,
};

// Returns 'banned' if the courier crosses the ban line, else null.
export function courierAdjust(c, kind) {
  const delta = COURIER_DELTAS[kind] ?? 0;
  c.reliability.score = clamp(c.reliability.score + delta, 0, 100);
  if (kind === 'flag' || kind === 'hub_reject_fault') c.reliability.flags += 1;
  if (kind === 'no_show' || kind === 'no_depart' || kind === 'cancel_midroute') c.reliability.noShows += 1;
  if (kind === 'delivered') c.reliability.delivered += 1;
  if (c.reliability.score < CFG.reliability.courierBanBelow || c.reliability.flags >= CFG.reliability.flagsBeforeBan) {
    c.banned = true;
    c.status = 'offline';
    return 'banned';
  }
  return null;
}
