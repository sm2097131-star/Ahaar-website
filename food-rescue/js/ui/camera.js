// Real camera capture for live mode. Opens the phone's rear camera, takes one frame, sends it to the server, and returns the
// server's record of it (id, time, SHA-256). The photo never touches a file picker, so an old gallery image cannot be used,
// and the server, not the phone's clock, decides when it was taken.
import { api } from '../net.js';

const MAX_W = 960;

function overlay(html) {
  const el = document.createElement('div');
  el.className = 'camera';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

export function cameraAvailable() {
  return !!navigator.mediaDevices?.getUserMedia;
}

// Resolves with { id, capturedAt, sha256, thumb } or rejects with an Error whose message can be shown to the person.
export function takePhoto(kind, hint = '') {
  return new Promise((resolve, reject) => {
    if (!cameraAvailable()) return reject(new Error('This page cannot use the camera. Open the site over https (or on localhost) and try again.'));
    const ui = overlay(`<div class="camera-box"><video playsinline muted autoplay></video>
      <p class="camera-hint">${hint}</p>
      <div class="row"><button type="button" class="btn primary" data-shot disabled>Take photo</button><button type="button" class="btn" data-cancel>Cancel</button></div>
      <p class="camera-msg" role="status"></p></div>`);
    const video = ui.querySelector('video');
    const shot = ui.querySelector('[data-shot]');
    const msg = ui.querySelector('.camera-msg');
    let stream = null;
    const close = () => { stream?.getTracks().forEach((t) => t.stop()); ui.remove(); };
    ui.querySelector('[data-cancel]').onclick = () => { close(); reject(new Error('Photo cancelled.')); };
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false }).then((s) => {
      stream = s;
      video.srcObject = s;
      video.onloadedmetadata = () => { shot.disabled = false; };
    }).catch((e) => {
      close();
      reject(new Error(e?.name === 'NotAllowedError' ? 'Allow camera access in your browser to take the photo.' : 'Could not open the camera: ' + (e?.message || e)));
    });
    shot.onclick = async () => {
      shot.disabled = true;
      msg.textContent = 'Uploading…';
      const scale = Math.min(1, MAX_W / (video.videoWidth || MAX_W));
      const c = document.createElement('canvas');
      c.width = Math.round((video.videoWidth || MAX_W) * scale);
      c.height = Math.round((video.videoHeight || 540) * scale);
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', 0.72);
      const t = document.createElement('canvas');
      t.width = 160;
      t.height = Math.round(160 * (c.height / c.width));
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      const thumb = t.toDataURL('image/jpeg', 0.6);
      const r = await api('POST', '/photos', { kind, data });
      if (!r.ok) {
        msg.textContent = r.error?.code === 'NETWORK' ? 'No connection. The photo is uploaded as it is taken, so you need a connection for this step.' : r.error?.message || 'Upload failed.';
        shot.disabled = false;
        return;
      }
      close();
      resolve({ id: r.id, capturedAt: r.capturedAt, sha256: r.sha256, thumb });
    };
  });
}

// Show a stored photo to ops (or to the person who took it).
export async function viewPhoto(id) {
  const r = await api('GET', '/photos/' + encodeURIComponent(id));
  if (!r.ok) throw new Error(r.error?.message || 'Could not load the photo.');
  const el = overlay(`<div class="camera-box"><img alt="Evidence photo" src="${r.data}">
    <p class="camera-hint">${r.kind === 'thermometer' ? 'Thermometer and container' : 'Sealed containers at the hub'} · ${new Date(r.capturedAt).toLocaleString('en-IN')}<br><span class="mono">SHA-256 ${r.sha256.slice(0, 16)}…</span></p>
    <div class="row"><button type="button" class="btn" data-close>Close</button></div></div>`);
  el.querySelector('[data-close]').onclick = () => el.remove();
}
