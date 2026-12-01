// SQLite persistence (Node's built-in node:sqlite, no npm dependency).
//   users / sessions   real accounts and login sessions
//   state_snapshots    the engine's JSON state (single row, replaced on each save)
//   audit_log          append-only mirror of the hash-chained safety audit log (never updated, only inserted)
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT    NOT NULL,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('donor','courier','hub','ops')),
  actor_id      TEXT    NOT NULL,
  demo          INTEGER NOT NULL DEFAULT 0,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS users_actor ON users (role, actor_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ip           TEXT,
  ua           TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS state_snapshots (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  json     TEXT    NOT NULL,
  rev      INTEGER NOT NULL,
  saved_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  seq        INTEGER PRIMARY KEY,
  ts         INTEGER NOT NULL,
  type       TEXT    NOT NULL,
  listing_id TEXT,
  hash       TEXT    NOT NULL,
  prev_hash  TEXT    NOT NULL,
  json       TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_listing ON audit_log (listing_id);

CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- outside anchors of the audit chain head: seq + hash, sent to a place the operator cannot rewrite
CREATE TABLE IF NOT EXISTS anchors (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  seq       INTEGER NOT NULL,
  hash      TEXT    NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0,
  note      TEXT
);

-- replies kept for a day so a repeated request (same Idempotency-Key) is answered, not run twice
CREATE TABLE IF NOT EXISTS idempotency (
  user_id    INTEGER NOT NULL,
  key        TEXT    NOT NULL,
  route      TEXT    NOT NULL,
  status     INTEGER NOT NULL,
  body       TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- evidence photos taken with the in-app camera (the engine keeps only the id and hash)
CREATE TABLE IF NOT EXISTS photos (
  id         TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  kind       TEXT    NOT NULL,
  mime       TEXT    NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  bytes      BLOB    NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_created ON photos (created_at);
`;

export class Store {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    // two-step sign-in columns on databases made before they existed
    const cols = this.db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    for (const [name, def] of [['totp_secret', 'TEXT'], ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['totp_step', 'INTEGER NOT NULL DEFAULT 0']]) {
      if (!cols.includes(name)) this.db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`);
    }
    this.q = {};
  }

  stmt(sql) {
    return (this.q[sql] ||= this.db.prepare(sql));
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ----- engine state -----
  loadState() {
    return this.stmt('SELECT json, rev FROM state_snapshots WHERE id = 1').get() || null;
  }
  saveState(json, rev) {
    this.stmt('INSERT INTO state_snapshots (id, json, rev, saved_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, rev = excluded.rev, saved_at = excluded.saved_at').run(json, rev, Date.now());
  }
  clearState() {
    this.stmt('DELETE FROM state_snapshots').run();
    this.stmt('DELETE FROM audit_log').run();
    this.stmt('DELETE FROM photos').run();
  }

  // ----- evidence photos -----
  addPhoto({ id, userId, kind, mime, bytes, sha256 }) {
    this.stmt('INSERT INTO photos (id, user_id, kind, mime, size, sha256, created_at, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, userId, kind, mime, bytes.length, sha256, Date.now(), bytes);
  }
  photoMeta(id) {
    return this.stmt('SELECT id, user_id, kind, mime, size, sha256, created_at FROM photos WHERE id = ?').get(id) || null;
  }
  photoBytes(id) {
    return this.stmt('SELECT bytes FROM photos WHERE id = ?').get(id)?.bytes || null;
  }
  countPhotos() {
    return this.stmt('SELECT COUNT(*) AS n FROM photos').get().n;
  }
  purgePhotos(olderThanMs) {
    return Number(this.stmt('DELETE FROM photos WHERE created_at < ?').run(olderThanMs).changes);
  }

  // ----- append-only audit mirror -----
  auditCount() {
    return this.stmt('SELECT COUNT(*) AS n FROM audit_log').get().n;
  }
  mirrorAudit(entries, fromIndex) {
    if (fromIndex >= entries.length) return 0;
    const ins = this.stmt('INSERT OR IGNORE INTO audit_log (seq, ts, type, listing_id, hash, prev_hash, json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    this.tx(() => {
      for (let i = fromIndex; i < entries.length; i++) {
        const e = entries[i];
        ins.run(e.seq, e.ts, e.type, e.listingId ?? null, e.hash, e.prevHash, JSON.stringify(e));
      }
    });
    return entries.length - fromIndex;
  }
  auditRows() {
    return this.stmt('SELECT seq, hash, json FROM audit_log ORDER BY seq').all();
  }

  // ----- small key/value settings (the server's own key lives here when none is configured) -----
  getMeta(key) {
    return this.stmt('SELECT value FROM app_meta WHERE key = ?').get(key)?.value ?? null;
  }
  setMeta(key, value) {
    this.stmt('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  }

  // ----- audit anchors -----
  addAnchor({ at, seq, hash }) {
    return Number(this.stmt('INSERT INTO anchors (at, seq, hash) VALUES (?, ?, ?)').run(at, seq, hash).lastInsertRowid);
  }
  markAnchor(id, delivered, note) {
    this.stmt('UPDATE anchors SET delivered = ?, note = ? WHERE id = ?').run(delivered ? 1 : 0, note ?? null, id);
  }
  lastAnchor() {
    return this.stmt('SELECT * FROM anchors ORDER BY id DESC LIMIT 1').get() || null;
  }
  listAnchors(limit = 50) {
    return this.stmt('SELECT * FROM anchors ORDER BY id DESC LIMIT ?').all(limit);
  }

  // ----- idempotency -----
  getIdem(userId, key) {
    return this.stmt('SELECT route, status, body FROM idempotency WHERE user_id = ? AND key = ?').get(userId, key) || null;
  }
  putIdem(userId, key, route, status, body) {
    this.stmt('INSERT OR IGNORE INTO idempotency (user_id, key, route, status, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(userId, key, route, status, body, Date.now());
  }
  purgeIdem(olderThanMs) {
    return Number(this.stmt('DELETE FROM idempotency WHERE created_at < ?').run(olderThanMs).changes);
  }

  // ----- two-step sign-in -----
  setTotpPending(userId, sealed) {
    this.stmt('UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_step = 0 WHERE id = ?').run(sealed, userId);
  }
  enableTotp(userId, step) {
    this.stmt('UPDATE users SET totp_enabled = 1, totp_step = ? WHERE id = ?').run(step, userId);
  }
  markTotpStep(userId, step) {
    this.stmt('UPDATE users SET totp_step = ? WHERE id = ?').run(step, userId);
  }
  clearTotp(userId) {
    this.stmt('UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_step = 0 WHERE id = ?').run(userId);
    this.stmt('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  // ----- users -----
  userById(id) {
    return this.stmt('SELECT * FROM users WHERE id = ?').get(id) || null;
  }
  userByEmail(email) {
    return this.stmt('SELECT * FROM users WHERE email = ?').get(email) || null;
  }
  userByActor(role, actorId) {
    return this.stmt('SELECT * FROM users WHERE role = ? AND actor_id = ?').get(role, actorId) || null;
  }
  countUsers(role) {
    return role ? this.stmt('SELECT COUNT(*) AS n FROM users WHERE role = ?').get(role).n : this.stmt('SELECT COUNT(*) AS n FROM users').get().n;
  }
  createUser({ email, name, passwordHash, role, actorId, demo = 0 }) {
    const r = this.stmt('INSERT INTO users (email, name, password_hash, role, actor_id, demo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(email, name, passwordHash, role, actorId, demo ? 1 : 0, Date.now());
    return this.userById(Number(r.lastInsertRowid));
  }
  listUsers() {
    return this.stmt('SELECT id, email, name, role, actor_id, demo, disabled, totp_enabled, created_at, last_login_at FROM users ORDER BY id').all();
  }
  demoUsers() {
    return this.stmt('SELECT id, email, name, role, actor_id FROM users WHERE demo = 1 AND disabled = 0 ORDER BY id').all();
  }
  setDisabled(id, disabled) {
    this.stmt('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
    if (disabled) this.stmt('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  setPassword(id, hash) {
    this.stmt('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
  }
  touchLogin(id) {
    this.stmt('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), id);
  }
  deleteNonDemoUsers() {
    this.stmt('DELETE FROM users WHERE demo = 0 AND role <> ?').run('ops');
  }

  // ----- sessions -----
  // At most `keep` live sessions per person: signing in on an 11th device quietly retires the oldest one.
  createSession(tokenHash, userId, ttlMs, ip, ua, keep = 10) {
    const now = Date.now();
    this.stmt('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?)').run(tokenHash, userId, now, now + ttlMs, now, ip ?? null, (ua ?? '').slice(0, 200));
    this.stmt('DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)').run(userId, userId, keep);
  }
  countSessions() {
    return this.stmt('SELECT COUNT(*) AS n FROM sessions WHERE expires_at >= ?').get(Date.now()).n;
  }
  sessionByHash(tokenHash) {
    return this.stmt('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash) || null;
  }
  slideSession(tokenHash, expiresAt) {
    this.stmt('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(Date.now(), expiresAt, tokenHash);
  }
  deleteSession(tokenHash) {
    this.stmt('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }
  deleteUserSessions(userId, exceptHash = null) {
    this.stmt('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?').run(userId, exceptHash);
  }
  purgeExpiredSessions() {
    this.stmt('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  }

  // Cheap liveness probe for the health endpoint.
  ping() {
    return this.stmt('SELECT 1 AS ok').get().ok === 1;
  }

  // Consistent copy of the whole database (users, sessions, state, audit mirror) into `dir`, newest `keep` files retained.
  // VACUUM INTO writes a single self-contained file, so there is no -wal/-shm to remember when restoring.
  backupTo(dir, { prefix = 'ahaar', keep = 24, label = '' } = {}) {
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(dir, `${prefix}-${stamp}${label ? '-' + label.replace(/[^\w-]/g, '') : ''}.db`);
    this.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const mine = readdirSync(dir).filter((f) => f.startsWith(prefix + '-') && f.endsWith('.db')).sort();
    for (const old of mine.slice(0, Math.max(0, mine.length - keep))) rmSync(join(dir, old), { force: true });
    return { file, bytes: statSync(file).size, kept: Math.min(mine.length, keep) };
  }

  close() {
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    this.db.close();
  }
}
