// Server configuration: environment variables, with a few command-line flags for convenience.
//   node server/index.js                 demo mode (seeded fictional data, simulation controls, autopilot actors)
//   node server/index.js --live          live mode (empty database, real clock, no simulation)
//   --port 8080   --host 0.0.0.0
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const env = process.env;
const flag = (name) => argv.includes('--' + name);
const opt = (name) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const mode = flag('live') || env.AHAAR_MODE === 'live' ? 'live' : 'demo';

export const config = {
  root: ROOT,
  mode,
  port: Number(opt('port') ?? env.PORT) || 5173,
  // null = loopback only, on both IPv4 and IPv6. Set HOST=0.0.0.0 (and AHAAR_TRUST_PROXY / AHAAR_SECURE_COOKIES behind HTTPS) to deploy.
  host: opt('host') ?? env.HOST ?? null,
  dataDir: resolve(env.AHAAR_DATA_DIR || join(ROOT, 'data')),
  dbFile: env.AHAAR_DB_FILE || null, // ':memory:' for tests
  sessionDays: Number(env.AHAAR_SESSION_DAYS) || 14,
  secureCookies: env.AHAAR_SECURE_COOKIES === '1',
  trustProxy: env.AHAAR_TRUST_PROXY === '1',
  adminEmail: (env.AHAAR_ADMIN_EMAIL || 'admin@ahaar.local').toLowerCase(),
  adminPassword: env.AHAAR_ADMIN_PASSWORD || null,
  demoPassword: 'demo1234',
  demoDomain: 'demo.ahaar.test',
  tickMs: 1000,
  saveEveryMs: 5000,
  openRegistration: env.AHAAR_OPEN_REGISTRATION !== '0',
  bodyLimitBytes: 2 * 1024 * 1024,
  authBodyLimitBytes: 16 * 1024, // sign-in and sign-up bodies are tiny; refuse anything bigger before reading it
  operatorName: (env.AHAAR_OPERATOR_NAME || '').slice(0, 90) || null, // who runs this site, named on the legal pages
  contactEmail: (env.AHAAR_CONTACT_EMAIL || '').slice(0, 120) || null,
  legalReviewed: env.AHAAR_LEGAL_REVIEWED === '1', // set once a lawyer has reviewed the privacy and terms pages; hides the draft notice
  maxSessionsPerUser: 10,
  photoMaxBytes: 600 * 1024, // one evidence photo (the app sends about 100 KB)
  photoKeepDays: Math.max(1, Number(env.AHAAR_PHOTO_DAYS) || 90), // evidence photos older than this are deleted; the audit log keeps their hashes
  // Request ceilings per minute. A signed-in person polls about 60 times a minute, so 900 leaves plenty of room; the per-address cap is
  // higher so that a clinic or office sharing one public IP is not throttled as one user.
  apiPerUserPerMin: Number(env.AHAAR_RATE_USER) || 900,
  apiPerIpPerMin: Number(env.AHAAR_RATE_IP) || 6000,
  // How many reverse proxies sit in front (each appends to X-Forwarded-For). The client IP is the entry that many places from the right,
  // never the leftmost one, which the caller controls.
  proxyHops: Math.max(1, Number(env.AHAAR_PROXY_HOPS) || 1),
  accessLog: env.AHAAR_ACCESS_LOG === '1', // one JSON line per request (includes IP addresses, so off by default)
  // Database backups (VACUUM INTO, one self-contained file each). On by default in live mode; 0 turns the timer off.
  backupDir: resolve(env.AHAAR_BACKUP_DIR || join(env.AHAAR_DATA_DIR || join(ROOT, 'data'), 'backups')),
  backupEveryMin: env.AHAAR_BACKUP_EVERY_MIN !== undefined ? Math.max(0, Number(env.AHAAR_BACKUP_EVERY_MIN) || 0) : mode === 'live' ? 60 : 0,
  backupKeep: Math.max(1, Number(env.AHAAR_BACKUP_KEEP) || 24),
};

export const isDemo = () => config.mode === 'demo';
