// State container: holds the single JSON state, persists it to localStorage, notifies the UI.
import { createSeed } from './seed.js';
import { request } from './api.js';
import { step } from './sim.js';

const KEY = 'ahaar.proto.v2';
let state = load() || createSeed();
const subs = new Set();
let saveTimer = null;

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return s?.meta?.version === 1 ? s : null;
  } catch {
    return null;
  }
}

function persistSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      try {
        for (const p of Object.values(state.photos)) p.thumb = null; // free space and retry
        localStorage.setItem(KEY, JSON.stringify(state));
      } catch { /* storage unavailable: the prototype still works in memory */ }
    }
  }, 400);
}

export const getState = () => state;
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }
const emit = (kind) => subs.forEach((f) => f(kind));

// kind: 'data' re-renders the view; 'tick' only refreshes live widgets
export function mutate(fn, kind = 'data') {
  fn(state);
  persistSoon();
  emit(kind);
}

// read-only call: no persistence, no re-render (use for GETs and dry-run previews)
export const read = (ctx, spec, body) => request(state, ctx, spec, body, state.clock.now);

export function call(ctx, spec, body) {
  const res = request(state, ctx, spec, body, state.clock.now);
  persistSoon();
  emit('data');
  return res;
}

let lastRev = '';
export function advance(realDtMs) {
  if (!state.clock.running) return;
  const before = state.audit.length + ':' + Object.keys(state.assignments).length + ':' + state.notices.length;
  step(state, realDtMs * state.clock.speed);
  persistSoon();
  const after = state.audit.length + ':' + Object.keys(state.assignments).length + ':' + state.notices.length;
  emit(before !== after || after !== lastRev ? 'data' : 'tick');
  lastRev = after;
}

export const refresh = () => emit('data');

export function stepBy(simMs) {
  step(state, simMs);
  persistSoon();
  emit('data');
}

export function resetAll() {
  state = createSeed();
  persistSoon();
  emit('data');
}

export const result = (r) => (r.error ? { ok: false, ...r.error, status: r.status } : { ok: true, data: r.data });
