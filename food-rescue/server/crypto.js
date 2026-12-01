// Two-step sign-in (TOTP, RFC 6238), sealing of secrets at rest (AES-256-GCM), and per-session CSRF tokens. Standard library only.
import { createHmac, createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// ---------- base32 (RFC 4648), as authenticator apps expect ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of String(text).toUpperCase().replace(/[\s=]/g, '')) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 string');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

// ---------- TOTP: HMAC-SHA1, 30 s steps, 6 digits ----------
export const TOTP_STEP_SEC = 30;
export const totpStep = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / TOTP_STEP_SEC);
export function totpAt(secretB32, step, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
// Returns the step the code belongs to, or null. A step at or before `lastStep` is refused: a code works once.
export function verifyTotp(secretB32, code, lastStep = 0, nowMs = Date.now(), window = 1) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const cur = totpStep(nowMs);
  for (let d = -window; d <= window; d++) {
    const st = cur + d;
    if (st <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(totpAt(secretB32, st)), Buffer.from(String(code)))) return st;
  }
  return null;
}
export const newTotpSecret = () => base32Encode(randomBytes(20));
export const otpauthUri = (secret, account, issuer = 'Ahaar') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SEC}`;

// ---------- sealing secrets at rest ----------
export function seal(key, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), enc.toString('base64url'), c.getAuthTag().toString('base64url')].join('.');
}
export function unseal(key, token) {
  const [v, iv, enc, tag] = String(token).split('.');
  if (v !== 'v1' || !iv || !enc || !tag) throw new Error('Unknown sealed format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}

// The server's own key: AHAAR_SECRET_KEY if set (keep it outside the database), otherwise a random one kept in the database.
// With a key in the database, a stolen database file holds everything needed to read the sealed secrets: set the variable for real use.
export function loadAppKey(store, configured) {
  if (configured) return createHash('sha256').update(String(configured)).digest();
  let hex = store.getMeta('app_key');
  if (!hex) { hex = randomBytes(32).toString('hex'); store.setMeta('app_key', hex); }
  return Buffer.from(hex, 'hex');
}

// A token the page must send back in X-CSRF-Token: it is made from the session and the server key, so another site cannot know it.
export const csrfToken = (key, sessionTokenHash) => createHmac('sha256', key).update('csrf:' + sessionTokenHash).digest('hex').slice(0, 40);
export function sameToken(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}
