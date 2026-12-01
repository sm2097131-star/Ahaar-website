// Hardening, observability and data-safety checks for the Node backend: malformed input, proxy-aware rate limiting,
// password policy and re-hashing, session caps, metrics, backups, audit export, and safe start-up on damaged data.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../server/config.js';
import { startServer, configWarnings } from '../server/app.js';
import { Store } from '../server/db.js';
import { readJson, HttpError } from '../server/http.js';
import { Metrics, routeKey } from '../server/metrics.js';
import { needsRehash, hashPassword, verifyPassword, scryptCost } from '../server/auth.js';
import { checkPassword } from '../js/passwords.js';
import { spawnSync } from 'node:child_process';
import { Runtime } from '../server/runtime.js';
import { append, verifyChain } from '../js/engine/audit.js';

const quiet = { info() {}, warn() {}, error() {} };
const tmp = mkdtempSync(join(tmpdir(), 'ahaar-hard-'));
const running = [];
after(async () => {
  for (const s of running) await s.close().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
});

async function boot(over = {}) {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', backupDir: join(tmp, 'backups-' + running.length), ...over }, quiet);
  running.push(s);
  s.base = `http://127.0.0.1:${s.port}`;
  return s;
}

// Plain http request, so tests can send headers (and malformed bytes) that fetch would refuse or rewrite.
function raw(base, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: u.hostname, port: u.port, method, path, headers: { ...(data !== undefined && method === 'POST' ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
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

function client(base) {
  let cookie = '';
  let csrf = '';
  const c = async (method, path, body, headers = {}) => {
    const r = await raw(base, method, '/api' + path, { body: method === 'POST' ? body ?? {} : undefined, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' && csrf ? { 'X-CSRF-Token': csrf } : {}), ...headers } });
    if (r.json?.csrf) csrf = r.json.csrf;
    const sc = r.headers['set-cookie']?.[0];
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    return { ...(r.json || {}), status: r.status, headers: r.headers, text: r.text };
  };
  c.login = async (email, password = 'demo1234') => {
    const r = await c('POST', '/auth/login', { email, password });
    assert.equal(r.status, 200, `login ${email}: ${r.text}`);
    return r;
  };
  return c;
}
const OPS = 'ops@demo.ahaar.test';
const DONOR = 'don.banquet@demo.ahaar.test';

// ---------------------------------------------------------------------------------------------------------------
test('malformed input is a 400 or ignored, never a 500', async () => {
  const s = await boot();
  const anon = await raw(s.base, 'GET', '/api/me', { headers: { Cookie: 'ahaar_sid=%E0%A4%A; other=%zz' } });
  assert.equal(anon.status, 200, 'a broken cookie value must not break the request');
  assert.equal(anon.json.user, null);

  const ops = client(s.base);
  await ops.login(OPS);
  const bad = await ops('POST', '/admin/users/%E0%A4%A/disabled', { disabled: true });
  assert.equal(bad.status, 400);
  assert.equal(bad.error.code, 'BAD_PATH');

  assert.equal((await raw(s.base, 'POST', '/api/auth/login', { body: '{not json' })).status, 400);
  assert.equal((await raw(s.base, 'POST', '/api/auth/login', { body: '[1,2,3]' })).status, 401, 'a non-object body is treated as empty');
});

test('reserved keys are dropped and absurd nesting is refused', async () => {
  const mkReq = (text) => Object.assign(Readable.from([Buffer.from(text)]), { headers: {} });
  const v = await readJson(mkReq('{"a":1,"__proto__":{"isAdmin":true},"constructor":{"x":1},"n":{"prototype":2,"ok":3}}'), 1e6);
  assert.deepEqual(Object.keys(v).sort(), ['a', 'n']);
  assert.equal(Object.hasOwn(v, '__proto__'), false);
  assert.equal({}.isAdmin, undefined);
  assert.deepEqual(v.n, { ok: 3 });
  const deep = '{"a":'.repeat(40) + '1' + '}'.repeat(40);
  await assert.rejects(() => readJson(mkReq(deep), 1e6), (e) => e instanceof HttpError && e.status === 400);
});

test('sign-in bodies are capped at 16 KB, other bodies keep the larger limit', async () => {
  const s = await boot();
  const big = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(20_000) });
  const r = await raw(s.base, 'POST', '/api/auth/login', { body: big });
  assert.equal(r.status, 413);
});

test('cross-site browser requests are refused by Sec-Fetch-Site', async () => {
  const s = await boot();
  const r = await raw(s.base, 'POST', '/api/auth/login', { body: { email: DONOR, password: 'demo1234' }, headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'BAD_ORIGIN');
  const same = await raw(s.base, 'POST', '/api/auth/login', { body: { email: DONOR, password: 'demo1234' }, headers: { 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(same.status, 200);
});

test('rate limits give an accurate Retry-After', async () => {
  const s = await boot();
  const c = client(s.base);
  let last;
  for (let i = 0; i < 9; i++) last = await c('POST', '/auth/login', { email: DONOR, password: 'wrong-password-' + i });
  assert.equal(last.status, 429);
  const header = Number(last.headers['retry-after']);
  assert.ok(header >= 1 && header <= 600, `Retry-After ${header}`);
  assert.equal(last.error.retryAfterSec, header);
  assert.ok(s.app.metrics.counters.rateLimited >= 1);
});

test('request ceilings are per account first, so people sharing one address do not throttle each other', async () => {
  const s = await boot({ apiPerUserPerMin: 20 });
  const a = client(s.base);
  const b = client(s.base);
  await a.login(DONOR);
  await b.login('don.hostel@demo.ahaar.test');
  let last;
  for (let i = 0; i < 25; i++) last = await a('GET', '/state?rev=1');
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers['retry-after']) >= 1);
  assert.equal((await b('GET', '/state?rev=1')).status, 200, 'a second account on the same IP is unaffected');
  assert.equal((await a('GET', '/health')).status, 200, 'the health probe is not counted against the account');
  assert.equal((await a('POST', '/auth/logout', {})).status, 200, 'a throttled account can still sign out');
});

test('behind a proxy the client IP is the entry the proxy appended, not one the caller wrote', async () => {
  const s = await boot({ trustProxy: true, proxyHops: 1 });
  // 13 sign-ups from one real address (right-most entry) with a different forged left entry each time: the 13th is limited
  let status = 0;
  for (let i = 0; i < 13; i++) status = (await raw(s.base, 'POST', '/api/auth/register', { body: {}, headers: { 'X-Forwarded-For': `10.0.0.${i}, 203.0.113.7` } })).status;
  assert.equal(status, 429, 'forged left-hand entries must not give a fresh allowance');
  // a different real address is unaffected
  assert.equal((await raw(s.base, 'POST', '/api/auth/register', { body: {}, headers: { 'X-Forwarded-For': '10.0.0.1, 203.0.113.99' } })).status, 400);
  // with no proxy trusted the header is ignored altogether
  const direct = await boot({ trustProxy: false });
  let st = 0;
  for (let i = 0; i < 13; i++) st = (await raw(direct.base, 'POST', '/api/auth/register', { body: {}, headers: { 'X-Forwarded-For': `10.0.0.${i}` } })).status;
  assert.equal(st, 429);
});

test('password policy: common, repeated and self-derived passwords are refused', () => {
  assert.match(checkPassword('password123'), /common/);
  assert.match(checkPassword('Password123'), /common/, 'case does not matter');
  assert.match(checkPassword('aaaaaaaaaa'), /repeated/);
  assert.match(checkPassword('priya.sharma@example.com', { email: 'priya.sharma@example.com' }), /email/);
  assert.match(checkPassword('priyasharma', { email: 'priyasharma@example.com' }), /email/);
  assert.match(checkPassword('Hope Shelter', { name: 'Hope Shelter' }), /name/i);
  assert.match(checkPassword('short'), /8 characters/);
  assert.match(checkPassword('x'.repeat(129)), /too long/);
  assert.equal(checkPassword('tulsi-and-marigold-77'), null);
  assert.equal(checkPassword('demo1234') !== null, true, 'the published demo password cannot be chosen for a real account');
});

test('policy applies to sign-up and password change over HTTP', async () => {
  const s = await boot();
  const c = client(s.base);
  const reg = (password, email = 'asha@example.com') => c('POST', '/auth/register', { role: 'donor', email, password, name: 'Asha Kitchen', locality: 'Koregaon Park' });
  assert.equal((await reg('Password123')).error.code, 'BAD_PASSWORD');
  assert.equal((await reg('asha@example.com')).error.code, 'BAD_PASSWORD');
  const ok = await reg('marigold-sunrise-42');
  assert.equal(ok.status, 201, ok.text);
  assert.equal((await c('POST', '/auth/password', { current: 'marigold-sunrise-42', next: 'marigold-sunrise-42' })).error.code, 'BAD_PASSWORD');
  assert.equal((await c('POST', '/auth/password', { current: 'marigold-sunrise-42', next: 'password1234' })).error.code, 'BAD_PASSWORD');
  assert.equal((await c('POST', '/auth/password', { current: 'marigold-sunrise-42', next: 'saffron-monsoon-91' })).status, 200);
});

test('old password hashes still work and are upgraded at the next sign-in', async () => {
  const cost = scryptCost();
  assert.ok(cost.N >= 32768, `current cost N=${cost.N}`);
  const salt = randomBytes(16);
  const legacy = `scrypt$16384$8$1$${salt.toString('base64')}$${scryptSync('legacy-secret-9', salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64')}`;
  assert.equal(needsRehash(legacy), true);
  assert.equal(await verifyPassword('legacy-secret-9', legacy), true);
  assert.equal(await verifyPassword('wrong', legacy), false);
  assert.equal(needsRehash(await hashPassword('x-new-secret-1')), false);
  // hostile or damaged parameters are rejected, not honoured
  assert.equal(await verifyPassword('x', 'scrypt$1073741824$8$1$c2FsdA==$aGFzaA=='), false);
  assert.equal(await verifyPassword('x', 'scrypt$3$8$1$c2FsdA==$aGFzaA=='), false, 'N must be a power of two');

  const s = await boot();
  const user = s.store.userByEmail(DONOR);
  s.store.setPassword(user.id, legacy);
  const c = client(s.base);
  assert.equal((await c('POST', '/auth/login', { email: DONOR, password: 'demo1234' })).status, 401);
  s.store.setPassword(user.id, `scrypt$16384$8$1$${salt.toString('base64')}$${scryptSync('demo1234', salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64')}`);
  await c.login(DONOR);
  assert.match(s.store.userByEmail(DONOR).password_hash, new RegExp(`^scrypt\\$${cost.N}\\$`));
  assert.equal(s.app.metrics.counters.passwordsRehashed, 1);
  await c.login(DONOR); // and the upgraded hash works
});

test('at most 10 live sessions per person', async () => {
  const s = await boot();
  const u = s.store.userByEmail(DONOR);
  const devices = [];
  for (let i = 0; i < 12; i++) { const c = client(s.base); await c.login(DONOR); devices.push(c); }
  assert.equal(s.store.stmt('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(u.id).n, 10);
  assert.equal((await devices[0]('GET', '/me')).user, null, 'the oldest device was signed out');
  assert.equal((await devices[11]('GET', '/me')).user.email, DONOR, 'the newest is still signed in');
});

test('health is minimal and public; metrics are for ops only', async () => {
  const s = await boot();
  const h = await raw(s.base, 'GET', '/api/health');
  assert.equal(h.status, 200);
  assert.deepEqual(Object.keys(h.json).sort(), ['mode', 'ok', 'uptimeSec']);

  const c = client(s.base);
  assert.equal((await c('GET', '/admin/metrics')).status, 401);
  await c.login(DONOR);
  assert.equal((await c('GET', '/admin/metrics')).status, 403);
  await c.login(OPS);
  await c('GET', '/state?rev=0');
  await c('GET', '/ops/overview');
  await c('POST', '/auth/login', { email: 'nobody@example.com', password: 'whatever-it-is' });
  const m = await c('GET', '/admin/metrics');
  assert.equal(m.status, 200);
  assert.equal(m.mode, 'demo');
  assert.ok(m.http.total >= 5);
  assert.ok(m.http.routes.some((r) => r.route === 'GET /state'));
  assert.ok(m.http.routes.some((r) => r.route === 'GET /ops/overview'));
  assert.ok(m.counters.loginFailures >= 1 && m.counters.loginSuccess >= 2);
  assert.ok(m.state.listings >= 0 && m.state.auditEntries >= 0 && m.db.users >= 17);
  assert.ok(m.process.rssMb > 0);
  assert.ok(m.http.p95Ms >= m.http.p50Ms);
  assert.ok(!/scrypt\$|token_hash|secret|cookie/i.test(JSON.stringify(m)), 'metrics carry no credentials');
});

test('metrics: one key per route, bounded memory', () => {
  assert.equal(routeKey('POST', '/courier/assignments/asg_12/gate/3'), 'POST /courier/assignments/:id/gate/:id');
  assert.equal(routeKey('GET', '/state'), 'GET /state');
  const m = new Metrics();
  for (let i = 0; i < 1000; i++) m.request(`GET /probe/${'x'.repeat(i % 7)}-${i}`, 404, 1);
  assert.ok(m.routes.size <= 301, `routes tracked: ${m.routes.size}`);
  const snap = m.snapshot();
  assert.equal(snap.http.total, 1000);
  assert.equal(snap.http.byStatus['4xx'], 1000);
});

test('every response carries a request id (a safe incoming one is kept) and the security headers', async () => {
  const s = await boot();
  const a = await raw(s.base, 'GET', '/api/health');
  assert.match(a.headers['x-request-id'], /^[0-9a-f]{16}$/);
  const b = await raw(s.base, 'GET', '/api/health', { headers: { 'X-Request-Id': 'trace-abc12345' } });
  assert.equal(b.headers['x-request-id'], 'trace-abc12345');
  const c = await raw(s.base, 'GET', '/api/health', { headers: { 'X-Request-Id': 'bad id with spaces\t' } });
  assert.match(c.headers['x-request-id'], /^[0-9a-f]{16}$/);
  for (const h of ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'cross-origin-opener-policy', 'cross-origin-resource-policy']) assert.ok(a.headers[h], h);
  assert.equal(a.headers['strict-transport-security'], undefined, 'HSTS only when served over HTTPS');
  const secure = await boot({ secureCookies: true });
  assert.match((await raw(secure.base, 'GET', '/api/health')).headers['strict-transport-security'], /max-age=\d+/);
  const proxied = await boot({ trustProxy: true });
  assert.ok((await raw(proxied.base, 'GET', '/api/health', { headers: { 'X-Forwarded-Proto': 'https' } })).headers['strict-transport-security']);
});

test('the session cookie gets Secure automatically when a trusted proxy says the request was HTTPS', async () => {
  const s = await boot({ trustProxy: true });
  const r = await raw(s.base, 'POST', '/api/auth/login', { body: { email: DONOR, password: 'demo1234' }, headers: { 'X-Forwarded-Proto': 'https' } });
  assert.match(r.headers['set-cookie'][0], /; Secure/);
  const plain = await raw(s.base, 'POST', '/api/auth/login', { body: { email: DONOR, password: 'demo1234' } });
  assert.doesNotMatch(plain.headers['set-cookie'][0], /Secure/);
});

test('ops can take a backup; it opens as a database, and only the newest are kept', async () => {
  const dir = join(tmp, 'manual-backups');
  const s = await boot({ backupDir: dir, backupKeep: 2 });
  const c = client(s.base);
  await c.login(DONOR);
  assert.equal((await c('POST', '/admin/backup', {})).status, 403);
  await c.login(OPS);
  let r;
  for (let i = 0; i < 4; i++) { r = await c('POST', '/admin/backup', {}); assert.equal(r.status, 200, r.text); await new Promise((x) => setTimeout(x, 5)); }
  assert.match(r.file, /^ahaar-demo-.*-manual\.db$/);
  assert.ok(!r.file.includes('/') && !r.file.includes('\\'), 'no server path is revealed');
  const files = readdirSync(dir);
  assert.equal(files.length, 2, 'older backups are pruned');
  const copy = new DatabaseSync(join(dir, r.file));
  assert.ok(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n >= 17);
  const snap = copy.prepare('SELECT json FROM state_snapshots WHERE id = 1').get();
  assert.equal(JSON.parse(snap.json).meta.version, 1, 'the backup holds the current state, not only the accounts');
  copy.close();
});

test('audit export is evidence: the append-only chain is verified, and edits in memory are detected', async () => {
  const s = await boot();
  const c = client(s.base);
  assert.equal((await c('GET', '/admin/audit/export')).status, 401);
  await c.login(OPS);
  assert.equal((await c('POST', '/sim/scenario', { id: 'happy' })).status, 200);
  for (let i = 0; i < 6; i++) await c('POST', '/sim/step', { minutes: 30 });
  const clean = await c('GET', '/admin/audit/export');
  assert.equal(clean.status, 200);
  assert.match(clean.headers['content-disposition'], /attachment/);
  assert.equal(clean.mirrorChain.ok, true);
  assert.equal(clean.liveChain.ok, true);
  assert.ok(clean.entries.length >= 10);
  assert.equal(clean.entriesInMirror, clean.entriesInMemory);
  assert.equal(clean.memoryEntriesDifferingFromMirror, 0);
  await c('POST', '/sim/tamper', {});
  const dirty = await c('GET', '/admin/audit/export');
  assert.equal(dirty.mirrorChain.ok, true, 'the append-only copy is untouched');
  assert.equal(dirty.liveChain.ok, false);
  assert.ok(dirty.memoryEntriesDifferingFromMirror >= 1);
});

test('damaged stored state: demo restarts fresh after copying the database, live refuses to start', async () => {
  const mk = async (mode) => {
    const dir = join(tmp, 'dmg-' + mode);
    const dbFile = join(dir, `ahaar-${mode}.db`);
    const cfg = { dbFile, backupDir: join(dir, 'backups'), mode, adminPassword: 'a-long-admin-secret-1' };
    const first = await startServer({ ...config, host: '127.0.0.1', port: 0, ...cfg }, quiet);
    await first.close();
    const db = new DatabaseSync(dbFile);
    db.prepare("UPDATE state_snapshots SET json = '{broken' WHERE id = 1").run();
    db.close();
    return cfg;
  };
  const demo = await mk('demo');
  const again = await startServer({ ...config, host: '127.0.0.1', port: 0, ...demo }, quiet);
  running.push(again);
  assert.ok(again.rt.state.listings, 'demo started with a fresh world');
  const saved = readdirSync(demo.backupDir);
  assert.equal(saved.length, 1);
  assert.match(saved[0], /before-reset/);

  const live = await mk('live');
  await assert.rejects(() => startServer({ ...config, host: '127.0.0.1', port: 0, ...live }, quiet), /Refusing to start/);
  assert.equal(readdirSync(live.backupDir).length, 1, 'the damaged database was copied before anything else happened');
  const copy = new DatabaseSync(join(live.backupDir, readdirSync(live.backupDir)[0]));
  assert.equal(copy.prepare('SELECT json FROM state_snapshots WHERE id = 1').get().json, '{broken', 'nothing was overwritten');
  copy.close();
});

test('text assets are served compressed once per version, with revalidation', async () => {
  const s = await boot();
  const path = '/js/api.js';
  const original = readFileSync(join(config.root, 'js', 'api.js'));
  const gz = await raw(s.base, 'GET', path, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.match(gz.headers.vary, /Accept-Encoding/);
  const plain = await raw(s.base, 'GET', path, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(Buffer.byteLength(plain.text), original.length);
  assert.notEqual(gz.headers.etag, plain.headers.etag, 'the two encodings have different validators');
  const again = await raw(s.base, 'GET', path, { headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': gz.headers.etag } });
  assert.equal(again.status, 304);
  const head = await raw(s.base, 'HEAD', path, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});

test('config warnings name the risky ways of running the server', () => {
  const base = { ...config, host: null, secureCookies: false, trustProxy: false, mode: 'demo' };
  assert.deepEqual(configWarnings(base), []);
  assert.equal(configWarnings({ ...base, host: '0.0.0.0' }).length, 2, 'public + no HTTPS settings, and open demo accounts');
  assert.equal(configWarnings({ ...base, host: '0.0.0.0', secureCookies: true }).length, 1);
  assert.match(configWarnings({ ...base, mode: 'live', backupEveryMin: 0 }).join(' '), /backups switched off/);
  assert.match(configWarnings({ ...base, trustProxy: true }).join(' '), /TRUST_PROXY/);
  const safeLive = { ...base, mode: 'live', host: '0.0.0.0', secureCookies: true, backupEveryMin: 60, requireOps2fa: true, anchorUrl: 'https://anchors.example/in', anchorEveryMin: 1440, secretKey: 'k' };
  assert.deepEqual(configWarnings(safeLive), []);
  assert.match(configWarnings({ ...safeLive, requireOps2fa: false }).join(' '), /Two-step sign-in/);
  assert.match(configWarnings({ ...safeLive, anchorUrl: null }).join(' '), /anchoring/);
  assert.match(configWarnings({ ...safeLive, secretKey: null }).join(' '), /AHAAR_SECRET_KEY/);
});

test('the backup file name and store survive odd labels', () => {
  const store = new Store(':memory:');
  const r = store.backupTo(join(tmp, 'odd'), { label: "x'; DROP TABLE users;--", keep: 3 });
  assert.ok(existsSync(r.file));
  assert.match(r.file, /x-DROP-TABLE-users--\.db$|xDROPTABLEusers--\.db$/);
  assert.ok(store.ping());
  store.close();
});

// ---------------------------------------------------------------------------------------------------------------
function freshRuntime() {
  const store = new Store(':memory:');
  const rt = new Runtime({ store, mode: 'demo', log: quiet });
  rt.init();
  return { rt, store };
}
const countHashes = (fn) => {
  const orig = globalThis.__AHAAR_SHA256;
  let n = 0;
  globalThis.__AHAAR_SHA256 = (m) => { n += 1; return orig(m); };
  try { fn(); } finally { globalThis.__AHAAR_SHA256 = orig; }
  return n;
};
const addEntries = (rt, k) => { for (let i = 0; i < k; i++) append(rt.state, { type: 'TEST', listingId: null, data: { i } }, 1000 + i); };

test('chain checks only hash the new entries, and a full re-check still catches silent edits', () => {
  const { rt, store } = freshRuntime();
  addEntries(rt, 50);
  assert.equal(rt.chain().ok, true);
  const total = rt.state.audit.length;
  addEntries(rt, 3);
  const incremental = countHashes(() => assert.equal(rt.chain().ok, true));
  assert.equal(incremental, 3, `only the 3 new entries are hashed (hashed ${incremental} of ${total + 3})`);
  assert.equal(rt.chain().length, total + 3);

  // an edit made behind the cache's back is invisible to the quick check but found by the periodic full re-check
  rt.state.audit[10].data = { i: 'edited' };
  addEntries(rt, 1);
  assert.equal(rt.chain().ok, true, 'quick check trusts the verified prefix');
  rt.fullVerifyEveryMs = 0;
  addEntries(rt, 1);
  const bad = rt.chain();
  assert.equal(bad.ok, false);
  assert.equal(bad.seq, rt.state.audit[10].seq);
  assert.equal(verifyChain(rt.state.audit).ok, false, 'and the explicit verify always checks everything');
  store.close();
});

test('a broken chain is never extended: appending after damage keeps reporting the damage', () => {
  const { rt, store } = freshRuntime();
  addEntries(rt, 10);
  rt.state.audit[4].data = { i: 'x' };
  rt.invalidateChain();
  assert.equal(rt.chain().ok, false);
  addEntries(rt, 2);
  assert.equal(rt.chain().ok, false);
  store.close();
});

test('save interval stretches when saving is slow, so saving cannot dominate the event loop', () => {
  const { rt, store } = freshRuntime();
  rt.saveEveryMs = 1000;
  rt.lastPersistMs = 0.2;
  rt.dirty = true;
  rt.lastSaveAt = Date.now() - 1500;
  rt.tick();
  assert.equal(rt.dirty, false, 'a quick save happens on schedule');
  rt.lastPersistMs = 400; // 25x -> 10 s
  rt.dirty = true;
  rt.lastSaveAt = Date.now() - 5000;
  rt.tick();
  assert.equal(rt.dirty, true, 'a slow save waits longer');
  rt.lastSaveAt = Date.now() - 11000;
  rt.tick();
  assert.equal(rt.dirty, false);
  store.close();
});

test('operator recovery tool: reset a forgotten ops password and sign the person out everywhere', async () => {
  const dir = join(tmp, 'admin-tool');
  const dbFile = join(dir, 'ahaar-live.db');
  const first = await startServer({ ...config, host: '127.0.0.1', port: 0, mode: 'live', dbFile, backupDir: join(dir, 'b'), adminEmail: 'boss@example.com', adminPassword: 'original-secret-77' }, quiet);
  const c = client(`http://127.0.0.1:${first.port}`);
  await c.login('boss@example.com', 'original-secret-77');
  const run = (...a) => spawnSync(process.execPath, [join(config.root, 'scripts', 'admin.mjs'), '--db', dbFile, ...a], { encoding: 'utf8' });
  assert.match(run('list').stdout, /boss@example\.com/);
  assert.notEqual(run('reset-password', 'boss@example.com', 'short').status, 0, 'the password policy applies');
  assert.notEqual(run('reset-password', 'nobody@example.com').status, 0);
  const done = run('reset-password', 'boss@example.com', 'brand-new-secret-5');
  assert.equal(done.status, 0, done.stderr);
  assert.equal((await c('GET', '/me')).user, null, 'the old session is gone');
  assert.equal((await c('POST', '/auth/login', { email: 'boss@example.com', password: 'original-secret-77' })).status, 401);
  await c.login('boss@example.com', 'brand-new-secret-5');
  const generated = run('reset-password', 'boss@example.com');
  const pw = generated.stdout.match(/set: (\S+)/)?.[1];
  assert.ok(pw && pw.length === 16);
  await c.login('boss@example.com', pw);
  assert.equal(run('disable', 'boss@example.com').status, 0);
  assert.equal((await c('POST', '/auth/login', { email: 'boss@example.com', password: pw })).status, 401);
  assert.equal(run('enable', 'boss@example.com').status, 0);
  await c.login('boss@example.com', pw);
  await first.close();
});
