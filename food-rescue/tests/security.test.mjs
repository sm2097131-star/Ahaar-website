// Security and reliability additions: random one-time codes, the hub key kept on the server, two-step sign-in for ops (TOTP),
// per-session CSRF tokens, outside anchoring of the audit chain, idempotent requests, and the live-update stream.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../server/config.js';
import { startServer } from '../server/app.js';
import { base32Encode, base32Decode, totpAt, totpStep, verifyTotp, seal, unseal } from '../server/crypto.js';
import { listingInputFromTemplate } from '../js/templates.js';
import { donorOtp } from '../js/engine/dispatch.js';
import { otp4 } from '../js/util.js';

const quiet = { info() {}, warn() {}, error() {} };
const tmp = mkdtempSync(join(tmpdir(), 'ahaar-sec-'));
const running = [];
after(async () => {
  for (const s of running) await s.close().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
});
async function boot(over = {}) {
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, dbFile: ':memory:', backupDir: join(tmp, 'b' + running.length), ...over }, quiet);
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
  const me = { csrf: '' };
  const c = async (method, path, body, headers = {}) => {
    const r = await raw(base, method, '/api' + path, { body: method === 'POST' ? body ?? {} : undefined, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' && me.csrf ? { 'X-CSRF-Token': me.csrf } : {}), ...headers } });
    const sc = r.headers['set-cookie']?.[0];
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    if (r.json?.csrf) me.csrf = r.json.csrf;
    return { ...(r.json || {}), status: r.status, headers: r.headers, text: r.text };
  };
  c.cookie = () => cookie;
  c.csrf = () => me.csrf;
  c.login = async (email, password = 'demo1234', code) => { const r = await c('POST', '/auth/login', { email, password, ...(code ? { code } : {}) }); assert.equal(r.status, 200, `login ${email}: ${r.text}`); return r; };
  c.state = async () => (await c('GET', '/state?rev=0')).snapshot;
  return c;
}
const OPS = 'ops@demo.ahaar.test';
const emailOf = (id) => `${id.replace('_', '.')}@demo.ahaar.test`;

// ---------------------------------------------------------------------------------------------------------------
test('two-step codes follow RFC 6238, work once, and secrets can be sealed', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(secret), Buffer.from('12345678901234567890'));
  // RFC 6238 Appendix B (SHA-1), last six digits of each 8-digit value
  for (const [t, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']]) assert.equal(totpAt(secret, Math.floor(t / 30)), code, `t=${t}`);
  const now = 1111111109 * 1000;
  const step = verifyTotp(secret, '081804', 0, now);
  assert.equal(step, Math.floor(1111111109 / 30));
  assert.equal(verifyTotp(secret, '081804', step, now), null, 'a code cannot be used twice');
  assert.equal(verifyTotp(secret, '287082', 0, now), null, 'a code from long ago is refused');
  assert.equal(verifyTotp(secret, '12345', 0, now), null);
  assert.equal(verifyTotp(secret, 'abcdef', 0, now), null);

  const key = Buffer.alloc(32, 9);
  const sealed = seal(key, secret);
  assert.ok(!sealed.includes(secret));
  assert.equal(unseal(key, sealed), secret);
  assert.throws(() => unseal(Buffer.alloc(32, 8), sealed), 'another key cannot open it');
  const parts = sealed.split('.');
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => unseal(key, parts.join('.')), 'a changed token is refused');
});

// ---------------------------------------------------------------------------------------------------------------
test('handover and receipt codes are random, kept on the server, and the hub key never reaches a browser', async () => {
  const s = await boot();
  const ops = client(s.base);
  await ops.login(OPS);
  await ops('POST', '/sim/clock', { running: false });
  await ops('POST', '/sim/env', { autopilot: { couriers: false, hubs: false } });
  const donor = client(s.base);
  await donor.login('don.banquet@demo.ahaar.test');
  const ds = await donor.state();
  const created = await donor('POST', '/donor/listings', listingInputFromTemplate(ds, 'don_banquet', 't1'));
  const lid = created.data.id;
  const offer = Object.values((await ops.state()).assignments).find((a) => a.listingId === lid && a.state === 'OFFERED');
  const courier = client(s.base);
  await courier.login(emailOf(offer.courierId));
  const aid = offer.id;
  const acc = await courier('POST', `/courier/assignments/${aid}/accept`);
  assert.equal(acc.status, 200);
  assert.ok(!/otpCode|otpCommit/.test(acc.text), 'the accept response carries no code');
  const a = s.rt.state.assignments[aid];
  assert.match(a.otpCode, /^\d{4}$/);

  await courier('POST', `/courier/assignments/${aid}/depart`);
  await courier('POST', '/courier/location', ds.donors.don_banquet.loc);
  const cs = await courier.state();
  const l = cs.listings[lid];
  const step = (n, body) => courier('POST', `/courier/assignments/${aid}/gate/${n}`, body);
  await step(1, { hygiene: true, boxReady: true, kit: true });
  await step(2, { labelSeen: true, unmasked: true, observedTime: l.prep.cookedAt });
  await step(3, { tempC: 64, photo: { id: 'p1', source: 'live', capturedAt: cs.clock.now, readingC: 64 } });
  await step(4, { noOffOdour: true, noVisibleSpoilage: true, segregationOk: true, vegMatches: true });
  const shown = (await donor.state()).derived.otp[lid].otp;
  assert.equal(shown, a.otpCode, 'the donor is shown the stored random code');
  for (const [who, c] of [['courier', courier], ['ops', ops]]) assert.ok(!/otpCode/.test(JSON.stringify(await c.state())), `${who} snapshot has no code field`);
  assert.equal((await step(5, { otp: '----', stickerPlaced: true })).error.code, 'OTP_WRONG');
  assert.equal((await step(5, { otp: shown, stickerPlaced: true })).status, 200);

  // assignments made before the change have no stored code and still verify through the old derivation
  const old = { ...a }; delete old.otpCode;
  assert.equal(donorOtp(s.rt.state, old), otp4(s.rt.state.donors.don_banquet.secret, old.id));

  // the hub: no key in any snapshot; the receipt code is random, stored, and shown only to the hub
  const hubId = (await courier.state()).assignments[aid].hubId;
  await courier('POST', '/courier/location', cs.hubs[hubId].loc);
  const hub = client(s.base);
  await hub.login(emailOf(hubId));
  const hs = await hub.state();
  assert.ok(Object.values(hs.hubs).every((h) => h.secret === undefined), 'not even its own hub key');
  const qr = (await hub('GET', '/hub/qr')).data;
  assert.equal((await courier('POST', `/courier/assignments/${aid}/hub/checkin`, { qrPayload: qr.payload })).status, 200);
  await hub('POST', `/hub/deliveries/${aid}/inspect`, { sealOk: true, tempC: 62, accept: true });
  const issued = await hub('POST', `/hub/deliveries/${aid}/otp`);
  assert.match(issued.data.otp, /^\d{4}$/);
  assert.equal(s.rt.state.assignments[aid].hubOtp.code, issued.data.otp);
  assert.equal((await hub.state()).derived.otps[aid], issued.data.otp, 'the hub can read it again after a reload');
  assert.ok(!JSON.stringify(await courier.state()).includes(`"code":"${issued.data.otp}"`), 'the courier is never sent it');
  assert.equal(Object.keys((await courier.state()).assignments[aid].hubOtp).sort().join(), 'attempts,issuedAt');
});

// ---------------------------------------------------------------------------------------------------------------
test('every change must carry the session\'s CSRF token', async () => {
  const s = await boot();
  const a = client(s.base);
  const login = await a.login('don.banquet@demo.ahaar.test');
  assert.match(login.csrf, /^[0-9a-f]{40}$/);
  assert.equal((await a('GET', '/me')).csrf, login.csrf, '/me hands the token to a page that reloaded');
  const body = { title: 'Poha', category: 'rice_dish', vegStatus: 'veg', holding: 'hot_held', kgPerPortion: 0.3, portions: 20 };
  const cookie = { Cookie: a.cookie() };
  const none = await raw(s.base, 'POST', '/api/donor/templates', { body, headers: cookie });
  assert.equal(none.status, 403);
  assert.equal(none.json.error.code, 'BAD_CSRF');
  assert.equal((await raw(s.base, 'POST', '/api/donor/templates', { body, headers: { ...cookie, 'X-CSRF-Token': 'f'.repeat(40) } })).status, 403);
  const b = client(s.base);
  const other = await b.login('don.hostel@demo.ahaar.test');
  assert.notEqual(other.csrf, login.csrf, 'each session has its own token');
  assert.equal((await raw(s.base, 'POST', '/api/donor/templates', { body, headers: { ...cookie, 'X-CSRF-Token': other.csrf } })).status, 403, 'a token from another session does not work');
  assert.equal((await raw(s.base, 'POST', '/api/donor/templates', { body, headers: { ...cookie, 'X-CSRF-Token': login.csrf } })).status, 201);
  assert.equal((await a('GET', '/state')).status, 200, 'reading needs no token');
  assert.equal((await raw(s.base, 'POST', '/api/auth/login', { body: { email: 'don.banquet@demo.ahaar.test', password: 'demo1234' }, headers: cookie })).status, 200, 'signing in needs none');
  const off = await boot({ requireCsrf: false });
  const c = client(off.base);
  await c.login('don.banquet@demo.ahaar.test');
  assert.equal((await raw(off.base, 'POST', '/api/donor/templates', { body, headers: { Cookie: c.cookie() } })).status, 201, 'the check can be switched off');
});

// ---------------------------------------------------------------------------------------------------------------
test('ops two-step sign-in: required before ops changes, asked at sign-in, one use per code, sealed at rest', async () => {
  const s = await boot({ mode: 'live', requireOps2fa: true, adminEmail: 'boss@ahaar.example', adminPassword: 'a-long-admin-secret-9' });
  const cfg = await client(s.base)('GET', '/config');
  assert.equal(cfg.ops2fa, true);
  const ops = client(s.base);
  await ops.login('boss@ahaar.example', 'a-long-admin-secret-9');
  assert.equal((await ops('GET', '/me')).user.totp, false);
  assert.equal((await ops('GET', '/ops/overview')).status, 200, 'looking is allowed');
  const blocked = await ops('POST', '/ops/org', { name: 'Seva Trust', address: '12 Road' });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.error.code, 'TOTP_ENROLL_REQUIRED');

  const setup = await ops('POST', '/auth/totp/setup', {});
  assert.equal(setup.status, 200, setup.text);
  assert.match(setup.secret, /^[A-Z2-7]{32}$/);
  assert.match(setup.uri, /^otpauth:\/\/totp\/Ahaar:boss%40ahaar\.example\?secret=/);
  const row = s.store.userByEmail('boss@ahaar.example');
  assert.ok(row.totp_secret.startsWith('v1.') && !row.totp_secret.includes(setup.secret), 'the secret is sealed in the database');
  assert.equal((await ops('POST', '/auth/totp/enable', { code: '000000' })).error.code, 'BAD_CODE');
  const first = totpAt(setup.secret, totpStep());
  assert.equal((await ops('POST', '/auth/totp/enable', { code: first })).status, 200);
  assert.equal((await ops('GET', '/me')).user.totp, true);
  assert.equal((await ops('POST', '/ops/org', { name: 'Seva Trust', address: '12 Road' })).status, 200, 'ops can change things now');
  assert.equal((await ops('POST', '/auth/totp/setup', {})).error.code, 'ALREADY_ON');

  // sign-in asks for the code after the password
  const again = client(s.base);
  const need = await again('POST', '/auth/login', { email: 'boss@ahaar.example', password: 'a-long-admin-secret-9' });
  assert.equal(need.status, 401);
  assert.equal(need.error.code, 'TOTP_REQUIRED');
  assert.equal((await again('POST', '/auth/login', { email: 'boss@ahaar.example', password: 'wrong-password-1', code: totpAt(setup.secret, totpStep() + 1) })).error.code, 'BAD_CREDENTIALS', 'the password is checked first');
  assert.equal((await again('POST', '/auth/login', { email: 'boss@ahaar.example', password: 'a-long-admin-secret-9', code: '123456' })).error.code, 'BAD_CODE');
  assert.equal((await again('POST', '/auth/login', { email: 'boss@ahaar.example', password: 'a-long-admin-secret-9', code: first })).error.code, 'BAD_CODE', 'the code used to turn it on cannot be reused');
  const next = totpAt(setup.secret, totpStep() + 1);
  assert.equal((await again('POST', '/auth/login', { email: 'boss@ahaar.example', password: 'a-long-admin-secret-9', code: next })).status, 200);
  assert.equal((await client(s.base)('POST', '/auth/login', { email: 'boss@ahaar.example', password: 'a-long-admin-secret-9', code: next })).error.code, 'BAD_CODE', 'and a code works once');

  // turning it off needs the password and a fresh code; then ops changes are blocked again until it is back on
  s.store.markTotpStep(row.id, 0);
  const keep = client(s.base);
  const fresh = totpAt(setup.secret, totpStep());
  await keep.login('boss@ahaar.example', 'a-long-admin-secret-9', fresh);
  assert.equal((await keep('POST', '/auth/totp/disable', { password: 'nope', code: totpAt(setup.secret, totpStep() + 1) })).error.code, 'BAD_CREDENTIALS');
  assert.equal((await keep('POST', '/auth/totp/disable', { password: 'a-long-admin-secret-9', code: totpAt(setup.secret, totpStep() + 1) })).status, 200);
  assert.equal((await keep('GET', '/me')).user, null, 'turning it off signs the account out everywhere');
  const back = client(s.base);
  await back.login('boss@ahaar.example', 'a-long-admin-secret-9');
  assert.equal((await back('POST', '/ops/org', { name: 'x y z', address: 'y y y' })).error.code, 'TOTP_ENROLL_REQUIRED');

  // other roles are not asked, and the demo accounts have no second step
  const demo = await boot();
  const d = client(demo.base);
  await d.login(OPS);
  assert.equal((await d('POST', '/auth/totp/setup', {})).error.code, 'DEMO_ACCOUNT');
  assert.equal((await d('POST', '/sim/env', { ambientC: 30 })).status, 200, 'demo ops is not blocked');
  const dn = client(demo.base);
  await dn.login('don.banquet@demo.ahaar.test');
  assert.equal((await dn('POST', '/auth/totp/setup', {})).status, 403);
});

test('the recovery tool clears a lost phone', async () => {
  const dir = join(tmp, 'totp-tool');
  const dbFile = join(dir, 'ahaar-live.db');
  const s = await startServer({ ...config, host: '127.0.0.1', port: 0, mode: 'live', dbFile, backupDir: join(dir, 'b'), requireOps2fa: true, adminEmail: 'boss@ahaar.example', adminPassword: 'a-long-admin-secret-9' }, quiet);
  running.push(s);
  const base = `http://127.0.0.1:${s.port}`;
  const c = client(base);
  await c.login('boss@ahaar.example', 'a-long-admin-secret-9');
  const setup = await c('POST', '/auth/totp/setup', {});
  await c('POST', '/auth/totp/enable', { code: totpAt(setup.secret, totpStep()) });
  assert.equal(s.store.userByEmail('boss@ahaar.example').totp_enabled, 1);
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [join(config.root, 'scripts', 'admin.mjs'), '--db', dbFile, 'reset-totp', 'boss@ahaar.example'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.store.userByEmail('boss@ahaar.example').totp_enabled, 0);
  assert.equal((await c('GET', '/me')).user, null);
  await client(base).login('boss@ahaar.example', 'a-long-admin-secret-9'); // password alone works again
});

// ---------------------------------------------------------------------------------------------------------------
test('the audit head is anchored outside, signed, and checked against the log', async () => {
  const received = [];
  const sink = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { received.push({ body: b, sig: req.headers['x-ahaar-signature'] }); res.end('ok'); }); });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  const dir = join(tmp, 'anchors');
  try {
    const s = await boot({ anchorUrl: `http://127.0.0.1:${sink.address().port}/in`, anchorSecret: 'shared-signing-secret', anchorDir: dir });
    const ops = client(s.base);
    await ops.login(OPS);
    assert.equal((await ops('POST', '/admin/anchors/run', {})).skipped, 'empty', 'nothing to anchor before the first entry');
    await ops('POST', '/sim/scenario', { id: 'happy' });
    for (let i = 0; i < 4; i++) await ops('POST', '/sim/step', { minutes: 30 });

    const one = await ops('POST', '/admin/anchors/run', {});
    assert.equal(one.status, 200, one.text);
    assert.equal(one.anchor.delivered, true);
    assert.equal(received.length, 1);
    const sent = JSON.parse(received[0].body);
    assert.equal(sent.service, 'ahaar');
    assert.equal(sent.seq, one.anchor.seq);
    assert.equal(sent.hash, s.rt.state.audit.at(-1).hash);
    assert.equal(received[0].sig, createHmac('sha256', 'shared-signing-secret').update(received[0].body).digest('hex'), 'the receiver can check who sent it');
    const file = join(dir, 'anchors-demo.jsonl');
    assert.ok(existsSync(file));
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1);
    assert.equal((await ops('POST', '/admin/anchors/run', {})).skipped, 'unchanged');
    assert.equal(received.length, 1);

    await ops('POST', '/sim/scenario', { id: 'noshow' });
    await ops('POST', '/sim/step', { minutes: 30 });
    assert.equal((await ops('POST', '/admin/anchors/run', {})).status, 200);
    assert.equal(received.length, 2);
    let list = await ops('GET', '/admin/anchors');
    assert.equal(list.anchors.length, 2);
    assert.ok(list.anchors.every((a) => a.status === 'OK' && a.delivered));
    assert.equal(list.configured.url && list.configured.dir, true);

    // an edit to history shows up: the chain breaks before the anchor, and anchors that disagree with the log are named
    await ops('POST', '/sim/tamper', {});
    list = await ops('GET', '/admin/anchors');
    assert.ok(list.anchors.every((a) => a.status === 'CHAIN_BROKEN'));
    await ops('POST', '/sim/untamper', {});
    s.store.addAnchor({ at: Date.now(), seq: 1, hash: 'a'.repeat(64) });
    s.store.addAnchor({ at: Date.now(), seq: 99999, hash: 'b'.repeat(64) });
    list = await ops('GET', '/admin/anchors');
    assert.deepEqual(list.anchors.slice(0, 2).map((a) => a.status), ['MISSING', 'MISMATCH']);
    assert.ok(list.anchors.slice(2).every((a) => a.status === 'OK'));
    assert.equal((await client(s.base)('GET', '/admin/anchors')).status, 401);
  } finally {
    sink.close();
  }
  // a target that is down leaves the anchor recorded but marked not delivered
  const down = await boot({ anchorUrl: 'http://127.0.0.1:1/in' });
  const o2 = client(down.base);
  await o2.login(OPS);
  await o2('POST', '/sim/scenario', { id: 'happy' });
  const miss = await o2('POST', '/admin/anchors/run', {});
  assert.equal(miss.anchor.delivered, false);
  assert.match(miss.anchor.note, /url failed/);
});

// ---------------------------------------------------------------------------------------------------------------
test('a repeated request with the same Idempotency-Key is answered, not carried out twice', async () => {
  const s = await boot();
  const donor = client(s.base);
  await donor.login('don.banquet@demo.ahaar.test');
  const before = (await donor.state()).donors.don_banquet.templates.length;
  const body = { title: 'Idli', category: 'rice_dish', vegStatus: 'veg', holding: 'hot_held', kgPerPortion: 0.2, portions: 30 };
  const key = { 'Idempotency-Key': 'retry-key-0001' };
  const first = await donor('POST', '/donor/templates', body, key);
  const second = await donor('POST', '/donor/templates', body, key);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(second.data.id, first.data.id);
  assert.equal(second.headers['idempotent-replay'], 'true');
  assert.equal(first.headers['idempotent-replay'], undefined);
  assert.equal(second.snapshot, undefined, 'a replay carries the result, not an old copy of the screen');
  assert.equal((await donor.state()).donors.don_banquet.templates.length, before + 1);

  assert.equal((await donor('POST', `/donor/templates/${first.data.id}/delete`, {}, key)).error.code, 'KEY_REUSED', 'one key, one request');
  // three at once: one runs, the others wait for its answer
  const burst = await Promise.all([1, 2, 3].map(() => donor('POST', '/donor/templates', { ...body, title: 'Upma' }, { 'Idempotency-Key': 'burst-key-0001' })));
  assert.equal(new Set(burst.map((r) => r.data.id)).size, 1);
  assert.equal((await donor.state()).donors.don_banquet.templates.length, before + 2);
  // keys belong to one account, and a key that is too short is ignored
  const other = client(s.base);
  await other.login('don.hostel@demo.ahaar.test');
  const mine = await other('POST', '/donor/templates', body, key);
  assert.equal(mine.status, 201);
  assert.notEqual(mine.data.id, first.data.id);
  const a = await donor('POST', '/donor/templates', body, { 'Idempotency-Key': 'short' });
  const b = await donor('POST', '/donor/templates', body, { 'Idempotency-Key': 'short' });
  assert.notEqual(a.data.id, b.data.id);
  assert.ok(s.store.purgeIdem(Date.now() + 1000) >= 3, 'kept replies are cleaned up');
});

// ---------------------------------------------------------------------------------------------------------------
function openStream(base, cookie) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, path: '/api/events', method: 'GET', headers: { Cookie: cookie, Accept: 'text/event-stream' }, agent: false }, (res) => {
      if (res.statusCode !== 200) { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b) })); return; }
      const events = [];
      let buf = '';
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const name = /^event: (.+)$/m.exec(block)?.[1];
          if (name) { const data = JSON.parse(/^data: (.+)$/m.exec(block)[1]); events.push({ name, data }); for (const w of [...waiters]) w(); }
        }
      });
      const waitFor = (name, ms = 3000) => new Promise((ok, no) => {
        const look = () => events.find((e) => e.name === name);
        if (look()) return ok(look());
        const t = setTimeout(() => no(new Error(`no "${name}" event in ${ms} ms`)), ms);
        const w = () => { if (look()) { clearTimeout(t); waiters.splice(waiters.indexOf(w), 1); ok(look()); } };
        waiters.push(w);
      });
      resolve({ status: 200, headers: res.headers, events, waitFor, close: () => req.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

test('live updates: a stream tells the page when the revision moves, and is limited and checked', async () => {
  const s = await boot();
  assert.equal((await openStream(s.base, '')).status, 401, 'signed-out callers get nothing');
  const ops = client(s.base);
  await ops.login(OPS);
  const stream = await openStream(s.base, ops.cookie());
  assert.equal(stream.status, 200);
  assert.match(stream.headers['content-type'], /text\/event-stream/);
  assert.equal(stream.headers['x-accel-buffering'], 'no');
  const hello = await stream.waitFor('hello');
  assert.equal(hello.data.rev, s.rt.rev);
  const other = client(s.base);
  await other.login(OPS);
  await other('POST', '/sim/env', { ambientC: 31 });
  const moved = await stream.waitFor('rev');
  assert.ok(moved.data.rev > hello.data.rev, 'the hint carries the new revision, not any data');
  assert.ok(!/ambient|snapshot|listings/.test(JSON.stringify(stream.events)), 'the stream carries no state');
  assert.equal(s.app.streams.size, 1);

  // at most five per account; the sixth is refused
  const extra = [];
  for (let i = 0; i < 4; i++) extra.push(await openStream(s.base, ops.cookie()));
  assert.ok(extra.every((x) => x.status === 200));
  const sixth = await openStream(s.base, ops.cookie());
  assert.equal(sixth.status, 429);
  assert.equal(sixth.json.error.code, 'TOO_MANY_STREAMS');

  // the heartbeat drops a stream whose session has ended
  await ops('POST', '/auth/logout', {});
  s.app.beat();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.app.streams.size, 0);
  stream.close();
  extra.forEach((x) => x.close());
});
