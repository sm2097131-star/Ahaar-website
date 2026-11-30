// UI-only state (which page/tab is open, form drafts, the courier's offline outbox). Separate from the server's domain state.
const KEY = 'ahaar.ui.v3';

export const ui = {
  persona: 'home',
  donorId: null,
  courierId: null,
  hubId: null,
  tab: { donor: 'listings', courier: 'jobs', hub: 'inbound', ops: 'live' },
  listingId: null,
  opsListingId: null,
  draft: { listing: null, t2: null },
  auditFilter: '',
  dockOpen: null,
  theme: null,
  // courier phone: steps captured while offline wait here until they can be synced, in order (survives a page reload)
  outbox: {},
  simOffline: false, // demo "Network down" switch (a real dropped connection is detected separately)
  useGps: false,
  demoAs: {}, // last demo account used per role
};

try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (saved) Object.assign(ui, saved, { draft: { listing: null, t2: null } });
} catch { /* ignore */ }

export function saveUi() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...ui, draft: undefined }));
  } catch { /* ignore */ }
}

export function setPath(obj, path, val) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
  o[parts.at(-1)] = val;
}
export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

export const ctxFor = (role) => ({ role, id: role === 'donor' ? ui.donorId : role === 'courier' ? ui.courierId : role === 'hub' ? ui.hubId : 'ops' });
