// PostgreSQL adapter for short-lived serverless requests.
// Each request holds one advisory lock, loads a consistent working set, then commits its changes.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('donor','courier','hub','ops')),
  actor_id TEXT NOT NULL,
  demo INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  last_login_at BIGINT,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_step BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS users_actor ON users (role, actor_id);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS state_snapshots (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  rev BIGINT NOT NULL,
  saved_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  seq BIGINT PRIMARY KEY,
  ts BIGINT NOT NULL,
  type TEXT NOT NULL,
  listing_id TEXT,
  hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_listing ON audit_log (listing_id);
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS anchors (
  id BIGINT PRIMARY KEY,
  at BIGINT NOT NULL,
  seq BIGINT NOT NULL,
  hash TEXT NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0,
  note TEXT
);
CREATE TABLE IF NOT EXISTS idempotency (
  user_id BIGINT NOT NULL,
  key TEXT NOT NULL,
  route TEXT NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  bytes BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_created ON photos (created_at);
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  reset_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_reset ON rate_limits (reset_at);
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_step BIGINT NOT NULL DEFAULT 0;
`;

const clone = (v) => v == null ? v : Buffer.isBuffer(v) ? Buffer.from(v) : structuredClone(v);
const cloneMap = (m) => new Map([...m].map(([k, v]) => [k, clone(v)]));
const same = (a, b) => Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : JSON.stringify(a) === JSON.stringify(b);
const n = (v) => v == null ? v : Number(v);

export class PgStore {
  static schemaPromises = new WeakMap();

  constructor(pool) {
    this.pool = pool;
    this.client = null;
    this.users = new Map();
    this.sessions = new Map();
    this.snapshot = null;
    this.audit = new Map();
    this.meta = new Map();
    this.anchors = new Map();
    this.idempotency = new Map();
    this.photos = new Map();
    this.rateLimits = new Map();
    this.original = null;
    this.nextUserId = 1;
    this.nextAnchorId = 1;
    this.active = false;
    this.managedBackups = true;
    this.auditClearRequested = false;
  }

  static async ensureSchema(pool) {
    let pending = this.schemaPromises.get(pool);
    if (!pending) {
      pending = pool.query(SCHEMA).catch((e) => { this.schemaPromises.delete(pool); throw e; });
      this.schemaPromises.set(pool, pending);
    }
    await pending;
  }

  async beginRequest() {
    if (this.active) throw new Error('PgStore request already active.');
    await PgStore.ensureSchema(this.pool);
    this.client = await this.pool.connect();
    try {
      await this.client.query('BEGIN');
      // A single city snapshot is the engine's transaction boundary. This lock spans all Vercel instances.
      await this.client.query('SELECT pg_advisory_xact_lock(73142026001)');
      const c = this.client;
      const [users, sessions, snapshots, audit, meta, anchors, idempotency, photos, limits] = await Promise.all([
        c.query('SELECT * FROM users ORDER BY id'),
        c.query('SELECT * FROM sessions ORDER BY created_at, token_hash'),
        c.query('SELECT * FROM state_snapshots WHERE id = 1'),
        c.query('SELECT seq, hash, json FROM audit_log ORDER BY seq'),
        c.query('SELECT key, value FROM app_meta'),
        c.query('SELECT * FROM anchors ORDER BY id'),
        c.query('SELECT * FROM idempotency'),
        c.query('SELECT id, user_id, kind, mime, size, sha256, created_at FROM photos'),
        c.query('SELECT key, hits, reset_at FROM rate_limits'),
      ]);
      this.users = new Map(users.rows.map((r) => [n(r.id), { ...r, id: n(r.id), created_at: n(r.created_at), last_login_at: n(r.last_login_at), totp_step: n(r.totp_step) }]));
      this.sessions = new Map(sessions.rows.map((r) => [r.token_hash, { ...r, user_id: n(r.user_id), created_at: n(r.created_at), expires_at: n(r.expires_at), last_seen_at: n(r.last_seen_at) }]));
      const row = snapshots.rows[0];
      this.snapshot = row ? { json: row.json, rev: n(row.rev), saved_at: n(row.saved_at) } : null;
      this.audit = new Map(audit.rows.map((r) => [n(r.seq), { seq: n(r.seq), hash: r.hash, json: r.json }]));
      this.meta = new Map(meta.rows.map((r) => [r.key, r.value]));
      this.anchors = new Map(anchors.rows.map((r) => [n(r.id), { ...r, id: n(r.id), at: n(r.at), seq: n(r.seq), delivered: n(r.delivered) }]));
      this.idempotency = new Map(idempotency.rows.map((r) => [`${n(r.user_id)}:${r.key}`, { ...r, user_id: n(r.user_id), status: n(r.status), created_at: n(r.created_at) }]));
      this.photos = new Map(photos.rows.map((r) => [r.id, { ...r, user_id: n(r.user_id), size: n(r.size), created_at: n(r.created_at), bytes: null }]));
      this.rateLimits = new Map(limits.rows.map((r) => [r.key, { hits: n(r.hits), resetAt: n(r.reset_at) }]));
      this.nextUserId = Math.max(0, ...this.users.keys()) + 1;
      this.nextAnchorId = Math.max(0, ...this.anchors.keys()) + 1;
      this.original = {
        users: cloneMap(this.users), sessions: cloneMap(this.sessions), snapshot: clone(this.snapshot), audit: cloneMap(this.audit),
        meta: cloneMap(this.meta), anchors: cloneMap(this.anchors), idempotency: cloneMap(this.idempotency),
        photos: cloneMap(this.photos), rateLimits: cloneMap(this.rateLimits),
      };
      this.active = true;
    } catch (e) {
      try { await this.client.query('ROLLBACK'); } catch {}
      this.client.release();
      this.client = null;
      throw e;
    }
  }

  assertActive() { if (!this.active) throw new Error('PgStore method called outside a request transaction.'); }
  tx(fn) { this.assertActive(); return fn(); }

  async preloadPhotoBytes(id) {
    this.assertActive();
    const p = this.photos.get(id);
    if (!p || p.bytes) return p?.bytes || null;
    const r = await this.client.query('SELECT bytes FROM photos WHERE id = $1', [id]);
    p.bytes = r.rows[0]?.bytes || null;
    return p.bytes;
  }

  loadState() { return this.snapshot ? { json: this.snapshot.json, rev: this.snapshot.rev } : null; }
  saveState(json, rev) { this.assertActive(); this.snapshot = { json, rev, saved_at: Date.now() }; }
  clearState() { this.assertActive(); this.snapshot = null; this.audit.clear(); this.photos.clear(); this.auditClearRequested = true; }

  addPhoto({ id, userId, kind, mime, bytes, sha256 }) {
    this.assertActive();
    this.photos.set(id, { id, user_id: userId, kind, mime, size: bytes.length, sha256, created_at: Date.now(), bytes: Buffer.from(bytes) });
  }
  photoMeta(id) { const p = this.photos.get(id); if (!p) return null; const { bytes, ...meta } = p; return meta; }
  photoBytes(id) { return this.photos.get(id)?.bytes || null; }
  countPhotos() { return this.photos.size; }
  purgePhotos(olderThanMs) { let count = 0; for (const [id, p] of this.photos) if (p.created_at < olderThanMs) { this.photos.delete(id); count++; } return count; }

  auditCount() { return this.audit.size; }
  mirrorAudit(entries, fromIndex) {
    this.assertActive();
    let count = 0;
    for (let i = fromIndex; i < entries.length; i++) {
      const e = entries[i];
      if (!this.audit.has(e.seq)) { this.audit.set(e.seq, { seq: e.seq, hash: e.hash, json: JSON.stringify(e) }); count++; }
    }
    return count;
  }
  auditRows() { return [...this.audit.values()].sort((a, b) => a.seq - b.seq); }

  getMeta(key) { return this.meta.get(key) ?? null; }
  setMeta(key, value) { this.assertActive(); this.meta.set(key, String(value)); }

  addAnchor({ at, seq, hash }) {
    this.assertActive(); const id = this.nextAnchorId++;
    this.anchors.set(id, { id, at, seq, hash, delivered: 0, note: null }); return id;
  }
  markAnchor(id, delivered, note) { const a = this.anchors.get(id); if (a) Object.assign(a, { delivered: delivered ? 1 : 0, note: note ?? null }); }
  lastAnchor() { return [...this.anchors.values()].sort((a, b) => b.id - a.id)[0] || null; }
  listAnchors(limit = 50) { return [...this.anchors.values()].sort((a, b) => b.id - a.id).slice(0, limit); }

  getIdem(userId, key) { const r = this.idempotency.get(`${userId}:${key}`); return r ? { route: r.route, status: r.status, body: r.body } : null; }
  putIdem(userId, key, route, status, body) { this.assertActive(); const k = `${userId}:${key}`; if (!this.idempotency.has(k)) this.idempotency.set(k, { user_id: userId, key, route, status, body, created_at: Date.now() }); }
  purgeIdem(olderThanMs) { let count = 0; for (const [k, r] of this.idempotency) if (r.created_at < olderThanMs) { this.idempotency.delete(k); count++; } return count; }

  setTotpPending(userId, sealed) { const u = this.users.get(userId); if (u) Object.assign(u, { totp_secret: sealed, totp_enabled: 0, totp_step: 0 }); }
  enableTotp(userId, step) { const u = this.users.get(userId); if (u) Object.assign(u, { totp_enabled: 1, totp_step: step }); }
  markTotpStep(userId, step) { const u = this.users.get(userId); if (u) u.totp_step = step; }
  clearTotp(userId) { const u = this.users.get(userId); if (u) Object.assign(u, { totp_secret: null, totp_enabled: 0, totp_step: 0 }); this.deleteUserSessions(userId); }

  userById(id) { return this.users.get(Number(id)) || null; }
  userByEmail(email) { const norm = String(email).toLowerCase(); return [...this.users.values()].find((u) => u.email.toLowerCase() === norm) || null; }
  userByActor(role, actorId) { return [...this.users.values()].find((u) => u.role === role && u.actor_id === actorId) || null; }
  countUsers(role) { return role ? [...this.users.values()].filter((u) => u.role === role).length : this.users.size; }
  createUser({ email, name, passwordHash, role, actorId, demo = 0 }) {
    this.assertActive(); const id = this.nextUserId++;
    const row = { id, email: email.toLowerCase(), name, password_hash: passwordHash, role, actor_id: actorId, demo: demo ? 1 : 0, disabled: 0, created_at: Date.now(), last_login_at: null, totp_secret: null, totp_enabled: 0, totp_step: 0 };
    this.users.set(id, row); return row;
  }
  listUsers() { return [...this.users.values()].sort((a, b) => a.id - b.id).map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actor_id: u.actor_id, demo: u.demo, disabled: u.disabled, totp_enabled: u.totp_enabled, created_at: u.created_at, last_login_at: u.last_login_at })); }
  demoUsers() { return [...this.users.values()].filter((u) => u.demo === 1 && u.disabled === 0).sort((a, b) => a.id - b.id).map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, actor_id: u.actor_id })); }
  setDisabled(id, disabled) { const u = this.users.get(Number(id)); if (u) u.disabled = disabled ? 1 : 0; if (disabled) this.deleteUserSessions(id); }
  setPassword(id, hash) { const u = this.users.get(Number(id)); if (u) u.password_hash = hash; }
  touchLogin(id) { const u = this.users.get(Number(id)); if (u) u.last_login_at = Date.now(); }
  deleteNonDemoUsers() { for (const [id, u] of this.users) if (!u.demo && u.role !== 'ops') { this.users.delete(id); this.deleteUserSessions(id); } }

  createSession(tokenHash, userId, ttlMs, ip, ua, keep = 10) {
    this.assertActive(); const now = Date.now();
    this.sessions.set(tokenHash, { token_hash: tokenHash, user_id: userId, created_at: now, expires_at: now + ttlMs, last_seen_at: now, ip: ip ?? null, ua: (ua ?? '').slice(0, 200) });
    const mine = [...this.sessions.values()].filter((s) => s.user_id === userId).sort((a, b) => b.created_at - a.created_at);
    for (const s of mine.slice(keep)) this.sessions.delete(s.token_hash);
  }
  countSessions() { return [...this.sessions.values()].filter((s) => s.expires_at >= Date.now()).length; }
  sessionByHash(tokenHash) { return this.sessions.get(tokenHash) || null; }
  slideSession(tokenHash, expiresAt) { const s = this.sessions.get(tokenHash); if (s) Object.assign(s, { last_seen_at: Date.now(), expires_at: expiresAt }); }
  deleteSession(tokenHash) { this.sessions.delete(tokenHash); }
  deleteUserSessions(userId, exceptHash = null) { for (const [k, s] of this.sessions) if (s.user_id === Number(userId) && s.token_hash !== exceptHash) this.sessions.delete(k); }
  purgeExpiredSessions() { const now = Date.now(); for (const [k, s] of this.sessions) if (s.expires_at < now) this.sessions.delete(k); }

  getRateLimit(key) { return this.rateLimits.get(key) || null; }
  setRateLimit(key, hits, resetAt) { this.rateLimits.set(key, { hits, resetAt }); }
  deleteRateLimit(key) { this.rateLimits.delete(key); }
  purgeRateLimits(now = Date.now()) { for (const [k, v] of this.rateLimits) if (now > v.resetAt) this.rateLimits.delete(k); }
  ping() { return this.active; }

  async commitRequest() {
    this.assertActive();
    const c = this.client;
    try {
      await this.#syncMap('users', this.original.users, this.users, ['id','email','name','password_hash','role','actor_id','demo','disabled','created_at','last_login_at','totp_secret','totp_enabled','totp_step'], (u) => [u.id,u.email,u.name,u.password_hash,u.role,u.actor_id,u.demo,u.disabled,u.created_at,u.last_login_at,u.totp_secret,u.totp_enabled,u.totp_step], 'id');
      await this.#syncMap('sessions', this.original.sessions, this.sessions, ['token_hash','user_id','created_at','expires_at','last_seen_at','ip','ua'], (s) => [s.token_hash,s.user_id,s.created_at,s.expires_at,s.last_seen_at,s.ip,s.ua], 'token_hash');
      if (!same(this.original.snapshot, this.snapshot)) {
        if (!this.snapshot) await c.query('DELETE FROM state_snapshots WHERE id = 1');
        else await c.query('INSERT INTO state_snapshots (id,json,rev,saved_at) VALUES (1,$1,$2,$3) ON CONFLICT(id) DO UPDATE SET json=EXCLUDED.json,rev=EXCLUDED.rev,saved_at=EXCLUDED.saved_at', [this.snapshot.json,this.snapshot.rev,this.snapshot.saved_at]);
      }
      const auditBefore = this.auditClearRequested ? new Map() : this.original.audit;
      if (this.auditClearRequested) await c.query('DELETE FROM audit_log');
      await this.#syncMap('audit_log', auditBefore, this.audit, ['seq','ts','type','listing_id','hash','prev_hash','json'], (r) => { const e = JSON.parse(r.json); return [e.seq,e.ts,e.type,e.listingId ?? null,e.hash,e.prevHash,r.json]; }, 'seq', true);
      await this.#syncMap('app_meta', this.original.meta, this.meta, ['key','value'], (v,k) => [k,v], 'key');
      await this.#syncMap('anchors', this.original.anchors, this.anchors, ['id','at','seq','hash','delivered','note'], (a) => [a.id,a.at,a.seq,a.hash,a.delivered,a.note], 'id');
      await this.#syncMap('idempotency', this.original.idempotency, this.idempotency, ['user_id','key','route','status','body','created_at'], (r) => [r.user_id,r.key,r.route,r.status,r.body,r.created_at], ['user_id','key']);
      await this.#syncMap('photos', this.original.photos, this.photos, ['id','user_id','kind','mime','size','sha256','created_at','bytes'], (p) => [p.id,p.user_id,p.kind,p.mime,p.size,p.sha256,p.created_at,p.bytes], 'id');
      await this.#syncMap('rate_limits', this.original.rateLimits, this.rateLimits, ['key','hits','reset_at'], (r,k) => [k,r.hits,r.resetAt], 'key');
      await c.query('COMMIT');
    } catch (e) {
      try { await c.query('ROLLBACK'); } catch {}
      throw e;
    } finally {
      this.active = false;
      c.release();
      this.client = null;
    }
  }

  async #syncMap(table, before, after, columns, values, key, insertOnly = false) {
    const c = this.client;
    for (const k of before.keys()) if (!after.has(k) && !insertOnly) {
      const where = Array.isArray(key) ? key : [key];
      const row = before.get(k);
      await c.query(`DELETE FROM ${table} WHERE ${where.map((x, i) => `${x}=$${i+1}`).join(' AND ')}`, where.map((x) => row[x]));
    }
    const whereCols = Array.isArray(key) ? key : [key];
    for (const [k, row] of after) {
      if (insertOnly && before.has(k)) continue;
      if (table === 'photos' && before.has(k)) continue; // reads preload bytes, but existing evidence is immutable
      if (before.has(k) && same(before.get(k), row)) continue;
      const vals = values(row, k);
      const placeholders = vals.map((_, i) => `$${i+1}`).join(',');
      const updates = columns.filter((x) => !whereCols.includes(x)).map((x) => `${x}=EXCLUDED.${x}`).join(',');
      const conflict = updates ? `DO UPDATE SET ${updates}` : 'DO NOTHING';
      await c.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders}) ON CONFLICT (${whereCols.join(',')}) ${conflict}`, vals);
    }
  }

  // Postgres provider backups replace local VACUUM backups. This method intentionally refuses to fake a local file backup.
  backupTo() { throw new Error('Local file backups are unavailable for PostgreSQL. Use the database provider backup and point-in-time recovery.'); }

  async rollbackRequest() {
    if (!this.client) return;
    try { await this.client.query('ROLLBACK'); } finally { this.active = false; this.client.release(); this.client = null; }
  }
}
