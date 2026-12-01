// Account page: who you are signed in as, and change your password.
import { html } from '../util.js';
import { registerActions, toast } from '../ui/dom.js';
import { ui } from '../ui/state.js';
import { getMe, getConfig, changePassword, refresh, totpSetup, totpEnable, totpDisable, setMeTotp } from '../store.js';
import { qrSvg } from '../ui/dom.js';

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
    ${me.role === 'ops' && !me.demo && !getConfig()?.local ? twofa(me) : ''}
    <p class="small muted"><a href="#privacy">Privacy</a> · <a href="#terms">Terms</a></p>
  </div>`;
}
export const onInput = () => {};

// Two-step sign-in for ops: a code from an authenticator app is asked for after the password.
function twofa(me) {
  const t = (ui.draft.totp ||= {});
  const required = getConfig()?.ops2fa;
  if (me.totp) {
    return html`<section class="card"><h3>Two-step sign-in</h3><p>It is <strong>on</strong>. Signing in asks for a code from your authenticator app.</p>
      <details class="fold"><summary>Turn it off or move to a new phone</summary>
        <p class="small muted">${required ? 'Ops changes are blocked until you turn it on again.' : ''} Enter your password and a current code.</p>
        <div class="field"><label for="t-p">Password</label><input id="t-p" type="password" data-bind="totp.password" value="${t.password || ''}" autocomplete="current-password"></div>
        <div class="field"><label for="t-c">Code</label><input id="t-c" type="text" inputmode="numeric" maxlength="8" data-bind="totp.code" value="${t.code || ''}" autocomplete="one-time-code"></div>
        <div id="terr"></div><button class="btn danger" data-act="totp.disable">Turn off</button></details></section>`;
  }
  return html`<section class="card"><h3>Two-step sign-in</h3>
    ${required ? html`<div class="banner warn">Required: until it is on, ops cannot change anything on this site.</div>` : ''}
    ${t.secret ? html`<p>1. In an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…) scan this code, or type the key.</p>
      <div style="text-align:center">${{ __raw: qrSvg(t.uri, 190) }}<div class="mono" style="word-break:break-all;margin-top:6px">${t.secret}</div></div>
      <p>2. Enter the 6-digit code the app shows.</p>
      <div class="field"><label for="t-c">Code</label><input id="t-c" type="text" inputmode="numeric" maxlength="8" data-bind="totp.code" value="${t.code || ''}" autocomplete="one-time-code"></div>
      <div id="terr"></div><button class="btn primary" data-act="totp.enable">Turn on</button>`
      : html`<p class="small muted">Adds a code from your phone after the password. A stolen password alone no longer opens the ops account.</p><div id="terr"></div><button class="btn primary" data-act="totp.setup">Set up</button>`}</section>`;
}
const terr = (m) => { const el = document.getElementById('terr'); if (el) el.innerHTML = m ? `<div class="banner bad" role="alert">${String(m).replace(/[<&]/g, (c) => ({ '<': '&lt;', '&': '&amp;' })[c])}</div>` : ''; };

registerActions({
  'totp.setup': async () => {
    const r = await totpSetup();
    if (!r.ok) return terr(r.error?.message || 'Could not start the set-up.');
    ui.draft.totp = { secret: r.secret, uri: r.uri };
    refresh();
  },
  'totp.enable': async () => {
    const r = await totpEnable((ui.draft.totp?.code || '').trim());
    if (!r.ok) return terr(r.error?.message || 'That code did not work.');
    ui.draft.totp = {};
    toast('Two-step sign-in is on.', 'good');
    setMeTotp(true);
  },
  'totp.disable': async () => {
    const t = ui.draft.totp || {};
    const r = await totpDisable(t.password || '', (t.code || '').trim());
    if (!r.ok) return terr(r.error?.message || 'Could not turn it off.');
    ui.draft.totp = {};
    toast('Two-step sign-in is off. You were signed out on your other devices.', 'info');
    setMeTotp(false);
  },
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
