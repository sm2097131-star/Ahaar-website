// Live mode end to end: a real organisation is set up, real accounts register and are approved, and a rescue runs from listing to
// locked record with photos taken through the in-app camera route. Also the installable-app files, evidence photos and account pages.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../server/config.js';
import { startServer } from '../server/app.js';
import { listingInputFromTemplate } from '../js/templates.js';

const quiet = { info() {}, warn() {}, error() {} };
const tmp = mkdtempSync(join(tmpdir(), 'ahaar-live-'));
const running = [];
after(async () => {
  for (const s of running) await s.close().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
});
async function boot(over = {}) {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', mode: 'live', backupDir: join(tmp, 'b' + running.length), adminEmail: 'boss@ahaar.example', adminPassword: 'a-long-admin-secret-9', ...over }, quiet);
  running.push(s);
  s.base = `http://127.0.0.1:${s.port}`;
  return s;
}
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
  const c = async (method, path, body) => {
    const r = await raw(base, method, '/api' + path, { body: method === 'POST' ? body ?? {} : undefined, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' && csrf ? { 'X-CSRF-Token': csrf } : {}) } });
    if (r.json?.csrf) csrf = r.json.csrf;
    const sc = r.headers['set-cookie']?.[0];
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    return { ...(r.json || {}), status: r.status, headers: r.headers, text: r.text };
  };
  c.login = async (email, password) => { const r = await c('POST', '/auth/login', { email, password }); assert.equal(r.status, 200, `login ${email}: ${r.text}`); return r; };
  c.state = async () => (await c('GET', '/state?rev=0')).snapshot;
  return c;
}
// a minimal but complete JPEG-shaped byte string: start marker, padding, end marker
const jpegUrl = (size = 4000) => { const b = Buffer.alloc(size, 7); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[size - 2] = 0xff; b[size - 1] = 0xd9; return 'data:image/jpeg;base64,' + b.toString('base64'); };

// ---------------------------------------------------------------------------------------------------------------
test('live rescue with real accounts: org set-up, approvals, camera photos, locked record', async () => {
  const s = await boot();
  const ops = client(s.base);
  await ops.login('boss@ahaar.example', 'a-long-admin-secret-9');

  // the operator sets up: organisation, a real diversion partner, then removes the placeholders (the last partner cannot go)
  assert.equal((await ops('POST', '/ops/org', { name: '', address: 'x' })).error.code, 'FIELD_REQUIRED');
  assert.equal((await ops('POST', '/ops/org', { name: 'Seva Food Trust', address: '12 Station Road, Pune', registration: 'SFDO/PN/0042' })).status, 200);
  const start = await ops.state();
  const placeholders = Object.keys(start.partners);
  assert.equal(placeholders.length, 2);
  const real = await ops('POST', '/ops/partners', { name: 'Green Compost Co', type: 'composting', lat: 18.51, lng: 73.85 });
  assert.equal(real.status, 201, real.text);
  for (const id of placeholders) assert.equal((await ops('POST', `/ops/partners/${id}/delete`)).status, 200);
  assert.equal((await ops('POST', `/ops/partners/${real.data.id}/delete`)).error.code, 'LAST_PARTNER');
  assert.equal(Object.keys((await ops.state()).partners).length, 1);

  // a kitchen registers, ops licenses it as Tier 1; it saves a dish
  const donor = client(s.base);
  const d = await donor('POST', '/auth/register', { role: 'donor', email: 'kitchen@example.com', password: 'tulsi-and-marigold-77', name: 'Saffron Kitchen', locality: 'Kothrud', type: 'small_firm' });
  assert.equal(d.status, 201, d.text);
  const did = d.user.actorId;
  assert.equal((await ops('POST', `/ops/donors/${did}/tier`, { tier: 1, licenceNo: '11223344556677' })).status, 200);
  assert.equal((await donor('POST', '/donor/templates', { title: 'Veg pulao', category: 'rice_dish', vegStatus: 'veg', holding: 'hot_held', kgPerPortion: 0.3, portions: 40 })).status, 201);

  // a courier registers; ops approves them as an NGO courier (volunteers cannot carry hot food)
  const courier = client(s.base);
  const cr = await courier('POST', '/auth/register', { role: 'courier', email: 'rider@example.com', password: 'tulsi-and-marigold-77', name: 'Ravi', vehicle: 'van', capacityKg: 60, hasKit: true, hasInsulated: true });
  const cid = cr.user.actorId;
  assert.equal((await ops('POST', `/ops/couriers/${cid}/approve`, { approve: true, class: 'robot' })).error.code, 'BAD_CLASS');
  assert.equal((await ops('POST', `/ops/couriers/${cid}/approve`, { approve: true, class: 'ngo_team' })).status, 200);
  assert.equal((await courier.state()).couriers[cid].class, 'ngo_team');
  assert.equal((await courier('POST', '/courier/availability', { available: true })).status, 200);

  // a hub registers and is verified
  const hub = client(s.base);
  const h = await hub('POST', '/auth/register', { role: 'hub', email: 'shelter@example.com', password: 'tulsi-and-marigold-77', name: 'Hope Shelter', locality: 'Deccan', type: 'night_shelter', portionsPerDay: 200 });
  const hid = h.user.actorId;
  assert.equal((await ops('POST', `/ops/hubs/${hid}/verify`, {})).status, 200);
  assert.equal((await hub('POST', '/hub/status', { status: 'open' })).status, 200);

  // ops issues returnable containers to the kitchen; without any, listing cooked food in platform containers is refused
  const early = await donor.state();
  const refused = await donor('POST', '/donor/listings', listingInputFromTemplate(early, did, early.donors[did].templates[0].id));
  assert.equal(refused.error.code, 'NO_CONTAINERS');
  assert.equal((await donor('POST', '/ops/containers/issue', { donorId: did, kind: 'gastronorm_pan', count: 4 })).status, 403);
  assert.equal((await ops('POST', '/ops/containers/issue', { donorId: did, kind: 'bucket', count: 4 })).error.code, 'BAD_KIND');
  assert.equal((await ops('POST', '/ops/containers/issue', { donorId: did, kind: 'gastronorm_pan', count: 0 })).error.code, 'BAD_COUNT');
  const pans = await ops('POST', '/ops/containers/issue', { donorId: did, kind: 'gastronorm_pan', count: 4 });
  assert.equal(pans.status, 201, pans.text);
  assert.equal(pans.data.issued.length, 4);
  assert.equal(Object.values((await donor.state()).containers).filter((c) => c.state === 'clean_with_donor').length, 4);

  // list food; dispatch offers it to the courier
  const ds = await donor.state();
  const tplId = ds.donors[did].templates[0].id;
  const created = await donor('POST', '/donor/listings', listingInputFromTemplate(ds, did, tplId));
  assert.equal(created.status, 201, created.text);
  const lid = created.data.id;
  const offer = Object.values((await courier.state()).assignments).find((a) => a.listingId === lid && a.state === 'OFFERED');
  assert.ok(offer, 'the approved NGO courier is offered the hot food: ' + created.data.status);
  const aid = offer.id;
  assert.equal((await courier('POST', `/courier/assignments/${aid}/accept`)).status, 200);
  assert.equal((await courier('POST', `/courier/assignments/${aid}/depart`)).status, 200);
  assert.equal((await courier('POST', '/courier/location', ds.donors[did].loc)).status, 200);
  let cs = await courier.state();
  assert.equal(cs.assignments[aid].state, 'AT_PICKUP');

  const step = (n, body) => courier('POST', `/courier/assignments/${aid}/gate/${n}`, body);
  const l = cs.listings[lid];
  assert.equal((await step(1, { hygiene: true, boxReady: true, kit: true })).status, 200);
  assert.equal((await step(2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt })).status, 200);

  // the demo camera's drawn photo is refused in live mode; so is someone else's photo
  const fake = await step(3, { tempC: 64, photo: { id: 'ph_demo', source: 'live', capturedAt: Date.now(), readingC: 64 } });
  assert.equal(fake.error.code, 'PHOTO_NOT_LIVE');
  const theirs = await hub('POST', '/photos', { kind: 'thermometer', data: jpegUrl() });
  assert.equal(theirs.status, 201, theirs.text);
  assert.equal((await step(3, { tempC: 64, photo: { id: theirs.id } })).error.code, 'PHOTO_NOT_YOURS');

  // the courier's own camera photo: the server's time and hash are used, not what the phone says
  const shot = await courier('POST', '/photos', { kind: 'thermometer', data: jpegUrl(5000) });
  assert.equal(shot.status, 201, shot.text);
  assert.match(shot.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(shot.capturedAt - Date.now()) < 5000);
  assert.equal((await step(3, { tempC: 64, photo: { id: shot.id, capturedAt: 1, source: 'gallery' } })).status, 200, 'what the phone claims about the photo is ignored');
  assert.equal((await step(4, { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true })).status, 200);
  const otp = (await donor.state()).derived.otp[lid].otp;
  assert.equal((await step(5, { otp, stickerPlaced: true })).status, 200);

  // transit and the hub: location, rotating code (computed from the hub's own key), inspection, receipt code, camera photo
  cs = await courier.state();
  assert.equal(cs.assignments[aid].state, 'IN_TRANSIT');
  const hs = await hub.state();
  assert.equal(hs.hubs[hid].secret, undefined, 'the hub key stays on the server');
  await courier('POST', '/courier/location', hs.hubs[hid].loc);
  const shown = await hub('GET', '/hub/qr');
  assert.equal(shown.status, 200, shown.text);
  assert.equal((await courier('POST', `/courier/assignments/${aid}/hub/checkin`, { qrPayload: shown.data.payload })).status, 200);
  assert.equal((await hub('POST', `/hub/deliveries/${aid}/inspect`, { sealOk: true, tempC: 62, accept: true })).status, 200);
  const issued = await hub('POST', `/hub/deliveries/${aid}/otp`);
  assert.equal(issued.status, 200);
  const sealed = await courier('POST', '/photos', { kind: 'sealed', data: jpegUrl(6000) });
  assert.equal((await courier('POST', `/courier/assignments/${aid}/hub/confirm`, { otp: issued.data.otp, photo: { id: 'ph_demo', source: 'live', capturedAt: Date.now() } })).error.code, 'PHOTO_NOT_LIVE');
  const done = await courier('POST', `/courier/assignments/${aid}/hub/confirm`, { otp: issued.data.otp, photo: { id: sealed.id } });
  assert.equal(done.status, 200, done.text);
  assert.equal((await hub('POST', `/hub/listings/${lid}/served`, { count: 35 })).status, 200);

  const final = await ops.state();
  assert.equal(final.listings[lid].status, 'CLOSED');
  assert.equal(final.auditMeta.ok, true);
  const gateLog = final.audit.find((e) => e.type === 'SAFETY_GATE_STEP' && e.data.step === 3 && e.data.pass);
  assert.equal(gateLog.data.photoId, shot.id);
  assert.equal(gateLog.data.photoSha256, shot.sha256);
  assert.equal(gateLog.data.readingChecked, 'typed_only', 'the log says the reading was typed, not machine-read');
  const delivered = final.audit.find((e) => e.type === 'DELIVERED');
  assert.equal(delivered.data.receiptPhotoId, sealed.id);
  const csv = (await ops('GET', '/ops/reports/schedule-ii')).data;
  assert.match(csv, /Seva Food Trust/, 'the registered organisation is printed on the record');

  // who can open the photos
  const photo = await ops('GET', `/photos/${shot.id}`);
  assert.equal(photo.status, 200);
  assert.match(photo.data, /^data:image\/jpeg;base64,/);
  assert.equal(photo.sha256, shot.sha256);
  assert.equal((await courier('GET', `/photos/${shot.id}`)).status, 200, 'the person who took it');
  assert.equal((await donor('GET', `/photos/${shot.id}`)).status, 404, 'other users');
  assert.equal((await hub('GET', `/photos/${shot.id}`)).status, 404);
  assert.equal(s.store.countPhotos(), 3);
  assert.equal(s.store.purgePhotos(Date.now() + 1000), 3, 'old photos can be purged');
  assert.equal((await ops('GET', `/photos/${shot.id}`)).status, 404);
});

test('photo uploads refuse what is not a JPEG, what is too big, and what is not from a courier or hub', async () => {
  const s = await boot();
  const ops = client(s.base);
  await ops.login('boss@ahaar.example', 'a-long-admin-secret-9');
  const c = client(s.base);
  const r = await c('POST', '/auth/register', { role: 'courier', email: 'rider2@example.com', password: 'tulsi-and-marigold-77', name: 'Meena', vehicle: 'bike', capacityKg: 20 });
  assert.equal(r.status, 201);
  assert.equal((await client(s.base)('POST', '/photos', { kind: 'sealed', data: jpegUrl() })).status, 401);
  assert.equal((await ops('POST', '/photos', { kind: 'sealed', data: jpegUrl() })).status, 403, 'only couriers and hubs take evidence photos');
  assert.equal((await c('POST', '/photos', { kind: 'selfie', data: jpegUrl() })).error.code, 'BAD_PHOTO');
  assert.equal((await c('POST', '/photos', { kind: 'sealed', data: 'data:image/png;base64,iVBORw0KGgo=' })).error.code, 'BAD_PHOTO');
  assert.equal((await c('POST', '/photos', { kind: 'sealed', data: 'data:image/jpeg;base64,/9j/4AAQ' })).error.code, 'BAD_PHOTO', 'too small to be a photo');
  const noEnd = Buffer.alloc(4000, 1); noEnd[0] = 0xff; noEnd[1] = 0xd8; noEnd[2] = 0xff;
  assert.equal((await c('POST', '/photos', { kind: 'sealed', data: 'data:image/jpeg;base64,' + noEnd.toString('base64') })).error.code, 'BAD_PHOTO', 'a cut-off file');
  assert.equal((await c('POST', '/photos', { kind: 'sealed', data: jpegUrl(700 * 1024) })).error.code, 'PHOTO_TOO_LARGE');
  assert.equal((await c('POST', '/photos', { kind: 'sealed', data: jpegUrl() })).status, 201);
});

test('the site installs as an app: manifest, icons and service worker are served, server code still is not', async () => {
  const s = await boot();
  const man = await raw(s.base, 'GET', '/manifest.webmanifest');
  assert.equal(man.status, 200);
  assert.match(man.headers['content-type'], /manifest\+json/);
  const m = man.json;
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.sizes === '192x192') && m.icons.some((i) => i.sizes === '512x512'));
  for (const i of m.icons) {
    const r = await raw(s.base, 'GET', i.src);
    assert.equal(r.status, 200, i.src);
    assert.equal(r.headers['content-type'], 'image/png');
  }
  const sw = await raw(s.base, 'GET', '/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers['content-type'], /javascript/);
  assert.match(sw.text, /startsWith\('\/api\/'\)/, 'the API is never cached');
  assert.equal((await raw(s.base, 'GET', '/robots.txt')).status, 200);
  for (const p of ['/server/app.js', '/package.json', '/scripts/admin.mjs', '/data/ahaar-live.db', '/Dockerfile']) assert.equal((await raw(s.base, 'GET', p)).status, 404, p);
  const page = await raw(s.base, 'GET', '/');
  assert.match(page.text, /rel="manifest"/);
  assert.match(page.text, /theme-color/);
});

test('settings reach the page: operator name and contact for the legal pages, and the account password change works', async () => {
  const s = await boot({ operatorName: 'Seva Food Trust', contactEmail: 'help@seva.example', legalReviewed: true });
  const cfg = await client(s.base)('GET', '/config');
  assert.equal(cfg.operatorName, 'Seva Food Trust');
  assert.equal(cfg.contactEmail, 'help@seva.example');
  assert.equal(cfg.legalReviewed, true);
  assert.equal(cfg.photoKeepDays, 90);
  const u = client(s.base);
  await u('POST', '/auth/register', { role: 'donor', email: 'home@example.com', password: 'tulsi-and-marigold-77', name: 'Home Cook', locality: 'Baner' });
  assert.equal((await u('POST', '/auth/password', { current: 'wrong', next: 'saffron-monsoon-91' })).status, 401);
  assert.equal((await u('POST', '/auth/password', { current: 'tulsi-and-marigold-77', next: 'saffron-monsoon-91' })).status, 200);
  assert.equal((await client(s.base)('POST', '/auth/login', { email: 'home@example.com', password: 'saffron-monsoon-91' })).status, 200);
  const bare = await boot();
  const c2 = await client(bare.base)('GET', '/config');
  assert.equal(c2.operatorName, null);
  assert.equal(c2.legalReviewed, false);
});

test('only ops sets the organisation and the partners', async () => {
  const s = await boot();
  const u = client(s.base);
  await u('POST', '/auth/register', { role: 'donor', email: 'cook@example.com', password: 'tulsi-and-marigold-77', name: 'Cook', locality: 'Baner' });
  assert.equal((await u('POST', '/ops/org', { name: 'x', address: 'y' })).status, 403);
  assert.equal((await u('POST', '/ops/partners/ptn_placeholder_1/delete')).status, 403);
  const ops = client(s.base);
  await ops.login('boss@ahaar.example', 'a-long-admin-secret-9');
  assert.equal((await ops('POST', '/ops/partners/ptn_missing/delete')).status, 404);
});

test('a live site will not start with a weak admin password', async () => {
  await assert.rejects(() => startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', mode: 'live', backupDir: join(tmp, 'weak'), adminEmail: 'boss@ahaar.example', adminPassword: 'admin123' }, quiet), /AHAAR_ADMIN_PASSWORD/);
  await assert.rejects(() => startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', mode: 'live', backupDir: join(tmp, 'weak2'), adminEmail: 'boss@ahaar.example', adminPassword: 'password1234' }, quiet), /AHAAR_ADMIN_PASSWORD/);
});

test('the front page gets public totals only: no names, no places', async () => {
  const s = await boot();
  const r = await client(s.base)('GET', '/stats');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r).filter((k) => !['status', 'headers', 'text'].includes(k)).sort(), ['couriers', 'donors', 'hubs', 'kg', 'meals', 'ok', 'rescues']);
  assert.equal(r.meals, 0);
  assert.ok(Object.values(r).every((v) => typeof v !== 'object' || v === null || v === r.headers), 'numbers only');
});
