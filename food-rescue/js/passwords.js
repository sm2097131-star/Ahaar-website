// Password policy shared by the Node server and the in-browser backend (pure, no dependencies).
// Length alone lets "password1" through, so this also refuses the most common choices and anything built from the
// account's own email or name. It is a floor, not a promise of strength: there is no breach-list lookup here.
export const MIN_LENGTH = 8;
export const MAX_LENGTH = 128;

const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'pass1234',
  '12345678', '123456789', '1234567890', '12341234', '123123123', '11111111', '00000000', '87654321', '987654321', '1q2w3e4r', '1qaz2wsx',
  'qwerty12', 'qwerty123', 'qwertyui', 'qwertyuiop', 'asdfghjk', 'asdf1234', 'zxcvbnm1', 'zaq12wsx', 'qazwsxedc',
  'iloveyou', 'iloveyou1', 'letmein1', 'letmein123', 'welcome1', 'welcome123', 'trustno1', 'whatever1', 'changeme', 'changeme1',
  'admin123', 'admin1234', 'administrator', 'test1234', 'testtest', 'user1234', 'abc12345', 'abcd1234', 'monkey123', 'dragon123',
  'football1', 'baseball1', 'sunshine1', 'princess1', 'superman1', 'internet1', 'india123', 'india1234', 'ahaar123', 'ahaar1234',
  'demo1234', // the published demo-account password
]);

// null when acceptable, otherwise a message fit to show the person.
export function checkPassword(pw, who = {}) {
  if (typeof pw !== 'string') return 'Password is required.';
  if (pw.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (pw.length > MAX_LENGTH) return `Password is too long (${MAX_LENGTH} characters max).`;
  const low = pw.toLowerCase();
  if (COMMON.has(low)) return 'That password is too common. Choose something less guessable.';
  if (/^(.)\1+$/.test(pw)) return 'Use more than one repeated character.';
  const email = String(who.email ?? '').toLowerCase();
  const local = email.split('@')[0];
  const name = String(who.name ?? '').toLowerCase().replace(/\s+/g, '');
  if (email && (low === email || (local.length >= 4 && low === local))) return 'Do not use your email address as your password.';
  if (name.length >= 4 && low.replace(/\s+/g, '') === name) return 'Do not use your name as your password.';
  return null;
}
