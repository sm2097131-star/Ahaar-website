// Local HTTP rehearsal for the same request handler used by Vercel. Use a throw-away PostgreSQL database.
import { createServer } from 'node:http';
import handler from '../server/serverless.js';

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to an isolated Neon/PostgreSQL test database.');
const port = Number(process.env.PORT) || 5173;
const server = createServer((req, res) => { void handler(req, res); });
server.listen(port, '127.0.0.1', () => console.log(`Vercel handler rehearsal: http://127.0.0.1:${port} (Ctrl+C to stop)`));

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await new Promise((resolve) => server.close(resolve));
}
process.on('SIGINT', () => { void stop().finally(() => process.exit(0)); });
process.on('SIGTERM', () => { void stop().finally(() => process.exit(0)); });
