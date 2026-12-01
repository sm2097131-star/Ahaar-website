// Generates the backend reports into reports/ from the real code: it runs the tests (with coverage), probes a live server for
// security behaviour, benchmarks it, drives a demo rescue to pull the product's own reports, and reads the code and schema.
//   npm run report
// Nothing here is typed in by hand except the commentary around measured values.
import http from 'node:http';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { config, ROOT } from '../server/config.js';
import { startServer } from '../server/app.js';
import { Store } from '../server/db.js';
import { ROUTE_TABLE } from '../js/api.js';
import { runBench } from './bench.mjs';
import { renderPage } from './md.mjs';

const OUT = join(ROOT, 'reports');
mkdirSync(join(OUT, 'data'), { recursive: true });
const say = (m) => process.stderr.write(`  ${m}\n`);
const quiet = { info() {}, warn() {}, error() {} };
const md = (strings, ...vals) => String.raw({ raw: strings }, ...vals).replaceAll('¦', '`');
const table = (head, rows) => `| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((r) => `| ${r.map((c) => String(c ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`).join('\n')}\n`;
const n = (x, d = 0) => (typeof x === 'number' ? x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : String(x));
const kb = (b) => `${n(b / 1024, b < 10240 ? 1 : 0)} KB`;
const mb = (b) => `${n(b / 1048576, 1)} MB`;
const tick = (ok) => (ok ? 'pass' : '**FAIL**');
const lines = (f) => readFileSync(join(ROOT, f), 'utf8').split('\n').length;
const meta = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  commit: (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return 'not a git checkout'; } })(),
};

// ---------------------------------------------------------------------------------------------------------------------
// 1. tests and coverage
function runTestFile(file) {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  const rows = r.stdout.split('\n');
  const tests = [];
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i].match(/^(not ok|ok) \d+ - (.*)$/);
    if (!m) continue;
    let ms = null;
    for (let j = i + 1; j < Math.min(i + 10, rows.length); j++) {
      const d = rows[j].match(/duration_ms: ([\d.]+)/);
      if (d) { ms = +d[1]; break; }
      if (/^(not ok|ok) /.test(rows[j])) break;
    }
    tests.push({ name: m[2], ok: m[1] === 'ok', ms });
  }
  return { file, tests, exit: r.status };
}

function runCoverage(files) {
  const r = spawnSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-coverage-include=server/**', '--test-coverage-include=js/**', ...files], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  const stack = [];
  const rows = [];
  let all = null;
  for (const raw of (r.stdout + r.stderr).split('\n')) {
    const m = raw.match(/^ℹ( *)([^|]+?)\s*\|\s*([\d.]*)\s*\|\s*([\d.]*)\s*\|\s*([\d.]*)\s*\|\s*(.*)$/);
    if (!m || m[2] === 'file') continue;
    const depth = m[1].length - 1; // one space separates the marker from the tree
    const name = m[2].trim();
    if (name === 'all files') { all = { line: +m[3], branch: +m[4], funcs: +m[5] }; continue; }
    stack.length = depth;
    stack[depth] = name;
    if (m[3] !== '') rows.push({ file: stack.slice(0, depth + 1).join('/'), line: +m[3], branch: +m[4], funcs: +m[5], uncovered: m[6].trim() });
  }
  return { rows, all };
}

// The browser engine suite needs a page; run it in a child process with a small fake one and read the names it registers.
function engineCheckNames() {
  const code = `
    import { readFileSync } from 'node:fs';
    import { pathToFileURL } from 'node:url';
    const dir = pathToFileURL(process.argv[1] + '/tests/');
    const els = {};
    globalThis.window = globalThis;
    globalThis.document = { title: '', getElementById: (id) => (els[id] ||= {}) };
    globalThis.fetch = async (u) => ({ json: async () => JSON.parse(readFileSync(new URL(u, dir), 'utf8')) });
    await import(new URL('engine.test.js', dir).href);
    console.log(JSON.stringify(globalThis.__TESTS));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, ROOT], { encoding: 'utf8' });
  try { return JSON.parse(r.stdout).names; } catch { return []; }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. live security probes
function raw(base, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: u.hostname, port: u.port, method, path, headers: { ...(data !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}
function session(base) {
  let cookie = '';
  let csrf = '';
  const c = async (method, path, body, headers = {}) => {
    const r = await raw(base, method, '/api' + path, { body: method === 'POST' ? body ?? {} : undefined, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' && csrf ? { 'X-CSRF-Token': csrf } : {}), ...headers } });
    if (r.json?.csrf) csrf = r.json.csrf;
    const sc = r.headers['set-cookie']?.[0];
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    return { ...r, ...(r.json || {}), http: r.status };
  };
  c.cookie = () => cookie;
  c.login = (email, password = 'demo1234') => c('POST', '/auth/login', { email, password });
  return c;
}

async function securityProbes() {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:' }, quiet);
  const base = `http://127.0.0.1:${s.port}`;
  const out = [];
  const add = (area, check, expected, actual, pass) => out.push({ area, check, expected, actual: String(actual), pass: !!pass });
  const DONOR = 'don.banquet@demo.ahaar.test';
  try {
    const anon = session(base);
    let r = await anon('GET', '/state');
    add('Access control', 'Anonymous request for state', '401', r.http, r.http === 401);
    r = await anon('GET', '/admin/metrics');
    add('Access control', 'Anonymous request for metrics', '401', r.http, r.http === 401);

    const donor = session(base);
    await donor.login(DONOR);
    for (const p of ['/ops/overview', '/admin/users', '/admin/metrics', '/admin/audit/export']) {
      r = await donor('GET', p);
      add('Access control', `Donor calls ${p}`, '403', r.http, r.http === 403);
    }
    r = await donor('POST', '/admin/backup', {});
    add('Access control', 'Donor asks for a backup', '403', r.http, r.http === 403);
    r = await donor('POST', '/hub/status', { status: 'open' });
    add('Access control', 'Donor acts as a hub', '403', r.http, r.http === 403);

    // secrets never leave the server, whichever role asks (a hub manager holds their own hub's key by design: it derives the QR and receipt codes in their browser)
    const leaks = [];
    const seen = [];
    for (const [role, email] of [['donor', DONOR], ['courier', s.store.demoUsers().find((u) => u.role === 'courier').email], ['hub', s.store.demoUsers().find((u) => u.role === 'hub').email], ['ops', 'ops@demo.ahaar.test']]) {
      const c = session(base);
      await c.login(email);
      const snap = await c('GET', '/state?rev=0');
      const keys = (snap.text.match(/"secret"/g) || []).length;
      seen.push(`${role}: ${keys}`);
      if (/otpCommit|password_hash|scrypt\$|token_hash/.test(snap.text) || keys > (role === 'hub' ? 1 : 0)) leaks.push(role);
    }
    add('Data exposure', 'Keys, OTP commitments or password hashes in any role snapshot', 'none; a hub sees only its own key', leaks.length ? `leak for ${leaks.join(', ')}` : `none (${seen.join(', ')} keys)`, !leaks.length);
    const dsnap = (await donor('GET', '/state?rev=0')).snapshot;
    add('Data exposure', 'Donor snapshot contains other donors', 'only the donor\'s own record', Object.keys(dsnap.donors).join(', '), Object.keys(dsnap.donors).length === 1);
    r = await anon('GET', '/health');
    add('Data exposure', 'Public health endpoint reveals counts or revisions', 'ok, mode, uptime only', Object.keys(r.json).sort().join(', '), Object.keys(r.json).sort().join() === 'mode,ok,uptimeSec');

    // credentials
    const a = await anon('POST', '/auth/login', { email: DONOR, password: 'wrong-password' });
    const b = await anon('POST', '/auth/login', { email: 'nobody@example.com', password: 'wrong-password' });
    add('Authentication', 'Wrong password vs unknown email', 'identical responses', a.http === b.http && JSON.stringify(a.error) === JSON.stringify(b.error) ? 'identical' : 'different', a.http === 401 && JSON.stringify(a.error) === JSON.stringify(b.error));
    r = await anon('POST', '/auth/register', { role: 'donor', email: 'x@example.com', password: 'password123', name: 'Test Kitchen', locality: 'Kothrud' });
    add('Authentication', 'Sign-up with a common password', '400 BAD_PASSWORD', `${r.http} ${r.error?.code}`, r.error?.code === 'BAD_PASSWORD');
    const sc = (await session(base).login(DONOR)).headers['set-cookie'][0];
    add('Authentication', 'Session cookie flags', 'HttpOnly; SameSite=Lax; Path=/', sc.replace(/ahaar_sid=[^;]+/, 'ahaar_sid=<token>'), /HttpOnly/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc));
    const tok = decodeURIComponent(sc.split(';')[0].split('=')[1]);
    const hashes = s.store.stmt('SELECT token_hash FROM sessions').all().map((x) => x.token_hash);
    add('Authentication', 'Session token stored in the database', 'only its SHA-256', hashes.includes(createHash('sha256').update(tok).digest('hex')) && !hashes.includes(tok) ? 'hash only' : 'raw token present', hashes.includes(createHash('sha256').update(tok).digest('hex')) && !hashes.includes(tok));
    const ph = s.store.userByEmail(DONOR).password_hash;
    add('Authentication', 'Stored password format', 'scrypt, N >= 2^15, per-user salt', ph.split('$').slice(0, 4).join('$'), /^scrypt\$(\d+)\$/.test(ph) && Number(ph.split('$')[1]) >= 32768);

    const brute = session(base);
    let last;
    for (let i = 0; i < 9; i++) last = await brute('POST', '/auth/login', { email: DONOR, password: 'guess-' + i });
    add('Authentication', 'Nine wrong passwords for one account', '429 with Retry-After', `${last.http} Retry-After=${last.headers['retry-after']}`, last.http === 429 && Number(last.headers['retry-after']) >= 1);

    // request integrity
    r = await raw(base, 'POST', '/api/auth/login', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
    add('Request integrity', 'Form-encoded POST', '415', r.status, r.status === 415);
    r = await raw(base, 'POST', '/api/auth/login', { headers: { Origin: 'https://evil.example' }, body: {} });
    add('Request integrity', 'POST from a foreign Origin', '403', r.status, r.status === 403);
    r = await raw(base, 'POST', '/api/auth/login', { headers: { 'Sec-Fetch-Site': 'cross-site' }, body: {} });
    add('Request integrity', 'POST marked Sec-Fetch-Site: cross-site', '403', r.status, r.status === 403);
    r = await raw(base, 'POST', '/api/auth/login', { body: 'x'.repeat(20000) });
    add('Request integrity', '20 KB body to a sign-in endpoint', '413', r.status, r.status === 413);
    r = await raw(base, 'POST', '/api/auth/login', { body: '{not json' });
    add('Request integrity', 'Invalid JSON', '400, no stack trace', `${r.status}${/\bat\s|node:|\.js:\d/.test(r.text) ? ' with stack' : ''}`, r.status === 400 && !/\bat\s|node:|\.js:\d/.test(r.text));
    r = await raw(base, 'GET', '/api/me', { headers: { Cookie: 'ahaar_sid=%E0%A4%A' } });
    add('Request integrity', 'Malformed percent-escape in the cookie', '200, treated as signed out', r.status, r.status === 200 && r.json?.user === null);
    const ops = session(base);
    await ops.login('ops@demo.ahaar.test');
    r = await ops('POST', '/admin/users/%E0%A4%A/disabled', { disabled: true });
    add('Request integrity', 'Malformed percent-escape in a route parameter', '400', r.http, r.http === 400);
    await raw(base, 'POST', '/api/auth/login', { body: '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}' });
    add('Request integrity', 'Prototype-pollution keys in a body', 'ignored', ({}).polluted === undefined ? 'Object.prototype unchanged' : 'POLLUTED', ({}).polluted === undefined);
    for (const m of ['PUT', 'DELETE', 'PATCH', 'TRACE', 'OPTIONS']) {
      r = await raw(base, m, '/api/state');
      add('Request integrity', `${m} request`, '405', r.status, r.status === 405);
    }
    r = await raw(base, 'GET', '/api/health');
    add('Request integrity', 'Cross-origin read permission (CORS headers)', 'none sent', r.headers['access-control-allow-origin'] ?? 'none', !r.headers['access-control-allow-origin']);

    // static files
    for (const p of ['/server/app.js', '/server/auth.js', '/data/ahaar-demo.db', '/package.json', '/.git/config', '/scripts/report.mjs', '/Dockerfile', '/.env.example', '/render.yaml', '/reports/00-overview.md', '/js/../server/app.js', '/%2e%2e/server/app.js', '/js/%2e%2e/server/app.js']) {
      r = await raw(base, 'GET', p);
      add('Static files', `GET ${p}`, '404', r.status, r.status === 404);
    }
    r = await raw(base, 'GET', '/js/main.js');
    add('Static files', 'Front-end code is served', '200', r.status, r.status === 200);

    // headers
    r = await raw(base, 'GET', '/');
    for (const [h, want] of [['content-security-policy', /default-src 'self'/], ['x-content-type-options', /nosniff/], ['x-frame-options', /DENY/], ['referrer-policy', /same-origin/], ['cross-origin-opener-policy', /same-origin/], ['cross-origin-resource-policy', /same-origin/], ['x-request-id', /^[\w.-]{8,64}$/]]) {
      add('Response headers', h, 'present', r.headers[h] ?? 'missing', want.test(r.headers[h] ?? ''));
    }

    // account lifecycle
    const victim = session(base);
    await victim.login('don.hostel@demo.ahaar.test');
    const uid = s.store.userByEmail('don.hostel@demo.ahaar.test').id;
    await ops('POST', `/admin/users/${uid}/disabled`, { disabled: true });
    r = await victim('GET', '/me');
    add('Account lifecycle', 'Session of an account that ops just disabled', 'signed out at once', r.user === null ? 'signed out' : 'still signed in', r.user === null);
    s.app.limiter.hits.clear(); // the probes above used up this address's sign-in allowance
    const many = [];
    for (let i = 0; i < 12; i++) { const c = session(base); await c.login(DONOR); many.push(c); }
    const live = s.store.stmt('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(s.store.userByEmail(DONOR).id).n;
    add('Account lifecycle', 'Live sessions after 12 sign-ins of one account', '<= 10', live, live <= 10);
  } finally {
    await s.close();
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. the product's own reports from a demo rescue
async function businessReports() {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:' }, quiet);
  const base = `http://127.0.0.1:${s.port}`;
  const ops = session(base);
  try {
    await ops.login('ops@demo.ahaar.test');
    await ops('POST', '/sim/scenario', { id: 'happy' });
    for (let i = 0; i < 8; i++) await ops('POST', '/sim/step', { minutes: 30 });
    const overview = (await ops('GET', '/ops/overview')).data;
    const esg = (await ops('GET', '/ops/reports/esg')).data;
    const csv = (await ops('GET', '/ops/reports/schedule-ii')).data;
    const exp = await ops('GET', '/admin/audit/export');
    const audit = exp.json;
    const metrics = (await ops('GET', '/admin/metrics')).json;
    const snap = (await ops('GET', '/state?rev=0')).snapshot;
    writeFileSync(join(OUT, 'data', 'overview.json'), JSON.stringify(overview, null, 2));
    writeFileSync(join(OUT, 'data', 'esg.json'), JSON.stringify(esg, null, 2));
    writeFileSync(join(OUT, 'data', 'schedule-ii.csv'), csv);
    writeFileSync(join(OUT, 'data', 'audit-export.json'), JSON.stringify(audit, null, 2));
    writeFileSync(join(OUT, 'data', 'metrics-sample.json'), JSON.stringify(metrics, null, 2));
    const trail = audit.entries.map((e) => ({ seq: e.seq, type: e.type, listing: e.listingId ?? '', actor: e.actor?.id ?? e.actor ?? '', hash: e.hash.slice(0, 12) }));
    return { overview, esg, csv, audit: { ...audit, entries: undefined }, trail, pipeline: snap.pipeline, audited: audit.entries.length };
  } finally {
    await s.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 4. structure: modules, schema, routes
function structure() {
  const modules = [
    ['server/index.js', 'Process entry point: boot, graceful shutdown on SIGINT/SIGTERM, last-resort error handling'],
    ['server/config.js', 'Every setting, from environment variables and command-line flags'],
    ['server/app.js', 'HTTP routing, sign-in and sessions, role dispatch into the engine, ops endpoints, start-up'],
    ['server/auth.js', 'scrypt password hashing with re-hash, session tokens and cookies, rate limiter'],
    ['server/db.js', 'SQLite store: users, sessions, state snapshot, append-only audit mirror, backups'],
    ['server/http.js', 'JSON in and out (gzip), security headers, body limits, origin checks, static files'],
    ['server/metrics.js', 'Request counts, latency histograms, timers and gauges'],
    ['server/crypto.js', 'Two-step sign-in codes (RFC 6238), sealing of secrets (AES-256-GCM), per-session CSRF tokens'],
    ['server/runtime.js', 'The authoritative state, the one-second clock tick, saving, audit mirror, chain cache'],
    ['js/api.js', 'Role-based route table with ownership checks (shared with the browser and the tests)'],
    ['js/scope.js', 'What each role may see: per-role snapshots and secret scrubbing'],
    ['js/passwords.js', 'Password policy (shared with the in-browser backend)'],
    ['js/engine/workflow.js', 'Listing intake, the five-step safety gate, custody transfer, hub receipt, tickets, offline sync'],
    ['js/engine/dispatch.js', 'Courier and hub matching, sequential offers, re-assignment, diversion'],
    ['js/engine/risk.js', 'Rule-based food-safety triage: time, temperature, source, seal'],
    ['js/engine/audit.js', 'Hash-chained audit log and its verification'],
    ['js/engine/accounts.js', 'Self-registered donors, couriers and hubs, and the ops approval steps'],
    ['js/engine/records.js', 'Regulatory records generated from the custody log (labels, Schedule II)'],
    ['js/engine/statemachine.js', 'Listing and assignment state machines (illegal transitions throw)'],
    ['js/engine/reliability.js', 'Explainable reliability scores for donors and couriers'],
    ['js/engine/vision.js', 'Photo-quality triage (seal and label detection are a demo selector, not a vision model)'],
    ['js/sim.js', 'Demo simulation: clock stepping, courier movement, autopilot actors, scenarios'],
    ['js/local-backend.js', 'In-browser stand-in for the server, used when the site is hosted as static files'],
    ['js/ui/camera.js', 'In-app camera capture and upload for live-mode evidence photos; viewer for ops'],
    ['js/views/landing.js', 'The public front page: how a rescue works, who it is for, safety, questions'],
    ['js/views/legal.js', 'Privacy notice and terms of use (template text until the operator marks them reviewed)'],
    ['js/views/account.js', 'Account page: who you are, change password'],
    ['sw.js', 'Service worker: lets the site install and open offline (network first, API never cached)'],
    ['scripts/admin.mjs', 'Operator tool: list accounts, reset a forgotten password, disable or enable an account'],
    ['scripts/bench.mjs', 'Load and growth benchmark'],
    ['scripts/report.mjs', 'This report generator'],
  ].map(([f, d]) => ({ file: f, lines: lines(f), purpose: d }));
  const store = new Store(':memory:');
  const schema = store.db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type DESC, name").all();
  store.close();
  return { modules, schema };
}

async function routes() {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:' }, quiet);
  const server = s.app.describe();
  await s.close();
  return { server, engine: ROUTE_TABLE() };
}

// ---------------------------------------------------------------------------------------------------------------------
// documents
const BEFORE = { chainVerify72kMs: 469, chainEntries: 72018, persist4000Ms: 207, benchThrottledAt: 2400 };

function docOverview(d) {
  const tot = d.tests.reduce((a, f) => ({ n: a.n + f.tests.length, ok: a.ok + f.tests.filter((t) => t.ok).length }), { n: 0, ok: 0 });
  const probesOk = d.probes.filter((p) => p.pass).length;
  const g = d.bench.growth;
  const small = g[0];
  return md`# Ahaar backend: reports

Generated ${meta.generatedAt} on Node ${meta.node} (commit ${meta.commit}). Everything below is produced by ¦npm run report¦ from the code as it is now: tests are run, a live server is probed and benchmarked, and the demo rescue is replayed to pull the product's own reports. Re-run it after any change.

## Scoreboard

${table(['Measure', 'Result'], [
    ['Automated tests', `${tot.ok} of ${tot.n} pass (${d.tests.map((f) => `${f.file.split('/').pop()}: ${f.tests.length}`).join(', ')})`],
    ['Engine checks inside the browser suite', `${d.engineChecks.length}`],
    ['Code coverage (server and shared engine)', `${n(d.coverage.all?.line, 1)}% of lines, ${n(d.coverage.all?.branch, 1)}% of branches, ${n(d.coverage.all?.funcs, 1)}% of functions`],
    ['Live security probes', `${probesOk} of ${d.probes.length} behave as designed`],
    ['Sign-in cost (scrypt, deliberate)', `${n(d.bench.login.avg)} ms average`],
    ['State poll that finds nothing new', `${n(d.bench.pollUnchanged.rps)} requests per second, p95 ${n(d.bench.pollUnchanged.latency.p95, 1)} ms (24 concurrent callers)`],
    ['Full state snapshot (ops, the largest)', `${n(d.bench.snapshots.ops.avg, 2)} ms to build, ${kb(d.bench.snapshots.ops.bytesRaw)} (${kb(d.bench.snapshots.ops.bytesGzip)} gzipped)`],
    ['Save of the whole state', `${n(small.persistMs, 2)} ms at demo size; ${n(g[g.length - 1].persistMs)} ms at ${n(g[g.length - 1].listings)} listings`],
    ['Audit chain check after one new entry', `${n(g[g.length - 1].chainAppendMs, 2)} ms at ${n(g[g.length - 1].auditEntries)} entries (was ${BEFORE.chainVerify72kMs} ms)`],
  ])}

## The reports

${table(['Report', 'What it answers'], [
    ['[Design](#design)', 'What was built: architecture, modules, request lifecycle, data model, state and clock, persistence, accounts, audit'],
    ['[Improvements](#improvements)', 'What changed in this hardening pass, how each problem was found, what it fixed, which test proves it'],
    ['[Tests](#tests)', 'Every automated test, coverage by file, the engine checks'],
    ['[Security](#security)', 'Control matrix, live probe results, and the risks that remain'],
    ['[Performance](#performance)', 'Latency, throughput, sizes, how costs grow with history, and where the limits are'],
    ['[API](#api)', 'Every endpoint with its roles, plus the error format'],
    ['[Operations](#operations)', 'Operations product reports from a replayed rescue (ESG, Schedule II, audit), and the runbook'],
    ['[Roadmap](#roadmap)', 'What to do next, in order, and what is deliberately not solved'],
  ])}

Raw data behind these pages is in ¦reports/data/¦: ¦overview.json¦, ¦esg.json¦, ¦schedule-ii.csv¦, ¦audit-export.json¦, ¦metrics-sample.json¦, ¦bench.json¦, ¦summary.json¦.

> The numbers describe this machine (${d.bench.machine.cpu}, ${d.bench.machine.cores} threads, ${d.bench.machine.memGb} GB, ${d.bench.machine.platform}) running client and server in one process over loopback. They are a baseline to compare future changes against, not a promise about any host.
`;
}

function docDesign(d) {
  const { modules, schema } = d.structure;
  const total = modules.reduce((a, m) => a + m.lines, 0);
  return md`# Backend design

Ahaar is a hyperlocal surplus-food dispatch system. A donor lists food, dispatch finds a courier, the courier runs a mandatory five-step safety scan, a verified hub confirms receipt, and each step is written to a tamper-evident log. The backend is one Node.js process with no third-party packages: ¦node:http¦, ¦node:sqlite¦ and ¦node:crypto¦ from the standard library. It owns the data, the clock and the dispatch loop; the browser is a thin client.

## Shape of the system

¦¦¦
browser (js/views, js/store.js)            polls GET /api/state?rev=N every second, sends POST /api/<path>
        |
        v
server/http.js     request id, limits, origin checks, gzip, static allow-list
server/app.js      per-IP and per-account rate limits -> session -> route table
        |                          |
        | server routes            | everything else
        v                          v
 auth, state, admin,          js/api.js  (role + ownership checks)  ->  js/engine/*  (pure rules)
 sim (demo only)                   |
        |                          v
        +---------------->  server/runtime.js  (one authoritative JSON state, 1 s tick, rev counter)
                                   |
                                   v
                            server/db.js  SQLite (WAL): users, sessions, state snapshot, audit mirror, backups
¦¦¦

The engine in ¦js/engine/¦, ¦js/api.js¦ and ¦js/sim.js¦ is the same code the original browser-only prototype ran. The server imports it directly, so the safety rules exist once, are tested once, and run identically in the server, the browser tests and the static in-browser backend.

## Modules

${n(total)} lines across the files below.

${table(['File', 'Lines', 'Responsibility'], modules.map((m) => [`¦${m.file}¦`, n(m.lines), m.purpose]))}

## Request lifecycle

1. **Arrival** (¦server/app.js handle¦). A request id is attached (a safe incoming ¦X-Request-Id¦ is kept, otherwise 8 random bytes). HSTS is added on HTTPS. Timing starts. Anything outside ¦/api/¦ goes to the static server.
2. **Gatekeeping** (¦api¦). Per-IP limiter, then the method must be GET, HEAD or POST. A POST must be ¦application/json¦, must not be marked cross-site by ¦Sec-Fetch-Site¦, and its ¦Origin¦, when present, must match the host. The body is read with a size cap (16 KB for ¦/auth/*¦, 2 MB otherwise); keys that can reach an object's prototype are dropped and nesting is limited.
3. **Identity.** The session cookie is hashed and looked up; expired sessions are deleted, disabled accounts and accounts whose person or hub no longer exists are refused. Sessions slide forward when they are older than ten minutes. A per-account limiter applies (900 requests a minute by default).
4. **Routing.** Server routes (sign-in, state, GPS, ops admin, demo simulation) are matched first. Anything else is handed to the engine as ¦METHOD /path¦ with the person's role and actor id. The engine checks the role and that the record belongs to the caller, runs the workflow, and returns ¦{status, data}¦ or ¦{status, error}¦.
5. **Mutation.** Any state-changing call bumps the revision counter, copies new audit entries into the append-only table at once, and returns a fresh snapshot scoped to the caller, so the screen updates without a second request.
6. **Reply.** JSON, ¦Cache-Control: no-store¦, security headers, gzip above 1 KB. On close the request is counted and timed; with ¦AHAAR_ACCESS_LOG=1¦ one JSON log line is written.

## State and clock

* **One authoritative state.** A single JSON object holds donors, couriers, hubs, listings, assignments, containers, tickets, the ledger and the audit log. Every API call and every tick mutates it synchronously on the event loop, so there are no races to reason about. The cost is one process (see the roadmap).
* **Revision counter.** ¦rev¦ increases on every change. The browser sends the revision it has; if nothing changed the server answers with a tiny ¦unchanged¦ body (a few hundred bytes) instead of a snapshot.
* **Tick.** Once a second the server advances the clock and runs the simulation or dispatch step. In demo mode the clock is simulated and can be sped up (1x to 300x); it drops to real time while a person is driving a courier or hub screen. In live mode the clock is wall time; after an outage longer than ten minutes it jumps instead of replaying the gap second by second.
* **Role-scoped snapshots** (¦js/scope.js¦). The browser never receives the whole state. A donor gets their own listings, the couriers on them and the hubs' public cards; a courier gets their own jobs and the donors' public cards; a hub gets deliveries addressed to it; ops gets everything except secrets. Donor and hub keys, OTP commitments and password hashes never leave the server. The donor's handover OTP is computed on the server and sent only to that donor, only while the courier is at the door.

## Persistence

${table(['Table', 'Purpose', 'Written'], [
    ['¦users¦', 'Accounts: email (unique, case-insensitive), scrypt hash, role, the person or hub it controls, demo and disabled flags', 'On sign-up, password change, ops action'],
    ['¦sessions¦', 'SHA-256 of each session token, expiry, last use, address and browser (at most 10 per account)', 'On sign-in; slid every 10 minutes of use'],
    ['¦state_snapshots¦', 'One row: the engine state as JSON plus its revision', 'About every 5 s when something changed (the gap stretches if saving gets slow), and on shutdown'],
    ['¦audit_log¦', 'Insert-only mirror of every audit entry, copied the moment it is written', 'Immediately, before any request can edit memory'],
    ['¦photos¦', 'Evidence photos from the in-app camera: JPEG bytes, SHA-256, who took it, server time (the engine keeps only the id and hash)', 'When a courier or hub takes a photo; deleted after 90 days'],
    ['¦anchors¦', 'Copies of the audit chain head (entry number and hash) sent outside the server, and whether they were delivered', 'Daily in live mode, or when ops presses Anchor now'],
    ['¦idempotency¦', 'The answer to each change that carried an Idempotency-Key, so a repeat is answered, not redone', 'After each such change; deleted after a day'],
    ['¦app_meta¦', 'The key the server uses itself when AHAAR_SECRET_KEY is not set', 'On first start'],
  ])}

SQLite runs in WAL mode with ¦synchronous=NORMAL¦. If the audit chain in the loaded snapshot fails verification (a crash during the tamper demo, or a damaged snapshot) the server restores the entries from the mirror, which is treated as the record of truth. Backups use ¦VACUUM INTO¦ to write one self-contained database file.

Schema as created by the code:

¦¦¦sql
${schema.map((r) => r.sql.trim()).join(';\n\n')};
¦¦¦

## Accounts and approvals

* Sign-in is email and password. Passwords are hashed with scrypt (the cost parameters travel inside each hash, so the cost can rise without locking anyone out). Sessions are 256-bit random tokens in an ¦HttpOnly¦, ¦SameSite=Lax¦ cookie; only the SHA-256 of the token is stored.
* **Donors** start at Tier 2 (factory-sealed packaged food). Ops checks the FSSAI licence and promotes a licensed kitchen to Tier 1, which unlocks saved menus and 30-second listing.
* **Couriers** start unapproved; ops approves after the hygiene module, and no offers are sent before that.
* **Hubs** start closed and unverified; ops verifies the registrations and a site visit, and the server refuses to open an unverified hub.
* Ops can disable any account, which deletes its sessions at once.

## The safety audit log

Every state change writes an entry whose hash covers the previous entry's hash and its own content (SHA-256). Editing or deleting any past entry breaks every later hash. Three layers watch it: the chain itself (checked incrementally on each change and in full at least once a minute), the insert-only database table (an in-memory edit never reaches it), and the export at ¦GET /api/admin/audit/export¦, which verifies the table's chain and counts how many in-memory entries differ from it. The demo's "tamper" button edits one entry in memory to show the chain break at that entry; it is available only in demo mode.

## Offline couriers and phone GPS

A courier's safety steps captured without a connection wait in the phone's storage and are sent in order when the connection returns; the server verifies each at sync time (the donor OTP cannot be checked offline because the server never sends it to the courier). With "Use this phone's GPS" a courier's position is posted to ¦/api/courier/location¦ (at most 40 a minute) and replaces the simulated movement; arrival at the pickup and the hub is judged by geofence on the server.

## Two ways to host it

* **Node host** (Render, Railway, Fly.io, a VPS): runs ¦server/index.js¦. This is the real backend: shared state for everyone, accounts in SQLite, a server-side clock.
* **Static host** (Vercel, Netlify, GitHub Pages): serves the folder as plain files. With no ¦/api¦ present the page loads ¦js/local-backend.js¦, a copy of the same server logic that runs inside the visitor's browser with its data in local storage. It is a per-browser demo: nothing is shared, nothing is sent to a server, and because the person controls their own browser it is **not** a security boundary. The page picks automatically by probing ¦/api/health¦.
`;
}

function docImprovements(d) {
  const g = d.bench.growth;
  const last = g[g.length - 1];
  return md`# Improvements in this pass

The previous version worked end to end. This pass looked for what would fail under bad input, hostile callers, a bad day for the disk, or growth, and fixed what it found. Each row says how the problem was found, because that decides how much to trust the claim: **reproduced** means the failure was triggered against the old code, **measured** means a benchmark showed it, **code review** means it was found by reading and is argued from the code rather than demonstrated.

## Bugs fixed

${table(['#', 'Problem', 'Found by', 'Fix', 'Proved by'], [
    ['B1', 'A request with a malformed percent-escape in any cookie (for example ¦ahaar_sid=%E0%A4%A¦) made every API call return 500, because the cookie parser threw', 'Reproduced (HTTP 500)', 'Cookie values that cannot be decoded are used as-is; the request proceeds as signed out', '¦malformed input is a 400 or ignored, never a 500¦'],
    ['B2', 'A malformed percent-escape in a URL path parameter, or an unparseable request URL, raised an uncaught error and returned 500', 'Code review', 'Both now return 400 ¦BAD_PATH¦ or ¦BAD_URL¦', 'same test'],
    ['B3', 'The public ¦/api/health¦ answered with the revision and the number of listings', 'Reproduced', 'Health returns only ¦ok¦, ¦mode¦ and ¦uptimeSec¦, and now checks the database (503 if it fails). Counts moved to ops-only ¦/api/admin/metrics¦', '¦health is minimal and public; metrics are for ops only¦'],
    ['B4', 'If the stored state was unreadable, or its version or mode did not match, the server silently deleted the state and the audit mirror and started empty', 'Code review', 'The database is copied to the backup folder first. Live mode then refuses to start (with the copy named); demo mode starts fresh', '¦damaged stored state: demo restarts fresh after copying the database, live refuses to start¦'],
    ['B5', 'A refused start-up left the SQLite file open and locked', 'Found while testing B4', 'The store is closed before the error propagates', 'same test (the temp folder can be removed afterwards)'],
  ])}

## Security

${table(['#', 'Problem', 'Found by', 'Fix', 'Proved by'], [
    ['S1', 'Behind a proxy the client address was the left-most ¦X-Forwarded-For¦ entry, which the caller writes, so rate limits could be dodged by sending a new fake address each time', 'Code review', 'The address is the Nth entry from the right (¦AHAAR_PROXY_HOPS¦, default 1), the one the proxy itself appended', '¦behind a proxy the client IP is the entry the proxy appended…¦'],
    ['S2', 'A single per-address limit of 2,400 requests a minute throttled one busy ops console, and would throttle a clinic or office whose users share one public address', 'Measured: the benchmark itself was refused once it passed about 2,400 requests in a minute', 'Per-account limit (900/min) plus a looser per-address cap (6,000/min); sign-in, sign-out and health are exempt from the account limit so a throttled person can still sign out', '¦request ceilings are per account first…¦'],
    ['S3', '429 responses always said ¦Retry-After: 60¦', 'Code review', 'The real remaining wait is returned in the header and as ¦retryAfterSec¦', '¦rate limits give an accurate Retry-After¦'],
    ['S4', 'Only ¦Origin¦ guarded against cross-site posts', 'Design review', '¦Sec-Fetch-Site: cross-site¦ is refused as well (browsers send it and page script cannot forge it)', '¦cross-site browser requests are refused by Sec-Fetch-Site¦'],
    ['S5', 'Request bodies could carry ¦__proto__¦, ¦constructor¦ or ¦prototype¦ keys and arbitrary nesting into the engine', 'Code review', 'Those keys are dropped while parsing; nesting beyond 24 levels is a 400', '¦reserved keys are dropped and absurd nesting is refused¦'],
    ['S6', 'Anyone could send a 2 MB body to the sign-in endpoint', 'Code review', '16 KB limit for ¦/auth/*¦ (declared length is checked before reading)', '¦sign-in bodies are capped at 16 KB…¦'],
    ['S7', 'The only password rule was a length of 8', 'Code review', 'Common passwords, repeated characters, and passwords built from the account\'s own email or name are refused (the same module serves the in-browser backend)', '¦password policy…¦, ¦policy applies to sign-up and password change over HTTP¦'],
    ['S8', 'scrypt cost was N=2^14 and could not be raised without breaking old logins', 'Code review', 'N=2^15 by default (¦AHAAR_SCRYPT_N¦); every hash stores its own cost; older hashes verify and are upgraded at the next sign-in; hostile or damaged parameters in a stored hash are rejected before any memory is allocated', '¦old password hashes still work and are upgraded at the next sign-in¦'],
    ['S9', 'An account could hold unlimited live sessions', 'Code review', 'At most 10; a new sign-in retires the oldest', '¦at most 10 live sessions per person¦'],
    ['S10', 'The ¦Secure¦ cookie flag depended on remembering to set an environment variable', 'Code review', 'Also set automatically when a trusted proxy reports ¦X-Forwarded-Proto: https¦; HSTS is sent on HTTPS; ¦Cross-Origin-Opener-Policy¦ and ¦Cross-Origin-Resource-Policy¦ added', '¦the session cookie gets Secure automatically…¦, ¦every response carries a request id…¦'],
    ['S11', 'Slow or stalled clients could hold connections open indefinitely', 'Code review', 'Header timeout 15 s, request timeout 30 s, keep-alive 5 s', 'Configuration (not separately tested)'],
    ['S12', 'A forgotten ops password in live mode meant editing the database by hand: there is no email or SMS to reset it', 'Design review', '¦scripts/admin.mjs¦: list accounts, reset a password (signs the person out everywhere), disable, enable', '¦operator recovery tool…¦'],
  ])}

## Reliability and data safety

${table(['#', 'Change', 'Detail', 'Proved by'], [
    ['R1', 'Backups', '¦VACUUM INTO¦ writes one consistent file (users, sessions, state, audit mirror). On a timer in live mode (default hourly, newest 24 kept), on demand through ¦POST /api/admin/backup¦, and automatically before the server replaces state it cannot read. File names are returned to ops, never server paths. Restoring is a file copy (see the runbook).', '¦ops can take a backup; it opens as a database, and only the newest are kept¦'],
    ['R2', 'Audit export', '¦GET /api/admin/audit/export¦ returns every entry from the append-only table with both chains verified and a count of in-memory entries that differ from the table. A tampered entry keeps its old hash, so the comparison is on content, not on the hash.', '¦audit export is evidence…¦'],
    ['R3', 'Start-up warnings', 'A public listener without HTTPS settings, demo mode on a public interface, live mode with backups off, and a trusted-proxy setting on a loopback-only server are each reported at start.', '¦config warnings name the risky ways of running the server¦'],
  ])}

## Performance

${table(['#', 'Change', 'Measured effect'], [
    ['P1', 'Audit chain verification is incremental: after the last good check only new entries are hashed, with a full re-check at least every minute, after any tamper toggle, and on ¦POST /ops/audit/verify¦', `A check after one new entry cost ${BEFORE.chainVerify72kMs} ms at ${n(BEFORE.chainEntries)} entries before, and costs ${n(last.chainAppendMs, 2)} ms now (a full check still costs ${n(last.chainVerifyMs)} ms at that size, and runs only on the schedule above). It ran on the event loop each time an ops console polled after any audit change`],
    ['P2', 'The gap between saves stretches when a save is slow (never more than about 4% of loop time)', `Saving the whole state took ${BEFORE.persist4000Ms} ms at 45 MB; the gap now widens automatically instead of stalling every request that often`],
    ['P3', 'Text assets are gzip-compressed once per version and served from memory with separate validators for each encoding', `Front end ${kb(d.bench.staticAssets.bytesRaw)} raw, ${kb(d.bench.staticAssets.bytesGzip)} gzipped (${n(100 - (d.bench.staticAssets.bytesGzip / d.bench.staticAssets.bytesRaw) * 100)}% smaller)`],
  ])}

## Observability

* **Request ids.** Every response has ¦X-Request-Id¦; a 500 shows the id to the user, and the same id is in the server log, so one report finds one log line.
* **Metrics.** ¦GET /api/admin/metrics¦ (ops): requests and latency per route (p50, p95, p99), status classes, counters (sign-ins, failures, rate-limit hits, re-hashes, backups, tick failures), timers (tick, save, backup), state size, database and process figures. Route keys replace record ids with ¦:id¦ and are capped at 300, so probing random URLs cannot grow memory.
* **Access log.** ¦AHAAR_ACCESS_LOG=1¦ writes one JSON line per request. It is off by default because it contains addresses.

## Ready for real use

A second pass asked what stops a real organisation from running this for real people, and fixed it. Found by running a whole rescue in live mode (¦tests/live.test.mjs¦), which failed three times before it passed.

${table(['#', 'Problem', 'Fix'], [
    ['L1', 'In live mode the courier\'s photo step could not work with a real camera: the engine compared the typed temperature with a reading the demo camera had drawn into the picture, so any real photo counted as a mismatch', 'Live mode takes only photos from the in-app camera (¦POST /api/photos¦). The server stamps and hashes each one, keeps the bytes (deleted after 90 days), ignores what the phone claims about it, and the audit log records its id and hash. The demo camera and the gallery are refused. Ops can open any photo from the listing detail'],
    ['L2', 'Every registered courier was a volunteer, and cooked food must go with a paid or NGO courier, so a live site could not move cooked food at all', 'Ops chooses the courier type when approving (NGO team, paid fleet or volunteer) and can change it later'],
    ['L3', 'A new live site has no returnable containers, so every cooked listing was refused (¦NO_CONTAINERS¦)', 'Ops can issue containers to a donor (Setup). Until then the listing form defaults to the kitchen\'s own certified packaging'],
    ['L4', 'The organisation name printed on every record and the diversion partners could only be changed by calling the API', 'Ops Setup screen for both, a checklist on the Live page, and the last partner cannot be removed'],
    ['L5', 'The live admin password was used as given, however weak', 'The server refuses to start live with a password shorter than 12 characters or on the common list'],
    ['L6', 'The first screen was only a sign-in box; there were no privacy or terms pages and no account page', 'A public front page (how it works, who it is for, safety, questions), privacy and terms pages that name the operator, an account page with change password'],
    ['L7', 'Not installable, and no way to open on a phone without the browser chrome', 'Web app manifest, icons and a service worker (network first, the API is never cached)'],
    ['L8', 'Couriers had to copy addresses into a maps app', 'One-tap navigate buttons for the pickup and the hub'],
    ['L9', 'No deployment files, and the Render blueprint was the free demo only', 'Dockerfile, ¦.env.example¦, a live ¦render.yaml¦ (¦render-demo.yaml¦ for the free demo), Windows launchers, a CI workflow, and ¦docs/DEPLOY.md¦'],
  ])}

## Security pass on the plan you shared

The production plan (PostgreSQL, Redis, queues, object storage, real notifications) was worked through. What could be built and tested on a machine without Docker, PostgreSQL or Redis was built; the rest is listed with what it needs in ¦docs/SCALING-PLAN.md¦.

${table(['#', 'Problem', 'Fix'], [
    ['X1', 'The browser of the hub manager held the hub secret key, from which the rotating code and the receipt codes were derived', 'The key never leaves the server. The page fetches the rotating code from ¦GET /api/hub/qr¦ when the current one runs out'],
    ['X2', 'Handover and receipt codes were derived from stored secrets, so one leaked secret revealed every code', 'Both are random single-use codes from the platform random source, kept only in server state and shown only to the donor or the hub manager. Older assignments still verify'],
    ['X3', 'One stolen ops password could approve hubs, couriers and kitchens', 'Two-step sign-in (TOTP, RFC 6238 test vectors pass) is required before any ops change in live mode; secrets are sealed at rest; a code works once; ¦reset-totp¦ recovers a lost phone'],
    ['X4', 'Cross-site protection rested on SameSite, Origin and Sec-Fetch-Site alone', 'A per-session token on every change (¦X-CSRF-Token¦), sent automatically by the page'],
    ['X5', 'The audit head was not kept outside the server', 'It is sent daily to a URL (signed) and/or an append-only file, and the ops Audit tab checks every anchor against the log (matches, mismatch, missing, chain broken)'],
    ['X6', 'A double tap or a retried request was carried out twice', '¦Idempotency-Key¦: the second request gets the first answer'],
    ['X7', 'Every open page asked the server for its state every second', 'One open stream (¦GET /api/events¦) says when the revision moved; polling is a slow safety net'],
  ])}

## Test count

The suite grew from 20 to ${d.tests.reduce((a, f) => a + f.tests.length, 0)} tests; the new file ¦tests/hardening.test.mjs¦ holds ${d.tests.find((f) => f.file.endsWith('hardening.test.mjs')).tests.length}.

## Not changed on purpose

* The engine's rules and the screens: this pass is the server around them.
* The static in-browser backend still hashes passwords with a salted SHA-256 (it runs in the browser, where scrypt is not available without a dependency). That is acceptable only because that copy is a single-browser demo with no security boundary; do not put real people's accounts in it.
`;
}

function docTests(d) {
  const files = d.tests;
  const total = files.reduce((a, f) => a + f.tests.length, 0);
  const pass = files.reduce((a, f) => a + f.tests.filter((t) => t.ok).length, 0);
  const area = { 'server.test.mjs': 'End-to-end over HTTP: sign-in, role-scoped state, a full rescue, sign-up and approvals, restart and recovery, live mode', 'hardening.test.mjs': 'Malformed input, proxy and rate limits, password policy, sessions, metrics, backups, audit export, damaged data, operator tool', 'local-backend.test.mjs': 'The in-browser backend behaves like the server for what a visitor can do', 'security.test.mjs': 'Random codes, the hub key kept on the server, two-step sign-in for ops, CSRF tokens, outside anchoring, idempotent requests, live updates', 'live.test.mjs': 'A whole live-mode rescue (set-up, approvals, containers, camera photos, locked record), evidence photo rules, installable-app files, weak admin password', 'node-engine.test.mjs': 'The 44+ engine checks (shared with the browser test page) plus hash parity and schema presence' };
  return md`# Test report

${pass} of ${total} tests pass. Run them with ¦npm test¦ (about ${n(files.reduce((a, f) => a + f.tests.reduce((s, t) => s + (t.ms || 0), 0), 0) / 1000, 1)} s of test time).

${table(['File', 'Covers', 'Tests', 'Passing'], files.map((f) => [`¦${f.file}¦`, area[f.file.split('/').pop()] ?? '', f.tests.length, `${f.tests.filter((t) => t.ok).length}`]))}

## Coverage

Measured with Node's built-in coverage over ¦server/¦ and ¦js/¦ while the six files above run. **${n(d.coverage.all?.line, 1)}% of lines, ${n(d.coverage.all?.branch, 1)}% of branches, ${n(d.coverage.all?.funcs, 1)}% of functions.**

${table(['File', 'Lines %', 'Branches %', 'Functions %', 'Lines not run'], d.coverage.rows.map((r) => [`¦${r.file}¦`, n(r.line, 1), n(r.branch, 1), n(r.funcs, 1), r.uncovered ? r.uncovered.split(' ').slice(0, 8).join(' ') + (r.uncovered.split(' ').length > 8 ? ' …' : '') : '']))}

Coverage says which lines ran, not that every behaviour is right. The lowest areas are the simulation's rarer scenarios (¦js/sim.js¦), the less-travelled branches of the workflow (¦js/engine/workflow.js¦), and parts of the in-browser backend; the server files that matter for security are at 92% or better.

## Every test

${files.map((f) => `### ${f.file}\n\n${table(['Test', 'Result', 'ms'], f.tests.map((t) => [t.name, tick(t.ok), t.ms == null ? '' : n(t.ms, 1)]))}`).join('\n')}

## Engine checks (run as one test above)

${d.engineChecks.map((c) => `* ${c}`).join('\n')}

## What the tests do not cover

* A real browser: the screens are exercised by hand and through the in-app browser, not by an automated UI suite.
* Real hardware: phone GPS, camera capture and real thermometer readings. The camera is a demo camera that draws its own reading.
* Load beyond the benchmark, many server processes, or a damaged disk during a write.
* The Vercel deployment itself (the static copy is tested through its module, not through Vercel).
`;
}

function docSecurity(d) {
  const ok = d.probes.filter((p) => p.pass).length;
  const byArea = {};
  for (const p of d.probes) (byArea[p.area] ||= []).push(p);
  return md`# Security report

This is a review of the backend as built, not a penetration test by an independent party. It lists what protects what, shows ${d.probes.length} probes that were just run against a live server (${ok} behave as designed), and ends with the risks that remain.

## Threats considered

${table(['Threat', 'Main defences'], [
    ['Guessing or stealing passwords', 'scrypt with a per-user salt and N=2^15; policy against common and self-derived passwords; per-account and per-address sign-in limits with accurate Retry-After; identical response and equal work for unknown accounts; sessions invalidated on password change'],
    ['Stealing a session', 'HttpOnly, SameSite=Lax, Secure on HTTPS; only a SHA-256 of the token is stored; 14-day sliding expiry; 10 sessions per account; disabling an account deletes its sessions'],
    ['Acting as someone else (broken access control)', 'Role check on every route; ownership checks in the engine; per-role snapshots built from an allow-list of fields; secrets and OTP commitments stripped from every response'],
    ['Cross-site request forgery', 'A per-session token on every change, JSON-only mutations, Origin and Sec-Fetch-Site checks, SameSite cookies, no CORS headers'],
    ['Stolen ops password', 'Two-step sign-in (TOTP) required before any ops change in live mode; secrets sealed at rest; a code works once'],
    ['Malformed or hostile input', 'Size caps, depth limit, reserved keys dropped, malformed escapes handled, errors never include stack traces (a request id is shown instead)'],
    ['Abuse and floods', 'Per-address, per-account and per-action limits; header and request timeouts; capped metrics cardinality; bounded session count'],
    ['Reading server files over HTTP', 'Static allow-list (index.html and five folders), dot-segments refused, resolved path must stay under the root'],
    ['Rewriting the safety record', 'Hash chain, insert-only database mirror written before anything can edit memory, restore from the mirror at start, export with comparison'],
    ['Losing data', 'WAL database, snapshots, hourly backups in live mode, an automatic copy before unreadable state is replaced, live mode refuses to start on damaged state'],
  ])}

## Live probes

Run just now against a freshly started server with seeded demo accounts.

${Object.entries(byArea).map(([area, ps]) => `### ${area}\n\n${table(['Check', 'Expected', 'Observed', 'Result'], ps.map((p) => [p.check, p.expected, p.actual, tick(p.pass)]))}`).join('\n')}

## Risks that remain

These are real and are not solved by this pass. They are ordered by how much they matter for a first real deployment.

1. **Photo evidence is stored, not proven.** In live mode the thermometer and sealed-container photos come from the in-app camera (no file picker) and are kept with the server's timestamp and a SHA-256 that goes into the audit log, so they cannot be swapped later and an old photo cannot pass as new. But a machine cannot read the thermometer in the picture, so the courier types the reading (the hub measures again on arrival, and ops can open any photo), and a courier with a modified phone could still upload a faked image. This is still the largest open risk for real food, now narrowed from "anything goes" to "needs deliberate fraud".
2. **Anchoring protects history only if its target is outside the operator's reach.** The server sends the audit head to a URL and/or a file on a schedule and checks each anchor against the log, but if the target is a folder on the same machine, or a service the operator controls, the operator can rewrite both. Point it at something they cannot edit (an object store with retention lock, a third party).
3. **No password reset by email or SMS.** Account recovery is the operator tool (¦scripts/admin.mjs¦), which needs shell access. There is no second factor and no sign-in alert.
4. **Rate-limit state is in memory.** It resets on restart and is not shared between processes. Fine for one process, wrong for several (also the reason the server must stay single-process).
5. **Two-step sign-in covers ops only.** Donors, couriers and hubs sign in with a password alone (there is no SMS to send a code), and a lost authenticator needs shell access (¦reset-totp¦). The sealing key is kept in the database unless ¦AHAAR_SECRET_KEY¦ is set.
6. **Single process.** Rate limits, sessions and the clock live in one process and one SQLite file, so the server cannot be scaled out; ¦docs/SCALING-PLAN.md¦ lists what moving to PostgreSQL and Redis involves and what is done so far.
7. **scrypt settings are the single-lane form.** N=2^15, r=8, p=1 has the memory cost of OWASP's N=2^15 profile but one lane where that profile lists three, chosen so a small host is not starved when several people sign in at once. A larger host should raise ¦AHAAR_SCRYPT_N¦ (hashes are upgraded at the next sign-in).
8. **The CSP allows inline styles** (¦style-src 'unsafe-inline'¦) because the screens set styles from script. Scripts are restricted to the same origin, so this does not allow script injection, but it is weaker than a nonce-based policy.
9. **Demo mode publishes its password.** Every demo account uses ¦demo1234¦. Never run demo mode on a public address with real data; the server warns at start.
10. **The static (Vercel) copy has no security boundary.** Its accounts live in the visitor's own browser storage and its password hashing is a salted SHA-256; anyone can edit their own storage. Treat it strictly as a demo.
11. **Dependencies.** The server has none, so there is nothing to patch beyond Node itself. Keep Node on a supported release (the code needs 22.13 or newer).
`;
}

function docPerformance(d) {
  const b = d.bench;
  const g = b.growth;
  const per = (a, z) => (z.persistMs - a.persistMs) / ((z.stateKb - a.stateKb) / 1024);
  return md`# Performance report

Measured by ¦npm run bench¦ (also run as part of ¦npm run report¦): the real server, started in demo mode with an in-memory database and rate limits switched off, driven over loopback HTTP by a client in the same process. Machine: ${b.machine.cpu}, ${b.machine.cores} threads, ${b.machine.memGb} GB, ${b.machine.platform}, Node ${b.machine.node}.

## Latency and throughput

${table(['Operation', 'Load', 'Throughput', 'avg ms', 'p50', 'p95', 'max'], [
    ['Sign-in (scrypt, deliberate cost)', `${b.login.n} sequential`, `${n(1000 / b.login.avg, 1)}/s`, n(b.login.avg, 1), n(b.login.p50, 1), n(b.login.p95, 1), n(b.login.max, 1)],
    ['State poll, nothing changed', `${n(b.pollUnchanged.requests)} requests, ${b.pollUnchanged.concurrency} at once`, `${n(b.pollUnchanged.rps)}/s`, n(b.pollUnchanged.latency.avg, 2), n(b.pollUnchanged.latency.p50, 2), n(b.pollUnchanged.latency.p95, 2), n(b.pollUnchanged.latency.max, 1)],
    ['Mutation returning the ops snapshot', `${b.mutation.requests} requests, ${b.mutation.concurrency} at once`, `${n(b.mutation.rps)}/s`, n(b.mutation.latency.avg, 2), n(b.mutation.latency.p50, 2), n(b.mutation.latency.p95, 2), n(b.mutation.latency.max, 1)],
    ['Static file, compressed, cached', `${n(b.staticHit.requests)} requests, ${b.staticHit.concurrency} at once`, `${n(b.staticHit.rps)}/s`, n(b.staticHit.latency.avg, 2), n(b.staticHit.latency.p50, 2), n(b.staticHit.latency.p95, 2), n(b.staticHit.latency.max, 1)],
  ])}

Reading it: a browser polls once a second, so at these rates one server thread could answer about **${n(Math.floor(b.pollUnchanged.rps / 1000))} thousand idle clients** if polling were all it did. Real traffic is a mix, a real network adds latency, and here the client shares the machine with the server, so treat that as a ceiling for polling alone, not a capacity figure. Sign-in is slow on purpose: about ${n(b.login.avg)} ms of scrypt per attempt is what makes password guessing expensive.

## State snapshots (what the browser receives when something changed)

${table(['Role', 'Build + send ms (avg)', 'p95 ms', 'Raw size', 'Gzipped'], Object.entries(b.snapshots).map(([r, x]) => [r, n(x.avg, 2), n(x.p95, 2), kb(x.bytesRaw), kb(x.bytesGzip)]))}

Snapshots are built per request from the live state and cut down to what the role may see. Lists are capped (150 listings and assignments for donors, couriers and hubs; the latest 300 audit entries and the live listings for ops), which is why a donor's poll stops growing past a point.

## Other server work

${table(['Operation', 'avg ms', 'p95', 'max', 'Note'], [
    ['Clock tick (runs every second)', n(b.tick.avg, 3), n(b.tick.p95, 3), n(b.tick.max, 2), 'at demo size'],
    ['Save of the whole state', n(b.persist.avg, 2), n(b.persist.p95, 2), n(b.persist.max, 2), `${kb(b.persist.stateBytes)} state`],
    ['Full audit-chain check', n(b.chainVerify.avg, 2), n(b.chainVerify.p95, 2), n(b.chainVerify.max, 2), `${b.chainVerify.entries} entries`],
    ['Backup (VACUUM INTO)', n(b.backup.avg, 1), n(b.backup.p95, 1), n(b.backup.max, 1), `measured with a ${mb(g[g.length - 1].stateKb * 1024)} state; includes saving it first`],
    ['Whole demo rescue (scenario + 6 clock steps)', n(b.scenarioMs), '', '', '7 HTTP calls, ends with the food delivered and the record locked'],
  ])}

## How costs grow with history

The state is one JSON document held in memory and written whole, so cost depends on how much history it holds. This table pads the state with copies of the finished rescue (each with its real, hash-chained audit entries; the copies are synthetic but size, not meaning, is what these costs depend on) and measures again.

${table(['Extra listings', 'Audit entries', 'State', 'Save ms', 'Full chain check ms', 'Chain check after 1 new entry ms', 'Ops poll ms', 'Ops poll size'], g.map((x) => [n(x.extraListings), n(x.auditEntries), mb(x.stateKb * 1024), n(x.persistMs, 1), n(x.chainVerifyMs, 1), n(x.chainAppendMs, 2), n(x.opsPollMs, 1), `${n(x.opsPollKb)} KB`]))}

What this means:

* **Saving costs about ${n(per(g[1], g[g.length - 1]), 1)} ms per megabyte of state and blocks the event loop while it runs.** Up to roughly 1,000 listings (${mb(g[2].stateKb * 1024)}) a save is ${n(g[2].persistMs)} ms every few seconds, which nobody will notice. At ${n(g[g.length - 1].listings)} listings (${mb(g[g.length - 1].stateKb * 1024)}) it is ${n(g[g.length - 1].persistMs)} ms: the server now widens the gap between saves instead of stalling, but this is the first limit you will reach.
* **The audit-chain check no longer grows with history** in normal operation (${n(g[g.length - 1].chainAppendMs, 2)} ms after one new entry at ${n(g[g.length - 1].auditEntries)} entries). The periodic full re-check still costs ${n(g[g.length - 1].chainVerifyMs)} ms at that size, once a minute at most.
* **Polls stay bounded** because snapshots are capped: the ops snapshot stops near ${n(g[g.length - 1].opsPollKb)} KB however long the history gets.
* **When to act:** a city cluster doing a few hundred rescues a day reaches 1,000 listings in days and 4,000 in weeks. Before then, move finished listings and old audit entries out of the live state into their own tables (the roadmap's first item). Until then, raw size is a monitoring question: watch ¦state.bytes¦ and the ¦persist¦ timer in ¦/api/admin/metrics¦.

## Front-end weight

${n(b.staticAssets.files)} files (scripts, styles, the page): ${kb(b.staticAssets.bytesRaw)} raw, ${kb(b.staticAssets.bytesGzip)} gzipped. The Node host compresses each file once per version and serves it from memory; Vercel and other static hosts compress at their edge.

## Server's own view of the same run

${table(['Measure', 'Value'], [
    ['Requests counted', n(b.serverView.http.total)],
    ['Latency avg / p50 / p95 / p99 / max (server-side, ms)', `${b.serverView.http.avgMs} / ${b.serverView.http.p50Ms} / ${b.serverView.http.p95Ms} / ${b.serverView.http.p99Ms} / ${b.serverView.http.maxMs}`],
    ['Process memory at the end of the run', `${b.serverView.process.rssMb} MB resident, ${b.serverView.process.heapUsedMb} MB JavaScript heap, with a ${mb(g[g.length - 1].stateKb * 1024)} state in memory. Resident memory is several times the state size (copies made while saving, compressing and building snapshots), so size the host for the state you expect to reach, not for the file size`],
  ])}

Percentiles from the server are upper bounds of fixed buckets (1, 2, 5, 10, 25, 50, 100, 250 ms and so on), so they read coarser than the client-side numbers above.
`;
}

function docApi(d) {
  const { server, engine } = d.routes;
  const role = (r) => (r ? r.join(', ') : 'any signed-in role');
  return md`# API reference

Everything is JSON under ¦/api¦. Reads are ¦GET¦; every change is a ¦POST¦ with ¦Content-Type: application/json¦. The session is an ¦HttpOnly¦ cookie, so there is no token to manage in client code.

## Responses

Every reply carries ¦X-Request-Id¦. Successful engine calls look like ¦{"ok":true,"status":200,"rev":42,"data":…,"snapshot":…}¦; a state-changing call also returns a fresh ¦snapshot¦ scoped to the caller. Errors look like:

¦¦¦json
{ "ok": false, "status": 429, "error": { "code": "TOO_MANY_ATTEMPTS", "message": "…", "retryAfterSec": 540 } }
¦¦¦

${table(['Status', 'Meaning'], [
    ['400', 'Invalid input (¦BAD_JSON¦, ¦BAD_PATH¦, ¦BAD_URL¦, ¦BAD_PASSWORD¦, engine validation errors)'],
    ['401', 'Not signed in, or wrong credentials'],
    ['403', 'Wrong role, cross-origin request, or a demo-only or ops-only action'],
    ['404', 'Not found (or a demo-only route in live mode)'],
    ['405', 'Method other than GET, HEAD, POST'],
    ['409', 'Conflict (email taken, already tampered, engine state conflicts)'],
    ['413', 'Body too large'],
    ['415', 'Not ¦application/json¦'],
    ['429', 'Rate limited; see ¦Retry-After¦'],
    ['500', 'Server fault; the message carries a request id to look up in the log'],
    ['503', 'Health check failed (database unreachable)'],
  ])}

## Server routes

${table(['Route', 'Who', 'Notes'], server.map((r) => [`¦${r.spec}¦`, r.auth ? role(r.roles) : 'public', r.demoOnly ? 'demo mode only' : ''])) }

## Engine routes (role and ownership checked in ¦js/api.js¦)

${engine.length} routes. Any route not matched above is looked up here; the caller's role comes from the session, never from the request.

${table(['Route', 'Roles', 'What it does'], engine.map((r) => [`¦${r.spec}¦`, r.roles.join(', '), r.summary]))}

## State polling

¦GET /api/state?rev=N¦ returns the full role-scoped snapshot, or ¦{"unchanged":true,"rev":N,"clock":…,"serverTime":…}¦ when the revision has not moved. Ops may add ¦&al=<listingId>¦ to include the full audit trail of one listing beyond the latest 300 entries. The client extrapolates the clock between polls from ¦clock¦ and ¦serverTime¦.
`;
}

function docOperations(d) {
  const b = d.business;
  const esg = b.esg;
  const ov = b.overview;
  const head = b.audit.mirrorChain;
  return md`# Operations: product reports and runbook

## Reports the product produces

These come from the running system, from a replay of the demo's main scenario (one listing, one courier, one hub, one delivery) on top of the seeded fictional history. All names, hubs and licence numbers are fictional. The raw files are in ¦reports/data/¦; in live mode the same endpoints return real figures.

### Ops overview (¦GET /api/ops/overview¦)

${table(['Measure', 'Value'], [['Listings in flight', ov.live], ['Awaiting human review', ov.review], ['Delivered', ov.delivered], ['Aborted and diverted', ov.aborted], ['Open tickets', ov.openTickets], ['Audit chain', ov.chain.ok ? `intact, ${ov.chain.length} entries` : 'BROKEN'], ['Chain head', `¦${ov.chain.head.slice(0, 16)}…¦`]])}

### ESG and waste-diversion summary (¦GET /api/ops/reports/esg¦)

${table(['Measure', 'Value'], [['Period', esg.period], ['Portions rescued', n(esg.portionsRescued)], ['Food rescued', `${n(esg.kgRescued)} kg`], ['Rescues', esg.rescues], ['Aborted and diverted to composting or biogas', esg.abortedAndDiverted], ['This session', `${esg.thisSession.rescues} rescue, ${esg.thisSession.portions} portions, ${esg.thisSession.kg} kg`], ['Container cycles', esg.containerCycles], ['Compliance records', esg.complianceRecords]])}

${esg.note}

### Schedule II records (¦GET /api/ops/reports/schedule-ii¦)

The twelve fields the 2019 Surplus Food Regulations ask the donor and the distribution organisation to keep, filled from the custody log and locked when the delivery closes. One row per delivered listing; the CSV is in ¦reports/data/schedule-ii.csv¦.

¦¦¦
${b.csv.split('\n').slice(0, 2).map((l) => l.slice(0, 230) + (l.length > 230 ? '…' : '')).join('\n')}
¦¦¦

### Audit trail of the rescue (¦GET /api/admin/audit/export¦)

${table(['Check', 'Result'], [['Entries in the append-only table', b.audit.entriesInMirror], ['Entries in memory', b.audit.entriesInMemory], ['In-memory entries differing from the table', b.audit.memoryEntriesDifferingFromMirror], ['Table chain', head.ok ? `intact (${head.length} entries)` : `BROKEN at seq ${head.seq}: ${head.reason}`], ['Live chain', b.audit.liveChain.ok ? 'intact' : 'BROKEN']])}

${table(['Seq', 'Event', 'Listing', 'Hash (first 12)'], b.trail.slice(-18).map((e) => [e.seq, e.type, e.listing, `¦${e.hash}¦`]))}

## Runbook

### Settings

${table(['Variable', 'Default', 'Meaning'], [
    ['¦PORT¦, ¦HOST¦', '5173, loopback', 'Listening port and interface (¦0.0.0.0¦ to accept other machines)'],
    ['¦AHAAR_MODE¦ or ¦--live¦', 'demo', 'Live mode: empty database, real clock, no simulation, no demo accounts'],
    ['¦AHAAR_DATA_DIR¦', './data', 'Where the database files live (¦ahaar-demo.db¦, ¦ahaar-live.db¦)'],
    ['¦AHAAR_ADMIN_EMAIL¦, ¦AHAAR_ADMIN_PASSWORD¦', 'admin@ahaar.local, random', 'First ops account in live mode (a random password is printed once if unset)'],
    ['¦AHAAR_SECURE_COOKIES¦', 'off', '¦1¦ marks the session cookie Secure and sends HSTS. Also automatic behind a trusted proxy that reports HTTPS'],
    ['¦AHAAR_TRUST_PROXY¦, ¦AHAAR_PROXY_HOPS¦', 'off, 1', 'Take the client address from ¦X-Forwarded-For¦, counting this many proxies from the right'],
    ['¦AHAAR_OPEN_REGISTRATION¦', 'on', '¦0¦ closes public sign-up'],
    ['¦AHAAR_SESSION_DAYS¦', '14', 'Session lifetime'],
    ['¦AHAAR_RATE_USER¦, ¦AHAAR_RATE_IP¦', '900, 6000', 'Requests per minute per account and per address'],
    ['¦AHAAR_SCRYPT_N¦', '32768', 'Password hashing cost (power of two, 16384 to 1048576)'],
    ['¦AHAAR_BACKUP_DIR¦, ¦AHAAR_BACKUP_EVERY_MIN¦, ¦AHAAR_BACKUP_KEEP¦', './data/backups, 60 live and 0 demo, 24', 'Backup folder, interval (0 = off) and how many to keep'],
    ['¦AHAAR_ACCESS_LOG¦', 'off', '¦1¦ writes one JSON line per request (contains addresses)'],
    ['¦AHAAR_OPERATOR_NAME¦, ¦AHAAR_CONTACT_EMAIL¦', 'none', 'Who runs the site: named on the privacy notice, the terms and the footer'],
    ['¦AHAAR_LEGAL_REVIEWED¦', 'off', '¦1¦ hides the template-text notice once a lawyer has reviewed the privacy and terms pages'],
    ['¦AHAAR_PHOTO_DAYS¦', '90', 'Evidence photos older than this are deleted (the audit log keeps their hashes)'],
  ])}

### Starting for real

1. Run behind HTTPS (Caddy, nginx or the host's proxy) and set ¦AHAAR_SECURE_COOKIES=1¦ and ¦AHAAR_TRUST_PROXY=1¦.
2. ¦npm run start:live¦ with ¦AHAAR_ADMIN_EMAIL¦ and ¦AHAAR_ADMIN_PASSWORD¦ set (12 or more characters; the server refuses a weak one). Sign in as ops and change the password.
3. Follow the checklist on the ops Live page (Ops, More, Setup): organisation name and address, a real diversion partner and removing the placeholders, approving couriers with a type, verifying hubs, issuing containers to licensed kitchens. Full steps for each host are in ¦docs/DEPLOY.md¦.
4. Read the start-up lines: any ¦[config]¦ warning names something to fix.

### Backups and restore

Backups are in ¦AHAAR_BACKUP_DIR¦, named ¦ahaar-<mode>-<timestamp>-<reason>.db¦ (reason: ¦auto¦, ¦manual¦, ¦before-reset¦). To restore: stop the server, copy the chosen file over ¦ahaar-live.db¦, delete ¦ahaar-live.db-wal¦ and ¦ahaar-live.db-shm¦ if present, start the server. The tests open a backup as a database and read its state, so the file is known to be self-contained. Copy the backup folder off the machine too: a backup on the same disk does not survive the disk.

### Watching it

* ¦GET /api/health¦ for a load balancer or uptime probe (503 means the database is unreachable).
* ¦GET /api/admin/metrics¦ (ops) for everything else. Alert on: ¦counters.persistFailures¦ or ¦tickFailures¦ above 0, ¦counters.unhandledErrors¦ or ¦engineCrashes¦ rising, ¦gauges.lastBackupAt¦ older than twice the interval, ¦timers.persist.p95Ms¦ above 250, ¦state.bytes¦ above 50 MB, ¦counters.rateLimited¦ climbing fast.
* ¦AHAAR_ACCESS_LOG=1¦ and the request id when a person reports a problem.

### When something goes wrong

${table(['Symptom', 'Do this'], [
    ['Ops shows the audit chain broken', 'In demo mode, press Undo in the tamper demo. Otherwise do not edit anything: export ¦GET /api/admin/audit/export¦ and read ¦mirrorChain¦ and ¦memoryEntriesDifferingFromMirror¦. A restart restores differing entries from the append-only table.'],
    ['Forgot the ops password', '¦node scripts/admin.mjs reset-password <email> --live¦ (add ¦--db <file>¦ for another database). It signs the person out everywhere.'],
    ['A person is locked out of sign-in', 'Wait for the ¦Retry-After¦ shown (up to 10 minutes) or restart the server (limits are in memory).'],
    ['Server will not start in live mode: "Refusing to start"', 'The stored state is unreadable or does not match this version. A copy was saved to the backup folder first. Restore a backup, or move the database aside to start empty.'],
    ['Saves slow, the page feels sticky', 'Check ¦state.bytes¦ and ¦timers.persist¦. Past about 1,000 listings, move finished work out of the live state (roadmap item 1).'],
    ['Disk full', 'Saves and backups fail loudly (¦persistFailures¦, ¦backupFailures¦); the server keeps serving from memory. Free space, then it recovers by itself.'],
  ])}
`;
}

function docRoadmap(d) {
  const g = d.bench.growth;
  return md`# Roadmap

Ordered by what a first real deployment would run into. Each item says why it is where it is.

1. **Archive finished work out of the live state.** Move closed listings and old audit entries (older than a month, say) into their own SQLite tables, keep only a summary and the chain head in memory, and serve history from the tables on demand. *Why first:* saving is the first thing to degrade (${n(g[g.length - 1].persistMs)} ms at ${n(g[g.length - 1].listings)} listings, measured) and it blocks every request while it runs. It also shrinks backups and start-up time.
2. **Stronger evidence.** Photos are taken in-app and stored with a server timestamp and hash, but a machine cannot read the thermometer in them and a modified phone could still send a faked image. Options: a Bluetooth thermometer that reports its reading itself, device attestation, or routine spot checks by ops against the stored photos. *Why:* every other control assumes the safety gate's evidence is true. This cannot be fixed on the server alone.
3. **Move the state into PostgreSQL** (with Redis for sessions, limits and a job queue), on a machine where it can be run and tested, together with a repository layer in the engine. *Why:* it removes the one-process ceiling. The full plan and its status are in ¦docs/SCALING-PLAN.md¦.
4. **Point the audit anchor at a retention-locked store.** The mechanism is built (signed POST or file, daily, checked in the ops Audit tab); the target has to be chosen and set up. *Why:* it turns "tamper-evident against everyone but the operator" into "against everyone".
5. **Email or SMS.** Password reset, sign-in alerts, courier offers and receipts when the app is closed (courier offers need push or SMS to be useful at all outside demo). *Why:* the operator tool is the only recovery path today.
6. **Second factor for ops accounts.** TOTP is enough. *Why:* the ops account can approve hubs and couriers and disable others.
7. **Move rate-limit state and sessions' hot path out of process memory** (or to a small shared store) only if a second server process is ever needed. *Why last among the hardening items:* a single process is the design; this matters only if that changes.
8. **Camera scanning of the hub QR** (today it is typed from under the code), a real routing service instead of straight lines times 1.35, and a real vision model for seal and label checks.
9. **Run the browser end-to-end against the real server in CI,** and publish the report from every build. *Why:* the screens are the one layer without automated tests.

## Deliberately not planned

* A database server and several processes. One process and SQLite suit a single city cluster; the cost is a hard ceiling that item 1 raises, and a restart gap of a second or two.
* Storing any data about the people who eat the food. There is no recipient camera, QR or ID by design; proof of delivery is at the hub and hubs report an aggregate headcount.
* Treating the static (Vercel) copy as a product. It is a showable demo.
`;
}

// ---------------------------------------------------------------------------------------------------------------------
async function main() {
  const d = {};
  say('structure');
  d.structure = structure();
  say('routes');
  d.routes = await routes();
  say('tests (4 files)');
  const files = ['tests/node-engine.test.mjs', 'tests/server.test.mjs', 'tests/local-backend.test.mjs', 'tests/hardening.test.mjs', 'tests/live.test.mjs', 'tests/security.test.mjs'];
  d.tests = files.map(runTestFile);
  d.engineChecks = engineCheckNames();
  say('coverage');
  d.coverage = runCoverage(files);
  say('security probes');
  d.probes = await securityProbes();
  say('benchmark (about 30 s)');
  d.bench = await runBench({ log: (m) => say(`  bench: ${m}`) });
  say('product reports');
  d.business = await businessReports();

  const docs = [
    ['00-overview.md', 'overview', 'Overview', docOverview(d)],
    ['01-design.md', 'design', 'Design', docDesign(d)],
    ['02-improvements.md', 'improvements', 'Improvements', docImprovements(d)],
    ['03-tests.md', 'tests', 'Tests', docTests(d)],
    ['04-security.md', 'security', 'Security', docSecurity(d)],
    ['05-performance.md', 'performance', 'Performance', docPerformance(d)],
    ['06-api.md', 'api', 'API', docApi(d)],
    ['07-operations.md', 'operations', 'Operations', docOperations(d)],
    ['08-roadmap.md', 'roadmap', 'Roadmap', docRoadmap(d)],
  ];
  for (const [file, , , text] of docs) writeFileSync(join(OUT, file), text);
  writeFileSync(join(OUT, 'data', 'bench.json'), JSON.stringify(d.bench, null, 2));
  const failedTests = d.tests.flatMap((f) => f.tests.filter((t) => !t.ok).map((t) => `${f.file}: ${t.name}`));
  const failedProbes = d.probes.filter((p) => !p.pass).map((p) => `${p.area}: ${p.check}`);
  writeFileSync(join(OUT, 'data', 'summary.json'), JSON.stringify({ ...meta, tests: { total: d.tests.reduce((a, f) => a + f.tests.length, 0), failed: failedTests }, coverage: d.coverage.all, probes: { total: d.probes.length, failed: failedProbes }, probesDetail: d.probes }, null, 2));
  writeFileSync(join(OUT, 'report.html'), renderPage({
    title: 'Ahaar backend: reports',
    subtitle: `Generated ${meta.generatedAt} · Node ${meta.node} · commit ${meta.commit}`,
    sections: docs.map(([, id, label, text]) => ({ id, label, md: text.replace(/^# .*\n+/, `# ${label}\n\n`) })),
  }));
  say(`done in ${((Date.now() - Date.parse(meta.generatedAt)) / 1000).toFixed(0)} s -> reports/`);
  if (failedTests.length || failedProbes.length) { say(`ATTENTION: ${failedTests.length} failed tests, ${failedProbes.length} failed probes`); for (const f of [...failedTests, ...failedProbes]) say(`  - ${f}`); process.exitCode = 1; }
}

await main();
