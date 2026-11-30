// Thin fetch wrapper for the server API. Never throws: a dropped connection comes back as { ok:false, status:0, error:{code:'NETWORK'} }.
// If the site is hosted as plain static files (no /api), detectBackend() switches to the in-browser backend instead.
export const NETWORK_ERROR = { code: 'NETWORK', message: 'No connection to the server. Check your network; your work is kept on this device.' };

let local = null;

// 'server' when /api answers, 'local' when the host responds but has no API (static hosting).
// A network failure is NOT treated as "no API": a sleeping or restarting server must not silently become a private demo.
export async function detectBackend() {
  try {
    const res = await fetch('/api/health', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON: a static host's 404 page */ }
    if (json?.ok) return 'server';
  } catch {
    return 'server'; // unreachable: the screens will say so
  }
  local = await import('./local-backend.js');
  await local.initLocal();
  return 'local';
}
export const isLocalBackend = () => !!local;

export async function api(method, path, body) {
  if (local) return local.handle(method, path, method === 'GET' ? undefined : body);
  try {
    const res = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON body (proxy error page) */ }
    if (!json) return { ok: false, status: res.status, error: { code: 'BAD_RESPONSE', message: `Unexpected response from the server (${res.status}).` } };
    json.status ??= res.status;
    return json;
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR };
  }
}
