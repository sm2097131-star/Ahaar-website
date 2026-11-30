// The in-browser backend (used when the site is hosted as static files) must behave like the server for what a visitor can do.
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => void mem.set(k, String(v)),
  removeItem: (k) => void mem.delete(k),
};
const L = await import('../js/local-backend.js');
const { listingInputFromTemplate } = await import('../js/templates.js');

const call = (method, path, body) => L.handle(method, path, body);
const login = async (email, password = 'demo1234') => {
  const r = await call('POST', '/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r));
  return r;
};
const state = async () => (await call('GET', '/state?rev=0')).snapshot;

test('config, sign-in and who-am-i', async () => {
  await L.initLocal({ tick: false });
  const cfg = await call('GET', '/config');
  assert.equal(cfg.local, true);
  assert.ok(cfg.demoAccounts.length >= 17);
  assert.ok(cfg.scenarios.length >= 5);
  assert.equal((await call('GET', '/me')).user, null);
  assert.equal((await call('GET', '/state')).status, 401);
  assert.equal((await call('POST', '/auth/login', { email: 'don.banquet@demo.ahaar.test', password: 'nope' })).status, 401);
  await login('don.banquet@demo.ahaar.test');
  assert.equal((await call('GET', '/me')).user.actorId, 'don_banquet');
  await call('POST', '/auth/logout');
  assert.equal((await call('GET', '/me')).user, null);
});

test('a donor snapshot holds no secrets and no other donor data; roles are enforced', async () => {
  await login('don.banquet@demo.ahaar.test');
  const s = await state();
  assert.deepEqual(Object.keys(s.donors), ['don_banquet']);
  assert.ok(!/"secret"|otpCommit/.test(JSON.stringify(s)));
  assert.equal((await call('POST', '/hub/status', { status: 'open' })).status, 403);
  assert.equal((await call('POST', '/sim/reset')).status, 403, 'only ops may reset');
});

test('demo scenario runs to completion on the in-browser clock and the audit chain stays intact', async () => {
  await login('ops@demo.ahaar.test');
  const r = await call('POST', '/sim/scenario', { id: 'happy' });
  assert.equal(r.status, 200, JSON.stringify(r.error));
  for (let i = 0; i < 6; i++) await call('POST', '/sim/step', { minutes: 30 });
  const s = await state();
  const l = Object.values(s.listings).find((x) => x.title === 'Veg biryani');
  assert.ok(['CLOSED', 'DELIVERED'].includes(l.status), 'listing finished: ' + l.status);
  assert.equal(s.auditMeta.ok, true);
  assert.ok(s.pipeline.CLOSED >= 1);
});

test('tamper demo breaks the chain and undo restores it', async () => {
  await login('ops@demo.ahaar.test');
  assert.equal((await call('POST', '/sim/tamper')).status, 200);
  assert.equal((await state()).auditMeta.ok, false);
  assert.equal((await call('POST', '/ops/audit/verify')).data.ok, false);
  assert.equal((await call('POST', '/sim/untamper')).status, 200);
  assert.equal((await state()).auditMeta.ok, true);
});

test('sign-up works, passwords are hashed, approvals gate the new courier and hub', async () => {
  const bad = await call('POST', '/auth/register', { role: 'hub', email: 'x@y.co', password: 'short', name: 'H', locality: 'L' });
  assert.equal(bad.error.code, 'BAD_PASSWORD');
  const hub = await call('POST', '/auth/register', { role: 'hub', email: 'Shelter@Example.com', password: 'longenough1', name: 'Hope Shelter', locality: 'Deccan', type: 'night_shelter', portionsPerDay: 80 });
  assert.equal(hub.status, 201, JSON.stringify(hub));
  assert.equal((await call('POST', '/auth/register', { role: 'donor', email: 'shelter@example.com', password: 'longenough1', name: 'Dup', locality: 'x' })).status, 409);
  assert.ok(!mem.get('ahaar.local.v1').includes('longenough1'), 'the password is not stored in clear');
  assert.equal((await call('POST', '/hub/status', { status: 'open' })).error.code, 'HUB_NOT_VERIFIED');
  await login('ops@demo.ahaar.test');
  assert.equal((await call('POST', `/ops/hubs/${hub.user.actorId}/verify`, {})).status, 200);
  await login('shelter@example.com', 'longenough1');
  assert.equal((await call('POST', '/hub/status', { status: 'open' })).status, 200);
});

test('state and accounts survive a page reload', async () => {
  await login('ops@demo.ahaar.test');
  const before = await state();
  L.runTick();
  L.flush(); // what the browser's pagehide event does
  await L.initLocal({ tick: false }); // "reload": reads localStorage again
  await login('shelter@example.com', 'longenough1');
  const after = await state();
  assert.ok(Object.keys(after.hubs).length >= Object.keys(before.hubs).length, 'registered hub is still there');
  await login('ops@demo.ahaar.test');
  assert.equal((await state()).audit.length, before.audit.length);
});
