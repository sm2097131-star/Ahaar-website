// Small shared helpers: HTML templating, time, geo, ids, hashing. No dependencies.
import { CFG } from './config.js';

// ---------- HTML templating (auto-escaping) ----------
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const raw = (s) => ({ __raw: String(s ?? '') });
export function str(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(str).join('');
  if (typeof v === 'object' && '__raw' in v) return v.__raw;
  return esc(v);
}
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) out += str(vals[i]);
  });
  return { __raw: out };
}

// ---------- time ----------
const fmtT = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: CFG.tz });
const fmtTS = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: CFG.tz });
const fmtD = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: CFG.tz });
export const fmtTime = (ts) => (ts ? fmtT.format(ts) : '-');
export const fmtTimeSec = (ts) => (ts ? fmtTS.format(ts) : '-');
export const fmtDate = (ts) => (ts ? fmtD.format(ts) : '-');
export const fmtDateTime = (ts) => (ts ? `${fmtD.format(ts)} ${fmtT.format(ts)}` : '-');
export const MIN = 60000;
export const HOUR = 3600000;
export function fmtDur(ms) {
  const neg = ms < 0;
  const a = Math.abs(ms);
  const h = Math.floor(a / HOUR);
  const m = Math.floor((a % HOUR) / MIN);
  const s = Math.floor((a % MIN) / 1000);
  const body = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return (neg ? '-' : '') + body;
}
export const minsBetween = (a, b) => (b - a) / MIN;

// ---------- geo ----------
const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
export const roadKm = (a, b) => haversineKm(a, b) * CFG.dispatch.roadFactor;
export const distM = (a, b) => haversineKm(a, b) * 1000;
export function etaMin(a, b, kmph = CFG.dispatch.defaultSpeedKmph) {
  return (roadKm(a, b) / Math.max(kmph, 5)) * 60;
}
export function moveToward(from, to, meters) {
  const d = distM(from, to);
  if (d <= meters || d === 0) return { lat: to.lat, lng: to.lng };
  const f = meters / d;
  return { lat: from.lat + (to.lat - from.lat) * f, lng: from.lng + (to.lng - from.lng) * f };
}

// ---------- ids / random ----------
export function uid(state, prefix) {
  state.meta.seq = (state.meta.seq || 0) + 1;
  return `${prefix}_${state.meta.seq.toString(36).padStart(3, '0')}`;
}
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const round1 = (v) => Math.round(v * 10) / 10;
export const clone = (o) => JSON.parse(JSON.stringify(o));
export const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + f(x), 0);

// ---------- stable JSON + SHA-256 (sync, used for the tamper-evident audit chain) ----------
export function stableStringify(v) {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
export function sha256(msg) {
  // The Node server installs a native implementation here (same output, much faster). Browsers use the code below.
  if (globalThis.__AHAAR_SHA256) return globalThis.__AHAAR_SHA256(msg);
  const bytes = new TextEncoder().encode(msg);
  const l = bytes.length;
  const padded = new Uint8Array(((l + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[l] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, (l * 8) >>> 0);
  dv.setUint32(padded.length - 8, Math.floor((l * 8) / 4294967296));
  let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h = [(h[0] + a) >>> 0, (h[1] + b) >>> 0, (h[2] + c) >>> 0, (h[3] + d) >>> 0, (h[4] + e) >>> 0, (h[5] + f) >>> 0, (h[6] + g) >>> 0, (h[7] + hh) >>> 0];
  }
  return h.map((x) => x.toString(16).padStart(8, '0')).join('');
}

// A one-time code from the platform's random source (works in the browser and in Node). Used for the donor handover code and the hub receipt code.
export function randomDigits(n = 4) {
  const b = new Uint32Array(n);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x % 10).join('');
}

// 4-digit code derived from a secret + salt. No longer used for new codes; kept so assignments created before the change still verify.
export function otp4(secret, salt) {
  return String(parseInt(sha256(`${secret}:${salt}`).slice(0, 8), 16) % 10000).padStart(4, '0');
}
// Rotating hub QR token: changes every qr.slotSec seconds; previous slot still accepted
export function hubToken(hub, now, slotOffset = 0) {
  const slot = Math.floor(now / (CFG.qr.slotSec * 1000)) - slotOffset;
  return sha256(`${hub.secret}:${slot}`).slice(0, 8).toUpperCase();
}
export const hubQrPayload = (hub, now) => `AHR1|${hub.id}|${hubToken(hub, now)}`;
