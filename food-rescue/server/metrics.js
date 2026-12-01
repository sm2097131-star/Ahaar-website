// In-process metrics: request counts and latency per route, named counters, timers and gauges.
// Kept small and bounded (route keys are capped) so a client probing random URLs cannot grow memory.
const BUCKETS_MS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 10000];
const MAX_ROUTES = 300;

const newHist = () => ({ count: 0, errors: 0, sumMs: 0, maxMs: 0, buckets: new Array(BUCKETS_MS.length + 1).fill(0) });
const bucketOf = (ms) => { const i = BUCKETS_MS.findIndex((b) => ms <= b); return i < 0 ? BUCKETS_MS.length : i; };
// Upper bound of the bucket that holds the q-th request: a conservative estimate, never below the true value.
function quantile(h, q) {
  if (!h.count) return 0;
  const target = Math.ceil(h.count * q);
  let seen = 0;
  for (let i = 0; i < h.buckets.length; i++) {
    seen += h.buckets[i];
    if (seen >= target) return i < BUCKETS_MS.length ? Math.min(BUCKETS_MS[i], Math.ceil(h.maxMs)) : Math.ceil(h.maxMs);
  }
  return Math.ceil(h.maxMs);
}
const summary = (h) => ({
  count: h.count, errors: h.errors, avgMs: h.count ? +(h.sumMs / h.count).toFixed(2) : 0,
  p50Ms: quantile(h, 0.5), p95Ms: quantile(h, 0.95), p99Ms: quantile(h, 0.99), maxMs: +h.maxMs.toFixed(2),
});

export class Metrics {
  constructor() {
    this.startedAt = Date.now();
    this.routes = new Map();
    this.all = newHist();
    this.byStatus = {};
    this.counters = {};
    this.timers = {};
    this.gauges = {};
  }

  request(route, status, ms) {
    let h = this.routes.get(route);
    if (!h) {
      if (this.routes.size >= MAX_ROUTES) route = 'other';
      h = this.routes.get(route) || (this.routes.set(route, newHist()), this.routes.get(route));
    }
    for (const x of [h, this.all]) {
      x.count += 1;
      x.sumMs += ms;
      if (ms > x.maxMs) x.maxMs = ms;
      x.buckets[bucketOf(ms)] += 1;
      if (status >= 500) x.errors += 1;
    }
    const cls = `${Math.floor(status / 100)}xx`;
    this.byStatus[cls] = (this.byStatus[cls] || 0) + 1;
  }

  inc(name, n = 1) { this.counters[name] = (this.counters[name] || 0) + n; }
  gauge(name, v) { this.gauges[name] = v; }
  time(name, ms) {
    const t = (this.timers[name] ||= newHist());
    t.count += 1;
    t.sumMs += ms;
    if (ms > t.maxMs) t.maxMs = ms;
    t.buckets[bucketOf(ms)] += 1;
    t.lastMs = ms;
  }

  snapshot() {
    const routes = [...this.routes].map(([route, h]) => ({ route, ...summary(h) })).sort((a, b) => b.count - a.count);
    const timers = Object.fromEntries(Object.entries(this.timers).map(([k, h]) => [k, { ...summary(h), lastMs: +(h.lastMs ?? 0).toFixed(2) }]));
    return {
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      http: { total: this.all.count, byStatus: { ...this.byStatus }, ...summary(this.all), routes },
      counters: { ...this.counters },
      gauges: { ...this.gauges },
      timers,
    };
  }
}

// "/courier/assignments/asg_12/arrive" -> "/courier/assignments/:id/arrive": one key per route, not per record.
export const routeKey = (method, path) => `${method} ${path.replace(/\/[^/]*\d[^/]*/g, '/:id')}`;
