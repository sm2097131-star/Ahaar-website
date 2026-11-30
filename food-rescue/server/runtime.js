// The authoritative engine state. One Node process owns it: every API call and every clock tick mutates it
// synchronously on the event loop, so there are no races. It is saved to SQLite and reloaded on restart.
import { createHash } from 'node:crypto';
import { createSeed, createEmptyState } from '../js/seed.js';
import { step, humanSeen } from '../js/sim.js';
import { verifyChain } from '../js/engine/audit.js';
import { MIN } from '../js/util.js';

// Same SHA-256 the browser computes in JS, but native. Output is identical (checked by tests).
globalThis.__AHAAR_SHA256 = (msg) => createHash('sha256').update(msg, 'utf8').digest('hex');

export class Runtime {
  constructor({ store, mode, log = console }) {
    this.store = store;
    this.mode = mode;
    this.log = log;
    this.state = null;
    this.rev = 1;
    this.dirty = false;
    this.lastSaveAt = 0;
    this.lastTickAt = Date.now();
    this.fp = '';
    this.mirrored = 0;
    this.chainCache = { key: '', value: null };
  }

  init() {
    const row = this.store.loadState();
    if (row) {
      const s = JSON.parse(row.json);
      if (s?.meta?.version === 1 && (s.meta.mode || 'demo') === this.mode) {
        this.state = s;
        this.rev = row.rev + 1;
        this.mirrored = this.store.auditCount();
        this.healAudit();
        this.log.info?.(`[state] restored: ${Object.keys(s.listings).length} listings, ${s.audit.length} audit entries`);
        return;
      }
      this.log.warn?.('[state] stored snapshot does not match this mode/version: starting fresh');
      this.store.clearState();
    }
    this.state = this.mode === 'live' ? createEmptyState(Date.now()) : createSeed();
    this.mirrored = 0;
    this.dirty = true;
    this.persist(true);
  }

  // The audit mirror table is insert-only. If the in-memory/snapshot chain no longer matches it (a crash while the tamper demo
  // was active, or a damaged snapshot), restore the mirrored entries: they are the record of truth.
  healAudit() {
    const v = verifyChain(this.state.audit);
    if (v.ok) return;
    const rows = this.store.auditRows();
    if (!rows.length) return;
    const bySeq = new Map(rows.map((r) => [r.seq, r]));
    let fixed = 0;
    for (let i = 0; i < this.state.audit.length; i++) {
      const row = bySeq.get(this.state.audit[i].seq);
      if (row && JSON.stringify(this.state.audit[i]) !== row.json) {
        this.state.audit[i] = JSON.parse(row.json);
        fixed++;
      }
    }
    delete this.state.env.tamper;
    this.chainCache = { key: '', value: null };
    this.log.warn?.(`[audit] chain was broken; restored ${fixed} entr${fixed === 1 ? 'y' : 'ies'} from the append-only mirror`);
  }

  bump() {
    this.rev += 1;
    this.dirty = true;
    this.mirror();
  }

  // Copy new audit entries into the insert-only table right away (not on the 5 s save timer), so an entry is
  // on a second medium before anything can edit it in memory. Edits to old entries never reach the table.
  mirror() {
    const n = this.state.audit.length;
    if (n <= this.mirrored) return;
    try {
      this.mirrored += this.store.mirrorAudit(this.state.audit, this.mirrored);
    } catch (e) {
      this.log.error?.('[audit] mirror failed:', e);
    }
  }

  // Cached full-chain verification (re-run only when the log changes or the tamper demo is toggled).
  chain() {
    const a = this.state.audit;
    const key = `${a.length}:${a.length ? a[a.length - 1].hash : ''}:${this.state.env.tamper ? 't' : ''}`;
    if (this.chainCache.key !== key) this.chainCache = { key, value: verifyChain(a) };
    return this.chainCache.value;
  }
  invalidateChain() { this.chainCache = { key: '', value: null }; }

  fingerprint() {
    const s = this.state;
    let moved = 0;
    for (const c of Object.values(s.couriers)) if (c.currentAssignmentId) moved += c.loc.lat * 1e5 + c.loc.lng * 1e5;
    return `${s.audit.length}|${s.notices.length}|${Object.keys(s.assignments).length}|${s.tickets.length}|${Math.round(moved)}`;
  }

  tick() {
    const s = this.state;
    const wall = Date.now();
    const dtReal = Math.min(Math.max(wall - this.lastTickAt, 0), 5000);
    this.lastTickAt = wall;
    if (this.mode === 'live') {
      // real clock: the engine's "now" is wall time. After a long outage, jump most of the gap instead of replaying it second by second.
      if (wall - s.clock.now > 10 * MIN) s.clock.now = wall - 10 * MIN;
      if (wall > s.clock.now) step(s, wall - s.clock.now);
      s.clock.speed = 1;
      s.clock.running = true;
    } else if (s.clock.running) {
      step(s, dtReal * s.clock.speed);
      this.dirty = true;
    }
    const fp = this.fingerprint();
    if (fp !== this.fp) {
      this.fp = fp;
      this.rev += 1;
      this.dirty = true;
    }
    this.mirror();
    if (this.dirty && wall - this.lastSaveAt >= 5000) this.persist();
  }

  // Advance the simulated clock by hand (demo only). Always bumps the revision.
  stepBy(simMs) {
    step(this.state, simMs);
    this.bump();
  }

  persist(force = false) {
    if (!force && !this.dirty) return;
    try {
      this.mirror(); // before the snapshot, so the mirror is never behind it
      this.store.saveState(JSON.stringify(this.state), this.rev);
      this.dirty = false;
      this.lastSaveAt = Date.now();
    } catch (e) {
      this.log.error?.('[state] save failed:', e);
    }
  }

  // Replace the world with a fresh demo seed but keep self-registered accounts (so their logins keep working).
  resetDemo() {
    const old = this.state;
    const fresh = createSeed();
    for (const kind of ['donors', 'hubs', 'couriers']) {
      for (const [id, e] of Object.entries(old[kind])) {
        if (fresh[kind][id] || e.virtual) continue;
        if (kind === 'couriers') Object.assign(e, { currentAssignmentId: null, status: 'offline' });
        if (kind === 'hubs') e.capacity.used = 0;
        fresh[kind][id] = e;
      }
    }
    fresh.meta.seq = Math.max(fresh.meta.seq, old.meta.seq);
    this.state = fresh;
    for (const k of Object.keys(humanSeen)) delete humanSeen[k];
    this.invalidateChain();
    this.store.clearState();
    this.mirrored = 0;
    this.bump();
    this.persist(true);
  }
}
