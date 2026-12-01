// Account recovery for whoever runs the server. There is no email or SMS in this system, so nobody can reset a forgotten
// password from the website, including the ops account. This tool works on the database file directly (the server may stay running).
//   node scripts/admin.mjs list                              all accounts
//   node scripts/admin.mjs reset-password <email> [password] set a new password (a random one is printed when none is given); signs the person out everywhere
//   node scripts/admin.mjs disable <email>   |   enable <email>
//   node scripts/admin.mjs reset-totp <email>                 turn two-step sign-in off for a person who lost their phone (they sign in again and set it up anew)
// Options: --live (use the live database instead of the demo one), --db <file> (an explicit database file).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../server/config.js';
import { Store } from '../server/db.js';
import { hashPassword, normEmail, randomSecret, checkPassword } from '../server/auth.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const flag = (name) => { const i = args.indexOf(name); if (i >= 0) args.splice(i, 1); return i >= 0; };
const live = flag('--live');
const file = opt('--db') || join(config.dataDir, `ahaar-${live ? 'live' : config.mode}.db`);
const [cmd, emailArg, pwArg] = args;

const fail = (msg) => { console.error(msg); process.exit(1); };
if (!cmd || !['list', 'reset-password', 'disable', 'enable', 'reset-totp'].includes(cmd)) fail('Usage: node scripts/admin.mjs <list | reset-password <email> [password] | reset-totp <email> | disable <email> | enable <email>> [--live] [--db file]');
if (!existsSync(file)) fail(`No database at ${file}. Start the server once, or pass --db <file> / --live.`);

const store = new Store(file);
try {
  if (cmd === 'list') {
    for (const u of store.listUsers()) console.log(`${String(u.id).padStart(4)}  ${u.role.padEnd(7)} ${u.disabled ? 'DISABLED ' : '         '}${u.email}${u.demo ? '  (demo)' : ''}`);
  } else {
    const email = normEmail(emailArg);
    const u = email && store.userByEmail(email);
    if (!u) fail(`No account for "${emailArg ?? ''}".`);
    if (cmd === 'reset-password') {
      const pw = pwArg || randomSecret().slice(0, 16);
      const err = pwArg && checkPassword(pw, { email: u.email, name: u.name });
      if (err) fail(err);
      store.setPassword(u.id, await hashPassword(pw));
      store.deleteUserSessions(u.id);
      console.log(`Password for ${u.email} set${pwArg ? '' : `: ${pw}   (shown once; sign in and change it)`}. They were signed out everywhere.`);
    } else if (cmd === 'reset-totp') {
      store.clearTotp(u.id);
      console.log(`Two-step sign-in cleared for ${u.email}. They were signed out everywhere.`);
    } else {
      store.setDisabled(u.id, cmd === 'disable');
      console.log(`${u.email} ${cmd === 'disable' ? 'disabled and signed out' : 'enabled'}.`);
    }
  }
} finally {
  store.close();
}
