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
};

export const isDemo = () => config.mode === 'demo';
