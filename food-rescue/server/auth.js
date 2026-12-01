// Passwords (scrypt), session tokens, cookies and a small in-memory rate limiter.
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
// Cost is stored inside every hash, so raising it never locks anyone out: older hashes still verify and are re-hashed at the next sign-in.
// 2^15 (32 MiB) is the middle of what OWASP lists for scrypt; AHAAR_SCRYPT_N lets a small host trade strength for speed.
const N = 2 ** Math.min(20, Math.max(14, Math.round(Math.log2(Number(process.env.AHAAR_SCRYPT_N) || 2 ** 15)))); // always a power of two, 2^14..2^20
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAX_N = 2 ** 20;
const memFor = (n, r) => 128 * n * r * 2; // scrypt needs 128*N*r bytes; allow headroom

export const sha256hex = (s) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const randomSecret = () => randomBytes(16).toString('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: memFor(N, R) });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const [cn, cr, cp] = [Number(n), Number(r), Number(p)];
  if (!Number.isInteger(cn) || cn < 2 || cn > MAX_N || (cn & (cn - 1)) !== 0 || !(cr >= 1 && cr <= 32) || !(cp >= 1 && cp <= 16)) return false; // a damaged or hostile stored hash must not make the server allocate gigabytes
  const expected = Buffer.from(hash, 'base64');
  const key = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, { N: cn, r: cr, p: cp, maxmem: memFor(cn, cr) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

// True when a stored hash was made with weaker settings than the current ones (re-hash after a successful sign-in).
export function needsRehash(stored) {
  const [alg, n, r, p] = String(stored).split('$');
  return alg !== 'scrypt' || Number(n) < N || Number(r) < R || Number(p) < P;
}
export const scryptCost = () => ({ N, r: R, p: P });

let dummy;
// Run a real hash comparison even when the email is unknown, so response time does not reveal which emails exist.
export async function burnTime(password) {
  dummy ||= await hashPassword('not-a-real-password');
  await verifyPassword(password, dummy);
}

export { checkPassword } from '../js/passwords.js';

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
export function normEmail(e) {
  const v = String(e ?? '').trim().toLowerCase();
  return v.length <= 254 && EMAIL.test(v) && v.includes('.', v.indexOf('@')) ? v : null;
}

// ----- cookies -----
export const COOKIE = 'ahaar_sid';
export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    let v;
    try { v = decodeURIComponent(raw); } catch { v = raw; } // a malformed escape in some cookie must not break the request
    out[part.slice(0, i).trim()] = v;
  }
  return out;
}
export function sessionCookie(token, maxAgeSec, secure) {
  return `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}
export const clearCookie = (secure) => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;

// ----- rate limiting (fixed window, per key) -----
export class RateLimiter {
  constructor() { this.hits = new Map(); }
  // true = allowed
  take(key, max, windowMs) {
    const now = Date.now();
    let h = this.hits.get(key);
    if (!h || now > h.resetAt) { h = { n: 0, resetAt: now + windowMs }; this.hits.set(key, h); }
    h.n += 1;
    if (this.hits.size > 5000) this.sweep(now);
    return h.n <= max;
  }
  retryAfterSec(key) {
    const h = this.hits.get(key);
    return h ? Math.max(1, Math.ceil((h.resetAt - Date.now()) / 1000)) : 1;
  }
  // Seconds until the longest-blocked of these keys is allowed again.
  retryAfterMax(...keys) { return Math.max(1, ...keys.map((k) => this.retryAfterSec(k))); }
  reset(key) { this.hits.delete(key); }
  sweep(now = Date.now()) { for (const [k, h] of this.hits) if (now > h.resetAt) this.hits.delete(k); }
}
