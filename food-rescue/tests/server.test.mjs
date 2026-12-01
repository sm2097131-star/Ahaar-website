// End-to-end tests of the real server over HTTP: auth, role-scoped state, the full rescue flow, registration + approvals,
// persistence across restarts, the audit mirror, live mode and the static allow-list.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../server/config.js';
import { startServer } from '../server/app.js';
import { listingInputFromTemplate } from '../js/templates.js';

const quiet = { info() {}, warn() {}, error() {} };
const tmp = mkdtempSync(join(tmpdir(), 'ahaar-test-'));
const running = [];
after(async () => {
  for (const s of running) await s.close().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
});

async function boot(over = {}) {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', ...over }, quiet);
  running.push(s);
  s.base = `http://127.0.0.1:${s.port}`;
  return s;
}

// minimal cookie-keeping API client
function client(base) {
  let cookie = '';
  let csrf = ''; // the per-session token every change must carry
  const c = async (method, path, body, headers = {}) => {
    const res = await fetch(base + '/api' + path, {
      method,
      headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' && csrf ? { 'X-CSRF-Token': csrf } : {}), ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    for (const sc of res.headers.getSetCookie?.() ?? []) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    const json = await res.json();
    if (json.csrf) csrf = json.csrf;
    return { ...json, status: res.status, headers: res.headers, raw: JSON.stringify(json) };
  };
  c.login = async (email, password = 'demo1234') => {
    const r = await c('POST', '/auth/login', { email, password });
    assert.equal(r.status, 200, `login ${email}: ${r.raw}`);
    return r;
  };
  c.state = async (qs = '') => (await c('GET', '/state?rev=0' + qs)).snapshot;
  return c;
}
const emailOf = (actorId) => `${actorId.replace('_', '.')}@demo.ahaar.test`;

// ---------------------------------------------------------------------------------------------------------------
test('anonymous callers get nothing; wrong and unknown credentials look the same', async () => {
  const s = await boot();
  const c = client(s.base);
  assert.equal((await c('GET', '/state')).status, 401);
  assert.equal((await c('POST', '/donor/listings', {})).status, 401);
  assert.equal((await c('GET', '/me')).user, null);
  const a = await c('POST', '/auth/login', { email: 'don.banquet@demo.ahaar.test', password: 'wrong-password' });
  const b = await c('POST', '/auth/login', { email: 'nobody@example.com', password: 'wrong-password' });
  assert.equal(a.status, 401);
  assert.deepEqual(a.error, b.error);
  const ok = await c.login('don.banquet@demo.ahaar.test');
  assert.equal(ok.user.role, 'donor');
  const cookie = ok.headers.getSetCookie()[0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.equal((await c('GET', '/me')).user.actorId, 'don_banquet');
  await c('POST', '/auth/logout', {});
  assert.equal((await c('GET', '/state')).status, 401);
});

test('mutations must be same-origin JSON', async () => {
  const s = await boot();
  const form = await fetch(s.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
  assert.equal(form.status, 415);
  const cross = await fetch(s.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
  assert.equal(cross.status, 403);
});

test('static files: front end is served, server code and data are not', async () => {
  const s = await boot();
  const get = (p) => fetch(s.base + p);
  const index = await get('/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
  for (const p of ['/js/api.js', '/js/main.js', '/css/app.css', '/vendor/qrcode.js', '/docs/BLUEPRINT.md']) assert.equal((await get(p)).status, 200, p);
  for (const p of ['/server/app.js', '/server/db.js', '/package.json', '/data/ahaar-demo.db', '/.gitignore', '/js/../server/app.js', '/%2e%2e/package.json', '/js/%2e%2e/server/app.js']) assert.equal((await get(p)).status, 404, p);
  assert.equal((await fetch(s.base + '/', { method: 'DELETE' })).status, 405);
});

test('rate limiting stops password guessing', async () => {
  const s = await boot();
  const c = client(s.base);
  let last;
  for (let i = 0; i < 10; i++) last = await c('POST', '/auth/login', { email: 'victim@example.com', password: 'guess-' + i });
  assert.equal(last.status, 429);
});

// ---------------------------------------------------------------------------------------------------------------
test('each role receives only its own slice of state, never secrets', async () => {
  const s = await boot();
  const donor = client(s.base);
  await donor.login('don.banquet@demo.ahaar.test');
  const ops = client(s.base);
  await ops.login('ops@demo.ahaar.test');
  // give the demo something to look at: run a scenario as ops (this lists food for Banquet and Hostel / Canteen etc.)
  await ops('POST', '/sim/clock', { running: false });
  await ops('POST', '/sim/env', { autopilot: { couriers: false, hubs: false } });
  const hostel = client(s.base);
  await hostel.login('don.hostel@demo.ahaar.test');
  const hs = await hostel.state();
  const tpl = listingInputFromTemplate(hs, 'don_hostel', 't1');
  const made = await hostel('POST', '/donor/listings', tpl);
  assert.equal(made.status, 201, made.raw);
  const listingId = made.data.id;

  const ds = await donor.state();
  assert.deepEqual(Object.keys(ds.donors), ['don_banquet']);
  assert.equal(Object.keys(ds.listings).length, 0, 'banquet must not see the hostel listing');
  const dsRaw = JSON.stringify(ds);
  assert.ok(!/"secret"/.test(dsRaw), 'no secrets in a donor snapshot');
  assert.ok(!/otpCommit/.test(dsRaw));
  assert.equal((await donor('GET', `/donor/listings/${listingId}`)).status, 404, 'cannot open another donor listing');

  const os = await ops.state();
  assert.ok(Object.keys(os.donors).length >= 6);
  assert.ok(os.listings[listingId]);
  assert.ok(!/"secret"/.test(JSON.stringify(os)), 'no secrets in the ops snapshot either');
  assert.equal(os.auditMeta.ok, true);

  // the courier who got the offer sees the job but not the OTP commitment, other couriers or donors' private data
  const offer = Object.values(os.assignments).find((a) => a.listingId === listingId && a.state === 'OFFERED');
  assert.ok(offer, 'dispatch made an offer');
  const courier = client(s.base);
  await courier.login(emailOf(offer.courierId));
  const cs = await courier.state();
  assert.deepEqual(Object.keys(cs.couriers), [offer.courierId]);
  assert.ok(cs.assignments[offer.id]);
  const csRaw = JSON.stringify(cs);
  assert.ok(!/"secret"/.test(csRaw) && !/otpCommit/.test(csRaw));
  assert.ok(!cs.donors.don_hostel.templates, 'courier gets the donor public card only');
  assert.equal(cs.donors.don_hostel.reliability, undefined);

  // role checks live in the engine
  assert.equal((await donor('POST', '/hub/status', { status: 'open' })).status, 403);
  assert.equal((await donor('GET', '/ops/overview')).status, 403);
  assert.equal((await courier('POST', '/donor/listings', {})).status, 403);
  const otherId = ['cou_arjun', 'cou_sana', 'cou_vikram'].find((id) => id !== offer.courierId);
  const other = client(s.base);
  await other.login(emailOf(otherId));
  const stolen = await other('POST', `/courier/assignments/${offer.id}/accept`);
  assert.ok([403, 404].includes(stolen.status), 'another courier cannot accept your offer: ' + stolen.raw);
});

// ---------------------------------------------------------------------------------------------------------------
test('full rescue over HTTP: list, offer, safety gate, custody, hub receipt, record locked', async () => {
  const s = await boot();
  const ops = client(s.base);
  await ops.login('ops@demo.ahaar.test');
  await ops('POST', '/sim/clock', { running: false }); // freeze the clock so every step is deterministic
  await ops('POST', '/sim/env', { autopilot: { couriers: false, hubs: false } });

  const donor = client(s.base);
  await donor.login('don.banquet@demo.ahaar.test');
  const ds = await donor.state();
  const created = await donor('POST', '/donor/listings', listingInputFromTemplate(ds, 'don_banquet', 't1'));
  assert.equal(created.status, 201, created.raw);
  const lid = created.data.id;
  assert.equal(created.data.status, 'OFFERED');

  const offer = Object.values((await ops.state()).assignments).find((a) => a.listingId === lid && a.state === 'OFFERED');
  const courier = client(s.base);
  await courier.login(emailOf(offer.courierId));
  let cs = await courier.state();
  const acc = await courier('POST', `/courier/assignments/${offer.id}/accept`);
  assert.equal(acc.status, 200, acc.raw);
  assert.ok(!/otpCommit/.test(acc.raw), 'accept response must not leak the OTP commitment');
  const aid = offer.id;
  const dep = await courier('POST', `/courier/assignments/${aid}/depart`);
  assert.equal(dep.status, 200, dep.raw);

  // the phone reports GPS at the donor's door: geofence arrival happens on the server
  const donorLoc = ds.donors.don_banquet.loc;
  assert.equal((await courier('POST', '/courier/location', donorLoc)).status, 200);
  cs = await courier.state();
  assert.equal(cs.assignments[aid].state, 'AT_PICKUP');

  const l = cs.listings[lid];
  const now = cs.clock.now;
  const step = (n, body) => courier('POST', `/courier/assignments/${aid}/gate/${n}`, body);
  assert.equal((await step(3, {})).status, 409, 'steps cannot be skipped');
  assert.equal((await step(1, { hygiene: true, boxReady: true, kit: true })).status, 200);
  assert.equal((await step(2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt })).status, 200);
  const gallery = await step(3, { tempC: 64, photo: { id: 'g1', source: 'gallery', capturedAt: now, readingC: 64 } });
  assert.equal(gallery.status, 422);
  assert.equal(gallery.error.code, 'PHOTO_NOT_LIVE');
  assert.equal((await step(3, { tempC: 64, photo: { id: 'p1', source: 'live', capturedAt: now, readingC: 64 } })).status, 200);
  assert.equal((await step(4, { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true })).status, 200);

  // the donor OTP exists only on the donor's screen, only while the courier is at the door
  assert.equal((await donor.state()).derived.otp[lid].courier, cs.couriers[offer.courierId].name);
  const wrong = await step(5, { otp: '0000', stickerPlaced: true });
  assert.equal(wrong.error.code, 'OTP_WRONG');
  const otp = (await donor.state()).derived.otp[lid].otp;
  const taken = await step(5, { otp, stickerPlaced: true });
  assert.equal(taken.status, 200, taken.raw);

  cs = await courier.state();
  const hubId = cs.assignments[aid].hubId;
  assert.equal(cs.assignments[aid].state, 'IN_TRANSIT');
  assert.equal((await donor.state()).derived.otp[lid], undefined, 'OTP disappears once custody moves');

  const hubLoc = cs.hubs[hubId].loc;
  await courier('POST', '/courier/location', hubLoc);
  const qr = cs.derived.hubQr[hubId];
  assert.equal((await courier('POST', `/courier/assignments/${aid}/hub/checkin`, { qrPayload: `AHR1|${hubId}|WRONG123` })).error.code, 'QR_INVALID');
  assert.equal((await courier('POST', `/courier/assignments/${aid}/hub/checkin`, { qrPayload: `AHR1|${hubId}|${qr}` })).status, 200);

  const hub = client(s.base);
  await hub.login(emailOf(hubId));
  const hs = await hub.state();
  for (const h of Object.values(hs.hubs)) assert.equal(h.secret, undefined, 'no hub key reaches any browser, not even the hub\'s own');
  const shown = await hub('GET', '/hub/qr');
  assert.equal(shown.status, 200);
  assert.match(shown.data.payload, /^AHR1\|/);
  assert.equal(shown.data.payload, `AHR1|${hubId}|${qr}`, 'the code the hub shows is the one a courier at the door sees in the demo');
  assert.equal((await hub('POST', `/hub/deliveries/${aid}/inspect`, { sealOk: true, tempC: 62, accept: true })).status, 200);
  const issued = await hub('POST', `/hub/deliveries/${aid}/otp`);
  assert.equal(issued.status, 200);
  assert.equal((await hub.state()).derived.otps[aid], issued.data.otp, 'hub can re-read its OTP after a page reload');
  assert.equal((await hub.state()).assignments[aid].hubOtp.hash, undefined);

  const bad = await courier('POST', `/courier/assignments/${aid}/hub/confirm`, { otp: '9999', photo: { id: 'h0', source: 'live', capturedAt: now } });
  assert.equal(bad.error.code, 'OTP_WRONG');
  const done = await courier('POST', `/courier/assignments/${aid}/hub/confirm`, { otp: issued.data.otp, photo: { id: 'h1', source: 'live', capturedAt: now } });
  assert.equal(done.status, 200, done.raw);
  const served = await hub('POST', `/hub/listings/${lid}/served`, { count: 80 });
  assert.equal(served.status, 200, served.raw);

  const final = await ops.state();
  assert.equal(final.listings[lid].status, 'CLOSED');
  assert.equal(final.listings[lid].servedAggregate, 80);
  assert.equal(final.auditMeta.ok, true);
  const rec = await donor('GET', `/donor/listings/${lid}/records`);
  assert.equal(rec.data.scheduleII.status, 'locked');
  const csv = await ops('GET', '/ops/reports/schedule-ii');
  assert.match(csv.data, /Donation date/);
  const ledger = (await courier.state()).ledger;
  assert.equal(ledger.length, 1, 'payout released once geofence, QR and receipt checks all passed');
});

// ---------------------------------------------------------------------------------------------------------------
test('sign-up, approvals and gates for new donors, couriers and hubs', async () => {
  const s = await boot();
  const anon = client(s.base);
  assert.equal((await anon('POST', '/auth/register', { role: 'ops', email: 'a@b.co', password: 'longenough1', name: 'x' })).status, 400);
  assert.equal((await anon('POST', '/auth/register', { role: 'donor', email: 'not-an-email', password: 'longenough1', name: 'x', locality: 'y' })).error.code, 'BAD_EMAIL');
  assert.equal((await anon('POST', '/auth/register', { role: 'donor', email: 'a@b.co', password: 'short', name: 'x', locality: 'y' })).error.code, 'BAD_PASSWORD');

  const donor = client(s.base);
  const d = await donor('POST', '/auth/register', { role: 'donor', email: 'Meera@Example.com', password: 'longenough1', name: 'Meera K', locality: 'Baner', type: 'household' });
  assert.equal(d.status, 201, d.raw);
  assert.equal(d.user.role, 'donor');
  assert.equal((await client(s.base)('POST', '/auth/register', { role: 'donor', email: 'meera@example.com', password: 'longenough1', name: 'Dup', locality: 'x' })).status, 409, 'emails are unique, case-insensitively');
  const ds = await donor.state();
  const me = ds.donors[d.user.actorId];
  assert.equal(me.tier, 2);
  assert.equal(me.secret, undefined);
  // Tier 2 can only send sealed packaged food
  const cooked = await donor('POST', '/donor/listings', { ...listingInputFromTemplate({ ...ds, donors: { x: { templates: [{ id: 't', title: 'Rice', category: 'rice_dish', vegStatus: 'veg', holding: 'hot_held', kgPerPortion: 0.3, portions: 20 }] } } }, 'x', 't'), attest: true });
  assert.ok(cooked.error || cooked.data?.status === 'TRIAGE_REJECTED', 'Tier 2 cooked food is refused: ' + cooked.raw);

  // courier: pending until ops approves
  const cou = client(s.base);
  const cr = await cou('POST', '/auth/register', { role: 'courier', email: 'rahul@example.com', password: 'longenough1', name: 'Rahul', vehicle: 'bike', capacityKg: 20, hasKit: true, hasInsulated: true });
  assert.equal(cr.status, 201, cr.raw);
  const cid = cr.user.actorId;
  const ops = client(s.base);
  await ops.login('ops@demo.ahaar.test');
  assert.equal((await ops.state()).couriers[cid].trainingDone, false);
  assert.equal((await cou('POST', '/ops/couriers/' + cid + '/approve', {})).status, 403, 'a courier cannot approve themselves');
  assert.equal((await ops('POST', `/ops/couriers/${cid}/approve`, { approve: true })).status, 200);
  assert.equal((await cou.state()).couriers[cid].trainingDone, true);

  // hub: closed until verified
  const hub = client(s.base);
  const hr = await hub('POST', '/auth/register', { role: 'hub', email: 'shelter@example.com', password: 'longenough1', name: 'Hope Shelter', locality: 'Deccan', type: 'night_shelter', portionsPerDay: 80 });
  assert.equal(hr.status, 201, hr.raw);
  const hid = hr.user.actorId;
  assert.equal((await hub.state()).hubs[hid].status, 'closed');
  assert.equal((await hub('POST', '/hub/status', { status: 'open' })).error.code, 'HUB_NOT_VERIFIED');
  assert.equal((await ops('POST', `/ops/hubs/${hid}/verify`, { verified: true })).status, 200);
  assert.equal((await hub('POST', '/hub/status', { status: 'open' })).status, 200);

  // ops can promote a kitchen to Tier 1; the donor then builds a menu and lists in the quick flow
  assert.equal((await ops('POST', `/ops/donors/${d.user.actorId}/tier`, { tier: 1 })).error.code, 'FIELD_REQUIRED');
  assert.equal((await ops('POST', `/ops/donors/${d.user.actorId}/tier`, { tier: 1, licenceNo: '11223344556677' })).status, 200);
  const tpl = await donor('POST', '/donor/templates', { title: 'Veg pulao', category: 'rice_dish', vegStatus: 'veg', holding: 'hot_held', kgPerPortion: 0.3, portions: 40 });
  assert.equal(tpl.status, 201, tpl.raw);
  assert.equal((await donor.state()).donors[d.user.actorId].templates.length, 1);
  assert.equal((await donor('POST', `/donor/templates/${tpl.data.id}/delete`)).status, 200);

  // accounts admin
  const users = await ops('GET', '/admin/users');
  assert.ok(users.users.some((u) => u.email === 'meera@example.com'));
  assert.ok(!/password/i.test(users.raw), 'password hashes never leave the server');
  const uid = users.users.find((u) => u.email === 'rahul@example.com').id;
  assert.equal((await ops('POST', `/admin/users/${uid}/disabled`, { disabled: true })).status, 200);
  assert.equal((await cou('GET', '/state')).status, 401, 'disabling signs the person out');
  assert.equal((await client(s.base)('POST', '/auth/login', { email: 'rahul@example.com', password: 'longenough1' })).status, 401);
});

test('password change signs out other devices', async () => {
  const s = await boot();
  const a = client(s.base);
  await a('POST', '/auth/register', { role: 'donor', email: 'pw@example.com', password: 'first-password', name: 'Pw', locality: 'X' });
  const b = client(s.base);
  await b.login('pw@example.com', 'first-password');
  assert.equal((await a('POST', '/auth/password', { current: 'nope', next: 'second-password' })).status, 401);
  assert.equal((await a('POST', '/auth/password', { current: 'first-password', next: 'second-password' })).status, 200);
  assert.equal((await a('GET', '/state')).status, 200);
  assert.equal((await b('GET', '/state')).status, 401);
  await client(s.base).login('pw@example.com', 'second-password');
});

// ---------------------------------------------------------------------------------------------------------------
test('state, users and the audit mirror survive a restart; a tampered log is restored', async () => {
  const dbFile = join(tmp, 'persist.db');
  let s = await boot({ dbFile });
  let ops = client(s.base);
  await ops.login('ops@demo.ahaar.test');
  await ops('POST', '/sim/clock', { running: false });
  const reg = await client(s.base)('POST', '/auth/register', { role: 'donor', email: 'keep@example.com', password: 'longenough1', name: 'Keeper', locality: 'Kothrud' });
  assert.equal(reg.status, 201);
  assert.equal((await ops('POST', '/sim/scenario', { id: 'happy' })).status, 200);
  const before = await ops.state();
  assert.ok(before.audit.length > 0);
  const lid = Object.keys(before.listings)[0];

  const t = await ops('POST', '/sim/tamper');
  assert.equal(t.status, 200, t.raw);
  assert.equal((await ops.state()).auditMeta.ok, false, 'verification catches the edited entry');
  assert.equal((await ops('POST', '/ops/audit/verify')).data.ok, false);
  await s.close(); // saves the snapshot, tampered entry included
  running.splice(running.indexOf(s), 1);

  s = await boot({ dbFile });
  ops = client(s.base);
  await ops.login('ops@demo.ahaar.test');
  const after = await ops.state();
  assert.ok(after.listings[lid], 'listing survived the restart');
  assert.equal(after.audit.length, before.audit.length);
  assert.equal(after.auditMeta.ok, true, 'chain restored from the append-only mirror');
  assert.equal(after.env.tamper, null);
  await client(s.base).login('keep@example.com', 'longenough1'); // registered account survived too
  const again = await client(s.base)('POST', '/auth/register', { role: 'donor', email: 'second@example.com', password: 'longenough1', name: 'Second', locality: 'Y' });
  assert.notEqual(again.user.actorId, reg.user.actorId, 'ids keep counting after a restart');
});

test('demo reset keeps registered accounts working', async () => {
  const s = await boot();
  const donor = client(s.base);
  const r = await donor('POST', '/auth/register', { role: 'donor', email: 'stay@example.com', password: 'longenough1', name: 'Stay', locality: 'Z' });
  const ops = client(s.base);
  await ops.login('ops@demo.ahaar.test');
  assert.equal((await donor('POST', '/sim/reset')).status, 403, 'only ops may reset');
  assert.equal((await ops('POST', '/sim/reset')).status, 200);
  assert.ok((await donor.state()).donors[r.user.actorId]);
});

// ---------------------------------------------------------------------------------------------------------------
test('live mode: real clock, no simulation, no demo accounts, admin from config', async () => {
  const s = await boot({ mode: 'live', adminEmail: 'boss@ahaar.example', adminPassword: 'a-long-admin-secret' });
  const anon = client(s.base);
  const cfg = await anon('GET', '/config');
  assert.equal(cfg.mode, 'live');
  assert.deepEqual(cfg.demoAccounts, []);
  assert.equal((await anon('POST', '/auth/demo', { email: 'ops@demo.ahaar.test' })).status, 404);
  assert.equal((await anon('POST', '/auth/login', { email: 'ops@demo.ahaar.test', password: 'demo1234' })).status, 401);
  const ops = client(s.base);
  await ops.login('boss@ahaar.example', 'a-long-admin-secret');
  assert.equal((await ops('POST', '/sim/scenario', { id: 'happy' })).status, 404);
  assert.equal((await ops('POST', '/sim/clock', { running: false })).status, 404);
  const st = await ops.state();
  assert.equal(st.clock.speed, 1);
  assert.ok(Math.abs(st.clock.now - Date.now()) < 15000, 'engine clock follows wall time');
  assert.deepEqual(Object.keys(st.donors), []);
  assert.deepEqual(st.env.autopilot, { couriers: false, hubs: false });

  // a real sign-up works end to end in live mode, and a new hub can be added as a diversion partner
  const hub = client(s.base);
  const h = await hub('POST', '/auth/register', { role: 'hub', email: 'live-hub@example.com', password: 'longenough1', name: 'Live Hub', locality: 'Deccan', type: 'ngo_kitchen', portionsPerDay: 100, lat: 18.52, lng: 73.85 });
  assert.equal(h.status, 201, h.raw);
  assert.equal((await ops('POST', `/ops/hubs/${h.user.actorId}/verify`, {})).status, 200);
  const p = await ops('POST', '/ops/partners', { name: 'Real Compost Co', type: 'composting', lat: 18.5, lng: 73.8 });
  assert.equal(p.status, 201, p.raw);
});
