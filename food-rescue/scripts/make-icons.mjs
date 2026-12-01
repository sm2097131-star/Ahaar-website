// Draws the app icons (the same bowl-and-steam logo as the page) into icons/*.png. No image libraries: it rasterises the shapes
// itself with 3x3 supersampling and writes PNGs with node:zlib.   node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../server/config.js';

const GREEN = [30, 122, 76];
const WHITE = [255, 255, 255];
const SAFFRON = [232, 145, 45];

// the steam curve from the logo (a cubic bezier pair in a 32 x 32 box), sampled into points
const steam = [];
const bez = (p0, p1, p2, p3, t) => [0, 1].map((i) => (1 - t) ** 3 * p0[i] + 3 * (1 - t) ** 2 * t * p1[i] + 3 * (1 - t) * t * t * p2[i] + t ** 3 * p3[i]);
for (let i = 0; i <= 40; i++) steam.push(bez([10, 14], [11, 11], [13, 10], [16, 10], i / 40));
for (let i = 1; i <= 40; i++) steam.push(bez([16, 10], [19, 10], [21, 11], [22, 14], i / 40));
const distSeg = (px, py, a, b) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
};
const nearSteam = (x, y) => { for (let i = 1; i < steam.length; i++) if (distSeg(x, y, steam[i - 1], steam[i]) <= 0.8) return true; return false; };

// colour at a point of the 32 x 32 logo space, or null for transparent
function pixel(x, y, maskable) {
  if (!maskable && Math.hypot(x - 16, y - 16) > 15) return null;
  if (Math.hypot(x - 16, y - 8) <= 1.6) return SAFFRON;
  if (nearSteam(x, y)) return WHITE;
  if (y >= 17 && Math.hypot(x - 16, y - 17) <= 8) return WHITE;
  return GREEN;
}

function png(size, maskable) {
  const scale = maskable ? 0.64 : 1; // maskable icons keep the artwork inside the safe zone
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
        const u = ((px + (sx + 0.5) / 3) / size - 0.5) / scale * 32 + 16;
        const v = ((py + (sy + 0.5) / 3) / size - 0.5) / scale * 32 + 16;
        const inside = u >= 0 && u < 32 && v >= 0 && v < 32;
        const c = inside ? pixel(u, v, false) : maskable ? GREEN : null;
        if (c) { r += c[0]; g += c[1]; b += c[2]; a += 1; }
      }
      const o = py * (size * 4 + 1) + 1 + px * 4;
      if (a) { raw[o] = Math.round(r / a); raw[o + 1] = Math.round(g / a); raw[o + 2] = Math.round(b / a); raw[o + 3] = Math.round((a / 9) * 255); }
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const dir = join(ROOT, 'icons');
mkdirSync(dir, { recursive: true });
for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['icon-maskable-512.png', 512, true], ['apple-touch-icon.png', 180, true]]) {
  writeFileSync(join(dir, name), png(size, maskable));
  console.log('wrote icons/' + name);
}
