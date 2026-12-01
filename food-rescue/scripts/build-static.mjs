import { copyFile, cp, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');
if (out === root || !out.startsWith(root + '\\') && !out.startsWith(root + '/')) throw new Error('Refusing to build outside the project dist directory.');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const file of ['index.html', 'manifest.webmanifest', 'sw.js', 'robots.txt']) {
  try { if ((await stat(join(root, file))).isFile()) await copyFile(join(root, file), join(out, file)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
for (const dir of ['css', 'js', 'vendor', 'icons']) {
  try { if ((await stat(join(root, dir))).isDirectory()) await cp(join(root, dir), join(out, dir), { recursive: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
console.log('Static site built in dist/ (frontend assets only).');
