// Performance benchmark of the real server over loopback HTTP (in-memory database, demo mode, default password cost).
//   npm run bench           print the results
// The report generator imports runBench() and writes the figures into reports/05-performance-report.md.
// Numbers describe this machine and a single process on loopback: they are a baseline to compare against, not a capacity promise.
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { config, ROOT } from '../server/config.js';
import { startServer } from '../server/app.js';
import { append } from '../js/engine/audit.js';

const quiet = { info() {}, warn() {}, error() {} };
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

// One retry on a reset: a kept-alive socket the server has already timed out (long pauses in this single-process setup) is not a failure of the thing measured.
async function call(base, method, path, opts = {}) {
  try { return await callOnce(base, method, path, opts); } catch (e) { if (e.code !== 'ECONNRESET') throw e; agent.destroy(); return callOnce(base, method, path, opts); }
}
const csrfOf = new Map(); // session cookie -> the token its changes must carry
function callOnce(base, method, path, { cookie = '', body, gzip = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const data = body === undefined ? undefined : JSON.stringify(body);
    const t0 = performance.now();
    const req = http.request({
      host: u.hostname, port: u.port, method, path, agent,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' && csrfOf.has(cookie) ? { 'X-CSRF-Token': csrfOf.get(cookie) } : {}), ...(gzip ? { 'Accept-Encoding': 'gzip' } : {}), ...(data !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, ms: performance.now() - t0, bytes: Buffer.concat(chunks).length, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

const pct = (arr, q) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil(a.length * q) - 1)] ?? 0; };
const stats = (ms) => ({ n: ms.length, avg: +(ms.reduce((s, x) => s + x, 0) / (ms.length || 1)).toFixed(2), p50: +pct(ms, 0.5).toFixed(2), p95: +pct(ms, 0.95).toFixed(2), max: +Math.max(...ms).toFixed(2) });

async function login(base, email) {
  const r = await call(base, 'POST', '/api/auth/login', { body: { email, password: 'demo1234' } });
  if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status}`);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  csrfOf.set(cookie, JSON.parse(r.body).csrf);
  return cookie;
}

// Run `total` requests with `concurrency` in flight; returns wall time and per-request latencies.
async function load(total, concurrency, fn) {
  const lat = [];
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) { next += 1; const r = await fn(); lat.push(r.ms); }
  }));
  const wall = performance.now() - t0;
  return { requests: total, concurrency, wallMs: +wall.toFixed(0), rps: Math.round(total / (wall / 1000)), latency: stats(lat) };
}

export async function runBench({ log = () => {} } = {}) {
  // rate limits off: the benchmark is one machine hammering one account, which the production limits would (rightly) throttle
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', apiPerUserPerMin: 1e9, apiPerIpPerMin: 1e9 }, quiet);
  const base = `http://127.0.0.1:${s.port}`;
  const out = { machine: { node: process.version, platform: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model?.trim(), cores: os.cpus().length, memGb: +(os.totalmem() / 2 ** 30).toFixed(1) } };
  try {
    // 1. sign-in: dominated by the deliberate scrypt cost
    log('sign-in');
    const accounts = s.store.demoUsers().slice(0, 16).map((u) => u.email);
    const lat = [];
    for (const e of accounts) { const t0 = performance.now(); await login(base, e); lat.push(performance.now() - t0); }
    out.login = stats(lat);

    const ops = await login(base, 'ops@demo.ahaar.test');
    const donor = await login(base, 'don.banquet@demo.ahaar.test');
    const courier = await login(base, s.store.demoUsers().find((u) => u.role === 'courier').email);
    const hub = await login(base, s.store.demoUsers().find((u) => u.role === 'hub').email);

    // 2. what the browser polls every second when nothing changed
    log('state poll (unchanged)');
    const rev = JSON.parse((await call(base, 'GET', '/api/state?rev=0', { cookie: ops })).body).rev;
    out.pollUnchanged = await load(3000, 24, () => call(base, 'GET', `/api/state?rev=${rev}`, { cookie: ops }));

    // 3. full snapshot per role: cost to build, size on the wire
    log('snapshots');
    out.snapshots = {};
    for (const [role, cookie] of [['donor', donor], ['courier', courier], ['hub', hub], ['ops', ops]]) {
      const lats = [];
      let raw = 0;
      let gz = 0;
      for (let i = 0; i < 150; i++) {
        const r = await call(base, 'GET', '/api/state?rev=0', { cookie });
        lats.push(r.ms);
        raw = r.bytes;
      }
      const sample = (await call(base, 'GET', '/api/state?rev=0', { cookie })).body;
      raw = sample.length;
      gz = (await call(base, 'GET', '/api/state?rev=0', { cookie, gzip: true })).bytes;
      out.snapshots[role] = { ...stats(lats), bytesRaw: raw, bytesGzip: gz };
    }

    // 4. a mutation: cheapest ops write (bumps the revision, rebuilds and returns the ops snapshot)
    log('mutations');
    out.mutation = await load(300, 8, () => call(base, 'POST', '/api/sim/env', { cookie: ops, body: { ambientC: 30 } }));

    // 5. the whole story: run the main scenario and step the clock until the food is delivered
    log('scenario');
    const t0 = performance.now();
    await call(base, 'POST', '/api/sim/scenario', { cookie: ops, body: { id: 'happy' } });
    for (let i = 0; i < 6; i++) await call(base, 'POST', '/api/sim/step', { cookie: ops, body: { minutes: 30 } });
    out.scenarioMs = +(performance.now() - t0).toFixed(0);

    // 6. persistence and the tick loop, now that there is history
    log('persistence');
    const persist = [];
    for (let i = 0; i < 25; i++) { s.rt.dirty = true; const t = performance.now(); s.rt.persist(true); persist.push(performance.now() - t); }
    out.persist = { ...stats(persist), stateBytes: Buffer.byteLength(JSON.stringify(s.rt.state)), auditEntries: s.rt.state.audit.length };
    const ticks = [];
    for (let i = 0; i < 100; i++) { const t = performance.now(); s.rt.tick(); ticks.push(performance.now() - t); }
    out.tick = stats(ticks);
    const chain = [];
    for (let i = 0; i < 20; i++) { s.rt.invalidateChain(); const t = performance.now(); s.rt.chain(); chain.push(performance.now() - t); }
    out.chainVerify = { ...stats(chain), entries: s.rt.state.audit.length };

    // 6b. growth: pad the state with copies of the finished rescue (real hash-chained audit entries) and watch the per-save,
    // per-poll and per-verify costs rise with history. Copies are synthetic, but size, not meaning, is what these costs depend on.
    log('growth');
    out.growth = [];
    const st = s.rt.state;
    const L0 = Object.values(st.listings).find((l) => ['CLOSED', 'DELIVERED'].includes(l.status)) ?? Object.values(st.listings)[0];
    const A0 = Object.values(st.assignments).find((a) => a.listingId === L0.id);
    const trail = st.audit.filter((e) => e.listingId === L0.id);
    let made = 0;
    const grow = (to) => {
      while (made < to) {
        made += 1;
        const l = structuredClone(L0);
        l.id = `lst_g${made}`;
        st.listings[l.id] = l;
        if (A0) { const a = structuredClone(A0); a.id = `asg_g${made}`; a.listingId = l.id; st.assignments[a.id] = a; l.activeAssignmentId = a.id; }
        for (const e of trail) { const { seq, ts, prevHash, hash, ...rest } = e; append(st, { ...rest, listingId: l.id }, e.ts); }
      }
      s.rt.bump();
    };
    const probe = async () => {
      agent.destroy(); // growing the state blocks this single process for seconds; do not reuse sockets the server may have timed out
      const time = (fn, n) => { const x = []; for (let i = 0; i < n; i++) { const t0 = performance.now(); fn(); x.push(performance.now() - t0); } return stats(x).avg; };
      const opsSnap = [];
      let opsBytes = 0;
      for (let i = 0; i < 10; i++) { const r = await call(base, 'GET', '/api/state?rev=0', { cookie: ops }); opsSnap.push(r.ms); opsBytes = r.bytes; }
      const donorSnap = [];
      let donorBytes = 0;
      for (let i = 0; i < 10; i++) { const r = await call(base, 'GET', '/api/state?rev=0', { cookie: donor }); donorSnap.push(r.ms); donorBytes = r.bytes; }
      out.growth.push({
        extraListings: made, listings: Object.keys(st.listings).length, auditEntries: st.audit.length,
        stateKb: Math.round(Buffer.byteLength(JSON.stringify(st)) / 1024),
        persistMs: time(() => { s.rt.dirty = true; s.rt.persist(true); }, 5),
        chainVerifyMs: time(() => { s.rt.invalidateChain(); s.rt.chain(); }, 5),
        chainAppendMs: time(() => { append(st, { type: 'BENCH', listingId: null, data: {} }, Date.now()); s.rt.chain(); }, 5), // what a poll costs after one new entry
        opsPollMs: stats(opsSnap).avg, opsPollKb: Math.round(opsBytes / 1024),
        donorPollMs: stats(donorSnap).avg, donorPollKb: +(donorBytes / 1024).toFixed(1),
      });
    };
    await probe();
    for (const target of [250, 1000, 4000]) { grow(target); await probe(); }

    // 7. backup
    log('backup');
    const b = [];
    for (let i = 0; i < 5; i++) { const t = performance.now(); s.app.backupNow('bench'); b.push(performance.now() - t); }
    out.backup = stats(b);

    // 8. static front end: bytes with and without compression, and the cost of a cached compressed hit
    log('static');
    let rawBytes = 0;
    let gzBytes = 0;
    let files = 0;
    const walk = (dir) => { for (const f of readdirSync(dir)) { const p = join(dir, f); const st = statSync(p); if (st.isDirectory()) walk(p); else if (['.js', '.css', '.html', '.json'].includes(extname(p))) { const buf = readFileSync(p); rawBytes += buf.length; gzBytes += gzipSync(buf).length; files += 1; } } };
    for (const d of ['js', 'css']) walk(join(ROOT, d));
    const idx = readFileSync(join(ROOT, 'index.html'));
    rawBytes += idx.length; gzBytes += gzipSync(idx).length; files += 1;
    out.staticAssets = { files, bytesRaw: rawBytes, bytesGzip: gzBytes };
    await call(base, 'GET', '/js/main.js', { gzip: true }); // warm the compressed copy
    out.staticHit = await load(1000, 16, () => call(base, 'GET', '/js/main.js', { gzip: true }));

    // 9. server-side view of the same traffic
    const m = JSON.parse((await call(base, 'GET', '/api/admin/metrics', { cookie: ops })).body);
    out.serverView = { http: { total: m.http.total, avgMs: m.http.avgMs, p50Ms: m.http.p50Ms, p95Ms: m.http.p95Ms, p99Ms: m.http.p99Ms, maxMs: m.http.maxMs }, process: m.process, timers: Object.fromEntries(Object.entries(m.timers).map(([k, v]) => [k, { count: v.count, avgMs: v.avgMs, p95Ms: v.p95Ms, maxMs: v.maxMs }])) };
  } finally {
    agent.destroy();
    await s.close();
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const r = await runBench({ log: (m) => process.stderr.write(`  ... ${m}\n`) });
  console.log(JSON.stringify(r, null, 2));
}
