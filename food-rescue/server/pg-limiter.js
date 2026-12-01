// Fixed-window rate limits stored in the same Postgres transaction as each request.
export class PgLimiter {
  constructor(store) { this.store = store; this.hits = store.rateLimits; }
  take(key, max, windowMs) {
    const now = Date.now();
    let hit = this.store.getRateLimit(key);
    if (!hit || now > hit.resetAt) hit = { hits: 0, resetAt: now + windowMs };
    hit.hits += 1;
    this.store.setRateLimit(key, hit.hits, hit.resetAt);
    if (this.store.rateLimits.size > 5000) this.sweep(now);
    return hit.hits <= max;
  }
  retryAfterSec(key) {
    const h = this.store.getRateLimit(key);
    return h ? Math.max(1, Math.ceil((h.resetAt - Date.now()) / 1000)) : 1;
  }
  retryAfterMax(...keys) { return Math.max(1, ...keys.map((k) => this.retryAfterSec(k))); }
  reset(key) { this.store.deleteRateLimit(key); }
  sweep(now = Date.now()) { this.store.purgeRateLimits(now); }
}
