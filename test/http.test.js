import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampInt, clampNum, stableSeed, fromBase64, toBase64, sniffMime, ext, truthy, HttpError, json, errorResponse, canonicalUrl, readParams, cors, preflight } from '../src/http.js';

test('clampInt clamps and rounds within range', () => {
  assert.equal(clampInt(5, 1, 10, 3), 5);
  assert.equal(clampInt(99, 1, 10, 3), 10);
  assert.equal(clampInt(-4, 1, 10, 3), 1);
  assert.equal(clampInt(4.6, 1, 10, 3), 5);
});

test('clampInt returns default for blank or non-numeric input', () => {
  for (const v of [undefined, null, '', 'abc', NaN, Infinity]) assert.equal(clampInt(v, 1, 10, 3), 3);
});

test('clampNum keeps fractions and falls back to default', () => {
  assert.equal(clampNum('0.5', 0, 2, 1), 0.5);
  assert.equal(clampNum(9, 0, 2, 1), 2);
  assert.equal(clampNum(undefined, 0, 2, 1), 1);
  assert.equal(clampNum('x', 0, 2, null), null);
});

test('stableSeed is deterministic and within 31 bits', async () => {
  const a = await stableSeed('hello');
  const b = await stableSeed('hello');
  const c = await stableSeed('hello!');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(a >= 0 && a <= 2147483647);
  assert.ok(Number.isInteger(await stableSeed('')));
});

test('fromBase64 decodes plain and strips data: prefix and whitespace', () => {
  const expected = new Uint8Array([1, 2, 3, 250, 255]);
  const b = Buffer.from(expected).toString('base64');
  assert.deepEqual([...fromBase64(b)], [...expected]);
  assert.deepEqual([...fromBase64(`data:image/png;base64,${b}`)], [...expected]);
  assert.deepEqual([...fromBase64(b.slice(0, 2) + '\n ' + b.slice(2))], [...expected]);
});

test('toBase64 round-trips with fromBase64, including large buffers', () => {
  const big = new Uint8Array(100000).map((_, i) => i % 256);
  assert.deepEqual([...fromBase64(toBase64(big))], [...big]);
});

test('sniffMime detects png, jpeg, webp and defaults to jpeg', () => {
  assert.equal(sniffMime(new Uint8Array([0x89, 0x50, 0, 0])), 'image/png');
  assert.equal(sniffMime(new Uint8Array([0xff, 0xd8, 0])), 'image/jpeg');
  const webp = new Uint8Array(12);
  webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  assert.equal(sniffMime(webp), 'image/webp');
  assert.equal(sniffMime(new Uint8Array([1, 2, 3])), 'image/jpeg');
});

test('ext maps mime to extension', () => {
  assert.equal(ext('image/png'), 'png');
  assert.equal(ext('image/webp'), 'webp');
  assert.equal(ext('image/jpeg'), 'jpg');
  assert.equal(ext('other'), 'jpg');
});

test('truthy accepts common truthy spellings only', () => {
  for (const v of [true, 1, '1', 'true', 'YES', 'on']) assert.equal(truthy(v), true);
  for (const v of [false, 0, '0', 'no', '', undefined, null]) assert.equal(truthy(v), false);
});

test('json and errorResponse produce expected envelopes', async (t) => {
  t.mock.method(console, 'error', () => {});
  const r = json({ a: 1 }, 201);
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { a: 1 });
  const known = errorResponse(new HttpError(400, 'bad', 'bad_thing'));
  assert.equal(known.status, 400);
  assert.deepEqual((await known.json()).error, { message: 'bad', type: 'bad_thing', status: 400 });
  const unknown = errorResponse(new Error('secret'));
  assert.equal(unknown.status, 500);
  assert.equal((await unknown.json()).error.message, 'Internal error.');
});

test('canonicalUrl sorts params and drops key', () => {
  const u = new URL('https://x.test/a?b=2&key=SECRET&a=1');
  assert.equal(canonicalUrl(u, false), 'https://x.test/a?a=1&b=2');
  assert.equal(canonicalUrl(u, true), 'https://x.test/a?a=1&b=2&__json=1');
});

test('readParams merges query and JSON body, rejects bad JSON', async () => {
  const url = new URL('https://x.test/?q=1&key=s');
  const ok = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"prompt":"hi"}' });
  assert.deepEqual(await readParams(ok, url), { q: '1', prompt: 'hi' });
  const bad = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[1]' });
  await assert.rejects(readParams(bad, url), (e) => e instanceof HttpError && e.code === 'invalid_json');
  const plain = new Request(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' });
  assert.equal((await readParams(plain, url)).prompt, 'hello');
  assert.deepEqual(await readParams(new Request(url), url), { q: '1' });
});

test('cors and preflight set CORS headers', () => {
  assert.equal(cors(new Response('x')).headers.get('access-control-allow-origin'), '*');
  const p = preflight();
  assert.equal(p.status, 204);
  assert.ok(p.headers.get('access-control-allow-methods').includes('POST'));
});
