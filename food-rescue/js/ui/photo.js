// Demo "camera": generates a live-capture photo (canvas) so the whole flow can be tested without a device camera.
// Also measures real uploaded images (brightness + sharpness) for the Tier 2 photo-quality gate.

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
const stamp = (ctx, w, h, label, ts) => {
  ctx.fillStyle = 'rgba(0,0,0,.55)';
  ctx.fillRect(0, h - 22, w, 22);
  ctx.fillStyle = '#fff';
  ctx.font = '11px system-ui, sans-serif';
  const t = new Date(ts + 5.5 * 3600000).toISOString().slice(11, 19);
  ctx.fillText(`${label}  ${t} IST  LIVE`, 8, h - 8);
};

export function demoThermometerPhoto(readingC, ts) {
  const w = 240;
  const h = 150;
  const c = canvas(w, h);
  const x = c.getContext('2d');
  x.fillStyle = '#d8d2c4'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#8c8f94'; x.fillRect(20, 62, 120, 64); x.fillStyle = '#6e7176'; x.fillRect(20, 62, 120, 10); // steel container
  x.fillStyle = '#1e2430'; x.fillRect(150, 28, 70, 96); // thermometer body
  x.fillStyle = '#b9d7a8'; x.fillRect(158, 40, 54, 30); // LCD
  x.fillStyle = '#1b2a14'; x.font = 'bold 18px monospace'; x.fillText(readingC != null ? readingC.toFixed(1) : '--.-', 162, 62);
  x.font = '9px monospace'; x.fillText('C', 202, 50);
  x.fillStyle = '#e8912d'; x.beginPath(); x.arc(185, 98, 9, 0, 7); x.fill();
  stamp(x, w, h, 'Thermometer + sealed container', ts);
  return { id: 'ph_' + ts + '_' + Math.floor(Math.random() * 1e5), source: 'live', capturedAt: ts, readingC, thumb: c.toDataURL('image/jpeg', 0.6) };
}

export function demoSealedPhoto(ts, subject = 'sealed containers at hub') {
  const w = 240;
  const h = 150;
  const c = canvas(w, h);
  const x = c.getContext('2d');
  x.fillStyle = '#cfd6cf'; x.fillRect(0, 0, w, h);
  for (let i = 0; i < 3; i++) {
    x.fillStyle = '#8c8f94'; x.fillRect(24 + i * 68, 50, 58, 54);
    x.fillStyle = '#6e7176'; x.fillRect(24 + i * 68, 50, 58, 9);
    x.fillStyle = '#c0392b'; x.fillRect(46 + i * 68, 74, 14, 8); // seal tag
  }
  stamp(x, w, h, subject, ts);
  return { id: 'ph_' + ts + '_' + Math.floor(Math.random() * 1e5), source: 'live', capturedAt: ts, readingC: null, thumb: c.toDataURL('image/jpeg', 0.6) };
}

export function galleryPhoto(ts) {
  return { id: 'ph_gallery_' + ts, source: 'gallery', capturedAt: ts - 3 * 24 * 3600000, readingC: 65 };
}

// Real image quality measurement (browser-only)
export async function measureFile(file) {
  const bmp = await createImageBitmap(file);
  const w = 64;
  const h = Math.max(8, Math.round((bmp.height / bmp.width) * 64));
  const c = canvas(w, h);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bmp, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) { g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += g[i]; }
  const brightness = sum / (w * h);
  let lap = 0;
  let n = 0;
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
    const v = 4 * g[yy * w + xx] - g[yy * w + xx - 1] - g[yy * w + xx + 1] - g[(yy - 1) * w + xx] - g[(yy + 1) * w + xx];
    lap += v * v; n++;
  }
  const thumbC = canvas(160, Math.round((bmp.height / bmp.width) * 160));
  thumbC.getContext('2d').drawImage(bmp, 0, 0, thumbC.width, thumbC.height);
  return { quality: { brightness, sharpness: Math.sqrt(lap / n) / 4 }, thumb: thumbC.toDataURL('image/jpeg', 0.6) };
}
