// Entry point:  node server/index.js [--live] [--port 5173] [--host 0.0.0.0]
import { config } from './config.js';
import { startServer } from './app.js';

const app = await startServer(config);
const where = config.host ? `${config.host}:${app.port}` : `localhost:${app.port}`;
console.log(`Ahaar ${config.mode} server running on http://${where}`);
if (config.mode === 'demo') console.log(`  Demo accounts: pick one on the sign-in page, or use <role>.<name>@${config.demoDomain} with password "${config.demoPassword}"`);
else console.log('  Live mode: real clock, no simulation. Sign in as the ops account to approve hubs, couriers and Tier 1 kitchens.');
console.log(`  Data: ${config.dbFile || config.dataDir}`);

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  try { await app.close(); } finally { process.exit(code); }
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
process.on('uncaughtException', (e) => { console.error('[fatal]', e); stop(1); });
process.on('unhandledRejection', (e) => console.error('[unhandled rejection]', e));
