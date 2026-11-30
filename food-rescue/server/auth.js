// Passwords (scrypt), session tokens, cookies and a small in-memory rate limiter.
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

export const sha256hex = (s) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const randomSecret = () => randomBytes(16).toString('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

let dummy;
// Run a real hash comparison even when the email is unknown, so response time does not reveal which emails exist.
export async function burnTime(password) {
  dummy ||= await hashPassword('not-a-real-password');
  await verifyPassword(password, dummy);
}

export function checkPassword(pw) {
  if (typeof pw !== 'string') return 'Password is required.';
  if (pw.length < 8) return 'Use at least 8 characters.';
  if (pw.length > 128) return 'Password is too long (128 characters max).';
  return null;
}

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
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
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
  reset(key) { this.hits.delete(key); }
  sweep(now = Date.now()) { for (const [k, h] of this.hits) if (now > h.resetAt) this.hits.delete(k); }
}
