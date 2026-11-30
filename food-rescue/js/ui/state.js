// UI-only state (which persona/tab is open, form drafts). Separate from the domain state.
const KEY = 'ahaar.ui.v2';

export const ui = {
  persona: 'home',
  donorId: 'don_banquet',
  courierId: 'cou_arjun',
  hubId: 'hub_shanti',
  tab: { donor: 'listings', courier: 'jobs', hub: 'inbound', ops: 'live' },
  listingId: null,
  opsListingId: null,
  draft: { listing: null, t2: null },
  auditFilter: '',
  dockOpen: null,
  theme: null,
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
