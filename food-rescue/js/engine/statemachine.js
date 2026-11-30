// Listing + assignment state machines. Illegal transitions throw, so no code path can skip a safety stage.

export class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// Listing lifecycle: Listing -> Triage -> Dispatch queue -> Pickup handover -> Hub delivery -> (fallback) Waste diversion
export const LS = Object.freeze({
  DRAFT: 'DRAFT',
  REJECTED: 'TRIAGE_REJECTED',
  REVIEW: 'PENDING_REVIEW',
  QUEUED: 'QUEUED',
  OFFERED: 'OFFERED',
  ASSIGNED: 'ASSIGNED',
  EN_ROUTE: 'EN_ROUTE_PICKUP',
  AT_PICKUP: 'AT_PICKUP',
  IN_TRANSIT: 'IN_TRANSIT',
  AT_HUB: 'AT_HUB',
  DELIVERED: 'DELIVERED',
  CLOSED: 'CLOSED',
  ABORTED: 'ABORTED_DIVERTED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
});

const T = {
  [LS.DRAFT]: [LS.REJECTED, LS.REVIEW, LS.QUEUED],
  [LS.REVIEW]: [LS.QUEUED, LS.REJECTED, LS.CANCELLED],
  [LS.QUEUED]: [LS.OFFERED, LS.ABORTED, LS.EXPIRED, LS.CANCELLED],
  [LS.OFFERED]: [LS.ASSIGNED, LS.QUEUED, LS.ABORTED, LS.EXPIRED, LS.CANCELLED],
  [LS.ASSIGNED]: [LS.EN_ROUTE, LS.QUEUED, LS.ABORTED, LS.CANCELLED],
  [LS.EN_ROUTE]: [LS.AT_PICKUP, LS.QUEUED, LS.ABORTED, LS.CANCELLED],
  // At the pickup the gate can fail: back to the queue (courier problem) or abort (unsafe food)
  [LS.AT_PICKUP]: [LS.IN_TRANSIT, LS.QUEUED, LS.ABORTED, LS.CANCELLED],
  // Once custody has transferred, the only exits are the hub or diversion
  [LS.IN_TRANSIT]: [LS.AT_HUB, LS.ABORTED],
  // A hub can reject on inspection: re-route (back to IN_TRANSIT) or divert
  [LS.AT_HUB]: [LS.DELIVERED, LS.IN_TRANSIT, LS.ABORTED],
  [LS.DELIVERED]: [LS.CLOSED],
  [LS.REJECTED]: [],
  [LS.CLOSED]: [],
  [LS.ABORTED]: [LS.CLOSED],
  [LS.EXPIRED]: [],
  [LS.CANCELLED]: [],
};

export const TERMINAL = new Set([LS.REJECTED, LS.CLOSED, LS.EXPIRED, LS.CANCELLED, LS.ABORTED, LS.DELIVERED]);
export const ACTIVE_FLOW = new Set([LS.QUEUED, LS.OFFERED, LS.ASSIGNED, LS.EN_ROUTE, LS.AT_PICKUP, LS.IN_TRANSIT, LS.AT_HUB]);

export const canTransition = (from, to) => (T[from] || []).includes(to);

export function transition(listing, to, now) {
  if (!canTransition(listing.status, to)) {
    throw new ApiError(409, 'ILLEGAL_TRANSITION', `Listing ${listing.id}: ${listing.status} -> ${to} is not allowed`);
  }
  listing.statusHistory.push({ from: listing.status, to, at: now });
  listing.status = to;
  return listing;
}

// Assignment (one per offer/attempt). A listing can have several over its life (re-assignment).
export const AS = Object.freeze({
  OFFERED: 'OFFERED',
  ACCEPTED: 'ACCEPTED',
  EN_ROUTE: 'EN_ROUTE',
  AT_PICKUP: 'AT_PICKUP',
  IN_TRANSIT: 'IN_TRANSIT',
  AT_HUB: 'AT_HUB',
  DELIVERED: 'DELIVERED',
  DECLINED: 'DECLINED',
  EXPIRED: 'EXPIRED',
  SUPERSEDED: 'SUPERSEDED',
  FAILED: 'FAILED',
});
export const AS_LIVE = new Set([AS.ACCEPTED, AS.EN_ROUTE, AS.AT_PICKUP, AS.IN_TRANSIT, AS.AT_HUB]);
export const AS_PRE_CUSTODY = new Set([AS.ACCEPTED, AS.EN_ROUTE, AS.AT_PICKUP]);

// Documented in docs/BLUEPRINT.md
export const TRANSITIONS = T;
