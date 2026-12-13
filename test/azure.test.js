import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { azureFlux, azureConfigured, azureDailyLimit, azureStatus, azureUsedToday, _resetAzureState } from '../src/azure.js';
import { HttpError } from '../src/http.js';
import { b64, pngBytes, quietConsole, fakeCtx } from './helpers.js';

const env = (extra = {}) => ({ AZURE_FLUX_URL: 'https://az.test/gen', AZURE_FLUX_KEY: 'secret', AZURE_DAILY_LIMIT: '1000', ...extra });
const args = { prompt: 'p', width: 512, height: 512, seed: 3 };
const okBody = () => Response.json({ data: [{ b64_json: b64(pngBytes(300)) }] });
let origFetch;
beforeEach((t) => { origFetch = globalThis.fetch; quietConsole(t); _resetAzureState(); });
afterEach(() => { globalThis.fetch = origFetch; });

test('azureConfigured requires both URL and key', () => {
  assert.equal(azureConfigured({}), false);
  assert.equal(azureConfigured({ AZURE_FLUX_URL: 'u' }), false);
  assert.equal(azureConfigured(env()), true);
});

test('azureDailyLimit defaults to 150 and honours valid overrides', () => {
  assert.equal(azureDailyLimit({}), 150);
  assert.equal(azureDailyLimit({ AZURE_DAILY_LIMIT: '20.7' }), 20);
  assert.equal(azureDailyLimit({ AZURE_DAILY_LIMIT: '0' }), 0);
  assert.equal(azureDailyLimit({ AZURE_DAILY_LIMIT: '-3' }), 150);
  assert.equal(azureDailyLimit({ AZURE_DAILY_LIMIT: 'abc' }), 150);
});

test('azureFlux returns decoded bytes and cost on success and sends api-key', async () => {
  const bytes = pngBytes(300);
  let req;
  globalThis.fetch = async (url, init) => { req = { url, init }; return Response.json({ data: [{ b64_json: b64(bytes) }], request_meta: { cost: 0.04 } }); };
  const r = await azureFlux(env({ POOL_STATE: { get: async () => '0', put: async () => {} } }), fakeCtx(), args);
  assert.deepEqual([...r.bytes], [...bytes]);
  assert.equal(r.credits, 0.04);
  assert.equal(req.init.headers['api-key'], 'secret');
  assert.equal(JSON.parse(req.init.body).seed, 3);
});

test('azureFlux omits seed when not finite', async () => {
  let body;
  globalThis.fetch = async (u, init) => { body = JSON.parse(init.body); return okBody(); };
  await azureFlux(env(), null, { ...args, seed: undefined });
  assert.ok(!('seed' in body));
});

test('azureFlux throws 400 unknown_model when not configured', async () => {
  await assert.rejects(azureFlux({}, null, args), (e) => e instanceof HttpError && e.status === 400 && e.code === 'unknown_model');
});

test('azureFlux maps upstream 429 to 503 model_busy', async () => {
  globalThis.fetch = async () => new Response('{"error":{"message":"slow down"}}', { status: 429 });
  await assert.rejects(azureFlux(env(), null, args), (e) => e.status === 503 && e.code === 'model_busy');
});

test('azureFlux maps other upstream statuses', async () => {
  const cases = [[401, 502, 'upstream_error'], [422, 400, 'invalid_input'], [500, 502, 'upstream_error']];
  for (const [up, status, code] of cases) {
    globalThis.fetch = async () => new Response('oops', { status: up });
    await assert.rejects(azureFlux(env(), null, args), (e) => e.status === status && e.code === code, `status ${up}`);
  }
  globalThis.fetch = async () => Response.json({ error: { message: 'content filter triggered' } }, { status: 400 });
  await assert.rejects(azureFlux(env(), null, args), (e) => e.code === 'content_blocked');
});

test('azureFlux maps network failure to 503', async () => {
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(azureFlux(env(), null, args), (e) => e.status === 503 && e.code === 'model_busy');
});

test('azureFlux rejects missing or tiny image payloads with 502 empty_image', async () => {
  globalThis.fetch = async () => Response.json({ data: [{ b64_json: 'abc' }] });
  await assert.rejects(azureFlux(env(), null, args), (e) => e.status === 502 && e.code === 'empty_image');
  globalThis.fetch = async () => new Response('not json');
  await assert.rejects(azureFlux(env(), null, args), (e) => e.code === 'empty_image');
});

test('azureFlux enforces the daily cap with 429 quota_exceeded and does not call fetch', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({}); };
  const kv = { get: async () => '150', put: async () => {} };
  await assert.rejects(azureFlux(env({ POOL_STATE: kv, AZURE_DAILY_LIMIT: undefined }), null, args), (e) => e.status === 429 && e.code === 'quota_exceeded');
  await assert.rejects(azureFlux(env({ AZURE_DAILY_LIMIT: '0' }), null, args), (e) => e.status === 429);
  assert.equal(called, false);
});

test('azureFlux records usage in KV via waitUntil', async () => {
  globalThis.fetch = async () => okBody();
  const puts = [];
  const kv = { get: async () => '4', put: async (k, v) => { puts.push([k, v]); } };
  const ctx = fakeCtx();
  await azureFlux(env({ POOL_STATE: kv }), ctx, args);
  await Promise.all(ctx.pending);
  assert.equal(puts.length, 1);
  assert.match(puts[0][0], /^azure:\d{4}-\d{2}-\d{2}$/);
  assert.equal(puts[0][1], '5');
});

test('azureFlux fails closed with 503 when the usage counter cannot be read', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return okBody(); };
  const broken = { get: async () => { throw new Error('kv down'); }, put: async () => {} };
  await assert.rejects(azureFlux(env({ POOL_STATE: broken }), null, args), (e) => e.status === 503 && e.code === 'model_busy');
  assert.equal(called, false);
});

test('azureFlux reserves in-flight calls so a parallel burst cannot overshoot the cap', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; await gate; return okBody(); };
  const kv = { get: async () => '0', put: async () => {} };
  const e = env({ POOL_STATE: kv, AZURE_DAILY_LIMIT: '2' });
  const burst = [1, 2, 3, 4].map(() => azureFlux(e, null, args).then(() => 'ok', (err) => err.code));
  await new Promise((r) => setTimeout(r, 10));
  release();
  const results = await Promise.all(burst);
  assert.equal(calls, 2);
  assert.deepEqual(results.sort(), ['ok', 'ok', 'quota_exceeded', 'quota_exceeded']);
});

test('azureFlux keeps upstream error text out of client messages', async () => {
  globalThis.fetch = async () => new Response('{"error":{"message":"deployment my-secret-resource not found"}}', { status: 404 });
  await assert.rejects(azureFlux(env(), null, args), (e) => e.status === 502 && !e.message.includes('my-secret-resource'));
});

test('azureStatus reports disabled, or remaining allowance', async () => {
  assert.deepEqual(await azureStatus({}), { enabled: false });
  const kv = { get: async () => '10', put: async () => {} };
  assert.deepEqual(await azureStatus(env({ POOL_STATE: kv, AZURE_DAILY_LIMIT: '25' })), { enabled: true, limit: 25, remaining: 15 });
  // A KV hiccup shows the last count this isolate saw (10), or 0 when it has seen none.
  const broken = { get: async () => { throw new Error('x'); } };
  assert.equal(await azureUsedToday({ POOL_STATE: broken }), 10);
  _resetAzureState();
  assert.equal(await azureUsedToday({ POOL_STATE: broken }), 0);
});
