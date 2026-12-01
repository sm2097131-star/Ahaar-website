// Account page: who you are signed in as, and change your password.
import { html } from '../util.js';
import { registerActions, toast } from '../ui/dom.js';
import { ui } from '../ui/state.js';
import { getMe, changePassword, refresh } from '../store.js';

const ROLE = { donor: 'Donor', courier: 'Courier', hub: 'Hub', ops: 'Operations' };
const dr = () => (ui.draft.account ||= { current: '', next: '' });

export function render() {
  const me = getMe();
  if (!me) return html`<div class="page"><div class="empty">Sign in to see your account.</div></div>`;
  const d = dr();
  return html`<div class="stack page">
    <div class="page-head"><h1>Your account</h1><div class="muted">${me.name} · ${ROLE[me.role]}</div></div>
    <section class="card"><dl class="kv"><dt>Name</dt><dd>${me.name}</dd><dt>Email</dt><dd>${me.email}</dd><dt>Role</dt><dd>${ROLE[me.role]}</dd></dl></section>
    <section class="card"><h3>Change password</h3>
      ${me.demo ? html`<p class="small muted">Demo accounts keep their published password.</p>` : html`<form class="stack" data-form="password" autocomplete="on">
        <div class="field"><label for="ac-c">Current password</label><input id="ac-c" type="password" data-bind="account.current" value="${d.current}" autocomplete="current-password"></div>
        <div class="field"><label for="ac-n">New password (8 or more characters)</label><input id="ac-n" type="password" data-bind="account.next" value="${d.next}" autocomplete="new-password"></div>
        <p class="small muted">Changing it signs you out on your other devices.</p>
        <div id="acerr"></div>
        <div><button class="btn primary" type="submit" data-act="account.password">Change password</button></div></form>`}</section>
    <p class="small muted"><a href="#privacy">Privacy</a> · <a href="#terms">Terms</a></p>
  </div>`;
}
export const onInput = () => {};

registerActions({
  'account.password': async (el, ev) => {
    ev.preventDefault();
    const d = dr();
    const err = document.getElementById('acerr');
    const show = (m) => { if (err) err.innerHTML = m ? `<div class="banner bad" role="alert">${String(m).replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' })[c])}</div>` : ''; };
    if (!d.current || !d.next) return show('Enter your current and your new password.');
    el.disabled = true;
    const r = await changePassword(d.current, d.next);
    el.disabled = false;
    if (!r.ok) return show(r.error?.message || 'Could not change the password.');
    ui.draft.account = { current: '', next: '' };
    toast('Password changed.', 'good');
    refresh();
  },
});
