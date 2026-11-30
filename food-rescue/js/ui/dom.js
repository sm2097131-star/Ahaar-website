// Tiny UI plumbing: action registry (event delegation), toasts, QR rendering.
import { str } from '../util.js';

export const actions = {};
export const registerActions = (o) => Object.assign(actions, o);

export function mount(el, tpl) {
  el.innerHTML = str(tpl);
}

export function toast(msg, kind = 'info') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.classList.add('out'), kind === 'bad' ? 6500 : 3800);
  setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 4200);
}

// Render a QR code as inline SVG using the vendored qrcode-generator (no network needed)
export function qrSvg(text, px = 168) {
  if (!window.qrcode) return `<div class="qr-fallback">${text}</div>`;
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 2},${r + 2}h1v1h-1z`;
  return `<svg class="qr" width="${px}" height="${px}" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
}

export function formData(form) {
  const out = {};
  for (const [k, v] of new FormData(form).entries()) out[k] = v;
  for (const el of form.querySelectorAll('input[type=checkbox]')) out[el.name] = el.checked;
  return out;
}
