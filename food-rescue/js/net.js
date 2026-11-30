// Thin fetch wrapper for the server API. Never throws: a dropped connection comes back as { ok:false, status:0, error:{code:'NETWORK'} }.
export const NETWORK_ERROR = { code: 'NETWORK', message: 'No connection to the server. Check your network; your work is kept on this device.' };

export async function api(method, path, body) {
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
