// Reset one PostgreSQL ops password and revoke that account's sessions.
import { Pool } from 'pg';
import { stdin, stdout } from 'node:process';
import { PgStore } from '../server/pg-store.js';
import { hashPassword, normEmail, checkPassword } from '../server/auth.js';

const [, , action, rawEmail] = process.argv;
if (action !== 'reset-password' || !rawEmail) {
  throw new Error('Usage: node scripts/admin-postgres.mjs reset-password email@example.com');
}
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the PostgreSQL connection string.');
const email = normEmail(rawEmail);
if (!email) throw new Error('Email address is not valid.');

function readHidden(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') throw new Error('Run this command in an interactive terminal to enter the password safely.');
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === '\u0003') { cleanup(); reject(new Error('Cancelled.')); return; }
        if (ch === '\r' || ch === '\n') { cleanup(); stdout.write('\n'); resolve(value); return; }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    const cleanup = () => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); };
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}

const password = await readHidden('New password: ');
const confirmation = await readHidden('Confirm password: ');
if (password !== confirmation) throw new Error('Passwords do not match.');
if (password.length < 12 || checkPassword(password, { email })) throw new Error('Password must be at least 12 characters and not common or derived from the email.');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 8000 });
const store = new PgStore(pool);
try {
  await store.beginRequest();
  const user = store.userByEmail(email);
  if (!user || user.role !== 'ops') throw new Error('No ops account has that email.');
  store.setPassword(user.id, await hashPassword(password));
  store.deleteUserSessions(user.id);
  await store.commitRequest();
  console.log(`Password reset for ${email}; all sessions revoked.`);
} catch (e) {
  await store.rollbackRequest();
  throw e;
} finally {
  await pool.end();
}
