// Vercel entry point. PostgreSQL is authoritative; each invocation works under a DB lock and commits before replying.
import { EventEmitter } from 'node:events';
import { Pool } from 'pg';
import { config } from './config.js';
import { createApp, ensureAccounts } from './app.js';
import { PgStore } from './pg-store.js';
import { PgLimiter } from './pg-limiter.js';
import { Runtime } from './runtime.js';
import { Metrics } from './metrics.js';
import { SECURITY_HEADERS } from './http.js';

const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 2,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 1000,
  allowExitOnIdle: true,
}) : null;

function deployedConfig() {
  const mode = process.env.AHAAR_MODE === 'demo' ? 'demo' : 'live';
  return {
    ...config,
    mode,
    port: 3000,
    host: '0.0.0.0',
    serverless: true,
    secureCookies: true,
    trustProxy: true,
    backupEveryMin: 0,
    backupDir: '/tmp/ahaar-backups',
    anchorDir: null,
    anchorEveryMin: config.anchorEveryMin,
    requireOps2fa: mode === 'live' && process.env.AHAAR_REQUIRE_OPS_2FA !== '0',
  };
}

class BufferedResponse extends EventEmitter {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = {};
    this.headersSent = false;
    this.ended = false;
    this.chunks = [];
  }
  setHeader(name, value) { this.headers[name.toLowerCase()] = value; }
  getHeader(name) { return this.headers[name.toLowerCase()]; }
  writeHead(status, headers = {}) {
    this.statusCode = status;
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    this.headersSent = true;
    return this;
  }
  write(chunk) {
    if (this.ended) return false;
    this.headersSent = true;
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  }
  end(chunk) {
    if (chunk != null) this.write(chunk);
    this.ended = true;
    this.headersSent = true;
    this.emit('finish');
    this.emit('close');
    return this;
  }
  destroy(error) {
    this.ended = true;
    if (error) this.emit('error', error);
    this.emit('close');
    return this;
  }
  get body() { return Buffer.concat(this.chunks); }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

export function createServerlessHandler({ dbPool = pool, cfg = deployedConfig(), log = console } = {}) {
  return async function serverless(req, res) {
    if (!dbPool) return send(res, 503, { ok: false, error: { code: 'DATABASE_NOT_CONFIGURED', message: 'Set DATABASE_URL to the Neon PostgreSQL connection string.' } });
    if (cfg.mode === 'live' && !cfg.adminPassword) return send(res, 503, { ok: false, error: { code: 'ADMIN_PASSWORD_NOT_CONFIGURED', message: 'Set AHAAR_ADMIN_PASSWORD before starting the live server.' } });
    if (cfg.mode === 'live' && (!cfg.secretKey || Buffer.byteLength(cfg.secretKey) < 32)) return send(res, 503, { ok: false, error: { code: 'SECRET_KEY_NOT_CONFIGURED', message: 'Set AHAAR_SECRET_KEY to a stable random value of at least 32 bytes.' } });
    if (String(req.url || '').split('?')[0] === '/api/events') {
      return send(res, 501, { ok: false, error: { code: 'STREAMS_UNAVAILABLE', message: 'Live event streams are unavailable on serverless hosting; the page uses polling.' } });
    }

    const store = new PgStore(dbPool);
    let rt;
    let app;
    try {
      await store.beginRequest();
      const metrics = new Metrics();
      rt = new Runtime({ store, mode: cfg.mode, log, metrics, saveEveryMs: cfg.saveEveryMs });
      const savedTick = Number(store.getMeta('serverless.lastTickAt')) || Date.now();
      rt.lastTickAt = savedTick;
      rt.init({ preserveRevision: true });
      if (!store.countUsers() || (cfg.mode === 'live' && !store.countUsers('ops'))) {
        await ensureAccounts({ cfg, store, rt, log });
      }
      const limiter = new PgLimiter(store);
      app = createApp({ cfg, store, rt, limiter, log });

      // Functions have no durable timer. Advance the engine on each request and expire stale records here.
      rt.tick();
      if (cfg.mode === 'live') rt.dirty = true;
      store.setMeta('serverless.lastTickAt', String(rt.lastTickAt));
      store.purgeExpiredSessions();
      store.purgePhotos(Date.now() - cfg.photoKeepDays * 24 * 60 * 60 * 1000);
      store.purgeIdem(Date.now() - 24 * 60 * 60 * 1000);
      limiter.sweep();

      const photo = new URL(req.url, 'http://localhost').pathname.match(/^\/api\/photo\/([^/]+)$/);
      if (req.method === 'GET' && photo) {
        let id;
        try { id = decodeURIComponent(photo[1]); } catch { id = ''; }
        if (id) await store.preloadPhotoBytes(id);
      }

      const buffered = new BufferedResponse();
      await app.handle(req, buffered, new URL(req.url, 'http://localhost'), {});
      if (!buffered.ended) {
        await store.rollbackRequest();
        return send(res, 501, { ok: false, error: { code: 'STREAMS_UNAVAILABLE', message: 'This endpoint needs a long-lived server connection.' } });
      }

      if (rt.dirty) rt.persist(true);
      const last = store.lastAnchor();
      const anchorDue = cfg.anchorUrl && cfg.anchorEveryMin > 0 && (!last || Date.now() - last.at >= cfg.anchorEveryMin * 60_000);
      if (anchorDue) await app.runAnchor();
      await store.commitRequest();
      res.writeHead(buffered.statusCode, buffered.headers);
      res.end(req.method === 'HEAD' ? undefined : buffered.body);
    } catch (e) {
      try { await store.rollbackRequest(); } catch {}
      log.error?.('[serverless] request failed:', e);
      send(res, 503, { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'The service could not complete this request. Try again shortly.' } });
    }
  };
}

export default createServerlessHandler();
