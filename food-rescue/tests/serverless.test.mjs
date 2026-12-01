import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { config } from '../server/config.js';
import { PgStore } from '../server/pg-store.js';
import { PgLimiter } from '../server/pg-limiter.js';
import { createServerlessHandler } from '../server/serverless.js';

function pglitePool(db) {
  const query = async (sql, values) => {
    if (!values && sql.includes(';')) { await db.exec(sql); return { rows: [] }; }
    return db.query(sql, values);
  };
  return {
    query,
    connect: async () => ({ query, release() {} }),
  };
}

test('PgStore persists users, state, audit, photos, idempotency and shared rate limits', async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  const first = new PgStore(pool);
  await first.beginRequest();
  const user = first.createUser({ email: 'demo@example.test', name: 'Demo', passwordHash: 'hash', role: 'donor', actorId: 'donor_1' });
  first.createSession('token-hash', user.id, 60_000, '127.0.0.1', 'test');
  first.saveState('{"ok":true}', 4);
  first.mirrorAudit([{ seq: 1, ts: 10, type: 'TEST', listingId: 'l1', hash: 'h1', prevHash: '' }], 0);
  first.addPhoto({ id: 'photo-1', userId: user.id, kind: 'pickup', mime: 'image/jpeg', bytes: Buffer.from('image'), sha256: 'abc' });
  first.putIdem(user.id, 'request-1234', 'POST /test', 200, '{"ok":true}');
  first.addAnchor({ at: 10, seq: 1, hash: 'h1' });
  const limiter = new PgLimiter(first);
  assert.equal(limiter.take('ip:test', 2, 60_000), true);
  await first.commitRequest();

  const next = new PgStore(pool);
  await next.beginRequest();
  assert.equal(next.userByEmail('DEMO@example.test').id, user.id);
  assert.equal(next.sessionByHash('token-hash').user_id, user.id);
  assert.deepEqual(next.loadState(), { json: '{"ok":true}', rev: 4 });
  assert.equal(next.auditRows()[0].hash, 'h1');
  assert.equal(next.photoMeta('photo-1').sha256, 'abc');
  assert.equal(Buffer.from(await next.preloadPhotoBytes('photo-1')).toString(), 'image');
  assert.equal(next.getIdem(user.id, 'request-1234').status, 200);
  assert.equal(next.lastAnchor().hash, 'h1');
  assert.equal(new PgLimiter(next).take('ip:test', 2, 60_000), true);
  await next.commitRequest();

  const third = new PgStore(pool);
  await third.beginRequest();
  assert.equal(new PgLimiter(third).take('ip:test', 2, 60_000), false);
  await third.commitRequest();
  await db.close();
});

test('Vercel handler serves API requests from shared Postgres state', async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  const cfg = { ...config, mode: 'demo', serverless: true, secureCookies: true, trustProxy: true, secretKey: 'test-secret', backupEveryMin: 0, anchorEveryMin: 0, anchorUrl: null, anchorDir: null };
  const handler = createServerlessHandler({ dbPool: pool, cfg, log: { info() {}, warn() {}, error() {} } });
  const invoke = async (url, { method = 'GET', body, headers = {} } = {}) => {
    const requestHeaders = { host: 'localhost', ...headers };
    const requestBody = body == null ? [] : [Buffer.from(JSON.stringify(body))];
    if (body != null) requestHeaders['content-length'] = Buffer.byteLength(JSON.stringify(body));
    const req = Object.assign(Readable.from(requestBody), { method, url, headers: requestHeaders, socket: { remoteAddress: '127.0.0.1' } });
    const res = {
      statusCode: 200,
      headers: {},
      writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers; },
      end(body) { this.body = body; },
    };
    await handler(req, res);
    return res;
  };
  const health = await invoke('/api/health');
  assert.equal(health.statusCode, 200);
  assert.equal(JSON.parse(health.body).ok, true);
  const stats = await invoke('/api/stats');
  assert.equal(stats.statusCode, 200);
  assert.equal(JSON.parse(stats.body).ok, true);
  const publicConfig = await invoke('/api/config');
  const demoEmail = JSON.parse(publicConfig.body).demoAccounts[0].email;
  const login = await invoke('/api/auth/demo', { method: 'POST', body: { email: demoEmail }, headers: { origin: 'http://localhost', 'content-type': 'application/json' } });
  assert.equal(login.statusCode, 200);
  const me = await invoke('/api/me', { headers: { cookie: login.headers['set-cookie'].split(';')[0] } });
  assert.equal(JSON.parse(me.body).user.email, demoEmail);
  const events = await invoke('/api/events');
  assert.equal(events.statusCode, 501);
  await db.close();
});
