// Runs the browser engine suite (tests/engine.test.js, 44+ checks) under Node, so `npm test` covers the shared engine too.
// The suite is written for a page: give it a tiny fake DOM and a fetch that reads the JSON schemas from disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const els = {};
globalThis.window = globalThis;
globalThis.document = { title: '', getElementById: (id) => (els[id] ||= {}) };
globalThis.fetch = async (u) => ({ json: async () => JSON.parse(readFileSync(new URL(u, pathToFileURL(here + '/')), 'utf8')) });

await import('./engine.test.js');
const result = globalThis.__TESTS;

test('browser engine suite passes under Node', () => {
  assert.ok(result.total >= 44, `expected at least 44 engine tests, saw ${result.total}`);
  assert.deepEqual(result.failed, [], 'failed: ' + result.failed.join('; '));
});

test('native SHA-256 hook gives the same digests as the in-browser implementation', async () => {
  const { sha256, stableStringify } = await import('../js/util.js');
  const samples = ['', 'abc', 'Ahaar ✓ दान', 'x'.repeat(1000), stableStringify({ a: 1, b: [1, 2, { c: null }] }), ...Array.from({ length: 20 }, () => randomBytes(37).toString('base64'))];
  const pure = samples.map((s) => sha256(s));
  assert.equal(pure[1], 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  globalThis.__AHAAR_SHA256 = (m) => createHash('sha256').update(m, 'utf8').digest('hex');
  try {
    assert.deepEqual(samples.map((s) => sha256(s)), pure);
  } finally {
    delete globalThis.__AHAAR_SHA256;
  }
});

test('docs/schemas are present', () => {
  assert.ok(JSON.parse(readFileSync(join(here, '..', 'docs', 'schemas', 'Donor.schema.json'), 'utf8')).required.includes('templates'));
});
