// Small HTTP helpers: JSON in/out (gzip), security headers, static files.
import { gzipSync } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { join, extname, resolve, sep } from 'node:path';

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(self), camera=(self), microphone=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export function sendJson(req, res, status, obj, headers = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  const h = { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers };
  let out = body;
  if (body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    out = gzipSync(body);
    h['Content-Encoding'] = 'gzip';
    h.Vary = 'Accept-Encoding';
  }
  h['Content-Length'] = out.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : out);
}

export async function readJson(req, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new HttpError(413, 'TOO_LARGE', 'Request body is too large.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'TOO_LARGE', 'Request body is too large.');
    chunks.push(c);
  }
  if (!size) return {};
  let v;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString('utf8'), reviveSafe);
  } catch {
    throw new HttpError(400, 'BAD_JSON', 'Request body is not valid JSON.');
  }
  if (tooDeep(v, 24)) throw new HttpError(400, 'BAD_JSON', 'Request body is nested too deeply.');
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

// Keys that could reach an object's prototype are dropped while parsing, so no engine code can be tricked by them.
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const reviveSafe = (k, v) => (RESERVED.has(k) ? undefined : v);
function tooDeep(v, limit) {
  if (v === null || typeof v !== 'object') return false;
  if (limit <= 0) return true;
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (tooDeep(x, limit - 1)) return true;
  return false;
}

// Mutations must be JSON from our own origin: together with SameSite=Lax cookies this blocks cross-site form posts.
export function checkMutationOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'BAD_ORIGIN', 'Cross-origin requests are not allowed.'); // sent by every modern browser, cannot be forged by page script
  const ct = String(req.headers['content-type'] || '');
  if (!ct.startsWith('application/json')) throw new HttpError(415, 'JSON_REQUIRED', 'Send application/json.');
  const origin = req.headers.origin;
  if (origin) {
    let host;
    try { host = new URL(origin).host; } catch { host = ''; }
    if (host !== req.headers.host) throw new HttpError(403, 'BAD_ORIGIN', 'Cross-origin requests are not allowed.');
  }
}

// ----- static files (allow-list: server code, data and package files are never served) -----
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.md', '.txt', '.webmanifest']);
const gzCache = new Map(); // file -> { tag, buf }: each text asset is compressed once per version, not once per request
const PUBLIC_DIRS = new Set(['css', 'js', 'vendor', 'docs', 'tests', 'icons']);
const ROOT_FILES = new Set(['index.html', 'manifest.webmanifest', 'sw.js', 'robots.txt']);

export async function serveStatic(req, res, root, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = ''; }
  if (rel === '/' || rel === '') rel = '/index.html';
  const parts = rel.split('/').filter(Boolean);
  const ok = parts.length > 0 && !parts.some((p) => p.startsWith('.') || p.includes('\0') || p === '..') && ((parts.length === 1 && ROOT_FILES.has(parts[0])) || PUBLIC_DIRS.has(parts[0]));
  const file = resolve(join(root, ...parts));
  if (!ok || !(file === root || file.startsWith(root + sep))) return notFound(req, res);
  let st;
  try { st = await stat(file); } catch { return notFound(req, res); }
  if (st.isDirectory()) {
    if (!rel.endsWith('/')) { res.writeHead(301, { Location: rel + '/', ...SECURITY_HEADERS }); return res.end(); }
    return serveStatic(req, res, root, rel + 'index.html');
  }
  const ext = extname(file).toLowerCase();
  const gz = COMPRESSIBLE.has(ext) && st.size > 512 && st.size < 2_000_000 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  const tag = `${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}`;
  const etag = `W/"${tag}${gz ? '-gz' : ''}"`;
  const headers = { ...SECURITY_HEADERS, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding', 'Content-Length': st.size };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...SECURITY_HEADERS, ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' }); return res.end(); }
  if (gz) {
    let e = gzCache.get(file);
    if (!e || e.tag !== tag) { e = { tag, buf: gzipSync(await readFile(file)) }; gzCache.set(file, e); }
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': e.buf.length });
    return res.end(req.method === 'HEAD' ? undefined : e.buf);
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function notFound(req, res) {
  const body = 'Not found';
  res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}
