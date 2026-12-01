// Tamper-evident safety audit log: a hash chain. Each entry commits to the previous entry's hash, so editing
// or deleting any past record breaks every later hash. (In production, anchor the head hash externally,
// e.g. daily to an append-only store, so the operator cannot silently rewrite the whole chain.)
import { sha256, stableStringify } from '../util.js';

export const GENESIS = '0'.repeat(64);

export function append(state, entry, now) {
  const log = state.audit;
  const prev = log.length ? log[log.length - 1].hash : GENESIS;
  const body = { seq: log.length + 1, ts: now, ...entry, prevHash: prev };
  body.hash = sha256(prev + stableStringify(body));
  log.push(body);
  return body;
}

// Verify the whole log, or only the entries from index `from` on when the caller already trusts the first `from` entries
// and passes the hash of the last of them as `prev` (used by the server to avoid re-hashing a long history on every change).
export function verifyChain(log, from = 0, prev = GENESIS) {
  for (let i = from; i < log.length; i++) {
    const { hash, ...rest } = log[i];
    if (rest.prevHash !== prev) return { ok: false, brokenAt: i, seq: log[i].seq, reason: 'previous-hash mismatch (entry removed or reordered)' };
    if (sha256(prev + stableStringify(rest)) !== hash) return { ok: false, brokenAt: i, seq: log[i].seq, reason: 'content hash mismatch (entry edited)' };
    prev = hash;
  }
  return { ok: true, length: log.length, head: prev };
}

export const forListing = (state, listingId) => state.audit.filter((e) => e.listingId === listingId);
