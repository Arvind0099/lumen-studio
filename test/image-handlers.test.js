import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleImage, handleImagesGenerations } from '../src/image.js';
import { _resetPoolState } from '../src/pool.js';
import { pngBytes, b64, fakeCtx } from './helpers.js';

beforeEach(() => _resetPoolState());

const mkEnv = (extra = {}) => ({ AI: { run: async () => ({ image: b64(pngBytes()) }) }, ...extra });
const auth = { valid: false };

test('handleImage GET returns image bytes with deterministic seed and cache headers', async () => {
  const url = new URL('https://x.test/api/image?prompt=cat');
  const req = new Request(url);
  const a = await handleImage(req, mkEnv(), fakeCtx(), url, auth, 'GET');
  const b = await handleImage(req, mkEnv(), fakeCtx(), url, auth, 'GET');
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('content-type'), 'image/png');
  assert.equal(a.headers.get('x-seed'), b.headers.get('x-seed'));
  assert.match(a.headers.get('cache-control'), /immutable/);
  assert.equal((await a.arrayBuffer()).byteLength, 200);
});

test('handleImage GET with seed=random is not cacheable', async () => {
  const url = new URL('https://x.test/api/image?prompt=cat&seed=random');
  const res = await handleImage(new Request(url), mkEnv(), fakeCtx(), url, auth, 'GET');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('handleImage returns JSON with a data URL when format=json', async () => {
  const url = new URL('https://x.test/api/image');
  const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'cat', format: 'json' }) });
  const res = await handleImage(req, mkEnv(), fakeCtx(), url, auth, 'POST');
  const body = await res.json();
  assert.match(body.image, /^data:image\/png;base64,/);
  assert.equal(body.model, 'flux-2-klein-4b');
  assert.equal(body.prompt, 'cat');
});

test('handleImage rejects with 429 when the rate limiter denies', async () => {
  const url = new URL('https://x.test/api/image?prompt=cat');
  const env = mkEnv({ IMAGE_LIMITER: { limit: async () => ({ success: false }) } });
  await assert.rejects(handleImage(new Request(url), env, fakeCtx(), url, auth, 'GET'), (e) => e.status === 429 && e.code === 'rate_limited');
});

test('handleImage skips the rate limiter for valid API keys', async () => {
  const url = new URL('https://x.test/api/image?prompt=cat');
  const env = mkEnv({ IMAGE_LIMITER: { limit: async () => ({ success: false }) } });
  const res = await handleImage(new Request(url), env, fakeCtx(), url, { valid: true }, 'GET');
  assert.equal(res.status, 200);
});

test('handleImagesGenerations returns n results as data URLs, with sequential seeds', async () => {
  const url = new URL('https://x.test/v1/images/generations');
  const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'cat', n: 2, seed: 10, model: 'dall-e-3' }) });
  const body = await (await handleImagesGenerations(req, mkEnv(), fakeCtx(), url, auth)).json();
  assert.equal(body.data.length, 2);
  assert.deepEqual(body.data.map((d) => d.seed), [10, 11]);
  assert.match(body.data[0].url, /^data:image\/png;base64,/);
});

test('handleImagesGenerations supports response_format b64_json and clamps n', async () => {
  const url = new URL('https://x.test/v1/images/generations');
  const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'cat', n: 99, response_format: 'b64_json' }) });
  const body = await (await handleImagesGenerations(req, mkEnv(), fakeCtx(), url, auth)).json();
  assert.equal(body.data.length, 4);
  assert.ok(body.data[0].b64_json && !body.data[0].url);
});
