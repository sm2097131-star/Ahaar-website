// One-time, additive migration. Source SQLite stays untouched; target must be empty.
import { DatabaseSync } from 'node:sqlite';
import { resolve, join } from 'node:path';
import { Pool } from 'pg';
import { config } from '../server/config.js';
import { PgStore } from '../server/pg-store.js';

const source = resolve(process.argv[2] || process.env.AHAAR_DB_FILE || join(config.dataDir, `ahaar-${config.mode}.db`));
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the target PostgreSQL connection string.');
const sqlite = new DatabaseSync(source, { readOnly: true });
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 8000 });
const target = new PgStore(pool);

try {
  const data = {
    users: sqlite.prepare('SELECT * FROM users ORDER BY id').all(),
    sessions: sqlite.prepare('SELECT * FROM sessions').all(),
    state: sqlite.prepare('SELECT json, rev, saved_at FROM state_snapshots WHERE id = 1').get() || null,
    audit: sqlite.prepare('SELECT seq, hash, json FROM audit_log ORDER BY seq').all(),
    meta: sqlite.prepare('SELECT key, value FROM app_meta').all(),
    anchors: sqlite.prepare('SELECT * FROM anchors ORDER BY id').all(),
    idempotency: sqlite.prepare('SELECT * FROM idempotency').all(),
    photos: sqlite.prepare('SELECT * FROM photos').all(),
  };
  const expectedMode = process.env.AHAAR_MODE || config.mode;
  if (data.state && JSON.parse(data.state.json)?.meta?.mode !== expectedMode) {
    throw new Error(`Source state is not in ${expectedMode} mode. Source was left unchanged.`);
  }
  await target.beginRequest();
  if (target.countUsers() || target.sessions.size || target.loadState() || target.auditCount() || target.countPhotos() || target.meta.size || target.anchors.size || target.idempotency.size || target.rateLimits.size) {
    throw new Error('Target PostgreSQL already has Ahaar data. Migration stopped without overwriting it.');
  }
  target.users = new Map(data.users.map((r) => [Number(r.id), {
    ...r, id: Number(r.id), totp_secret: r.totp_secret ?? null,
    totp_enabled: Number(r.totp_enabled ?? 0), totp_step: Number(r.totp_step ?? 0),
  }]));
  target.nextUserId = Math.max(0, ...target.users.keys()) + 1;
  target.sessions = new Map(data.sessions.map((r) => [r.token_hash, { ...r, user_id: Number(r.user_id) }]));
  target.snapshot = data.state || null;
  target.audit = new Map(data.audit.map((r) => [Number(r.seq), { ...r, seq: Number(r.seq) }]));
  target.meta = new Map(data.meta.map((r) => [r.key, r.value]));
  target.anchors = new Map(data.anchors.map((r) => [Number(r.id), { ...r, id: Number(r.id), at: Number(r.at), seq: Number(r.seq), delivered: Number(r.delivered) }]));
  target.nextAnchorId = Math.max(0, ...target.anchors.keys()) + 1;
  target.idempotency = new Map(data.idempotency.map((r) => [`${r.user_id}:${r.key}`, { ...r, user_id: Number(r.user_id), status: Number(r.status), created_at: Number(r.created_at) }]));
  target.photos = new Map(data.photos.map((r) => [r.id, { ...r, user_id: Number(r.user_id), size: Number(r.size), created_at: Number(r.created_at), bytes: Buffer.from(r.bytes) }]));
  await target.commitRequest();
  console.log(JSON.stringify({ source, users: data.users.length, sessions: data.sessions.length, auditEntries: data.audit.length, photos: data.photos.length, stateRevision: data.state?.rev ?? null }, null, 2));
} catch (e) {
  await target.rollbackRequest();
  throw e;
} finally {
  sqlite.close();
  await pool.end();
}
