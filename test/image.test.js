import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSize, buildImagePayload, imageBytes, generateImage, MAX_PROMPT } from '../src/image.js';
import { findImageModel } from '../src/models.js';
import { HttpError } from '../src/http.js';
import { _resetPoolState } from '../src/pool.js';
import { pngBytes, b64, quietConsole } from './helpers.js';

beforeEach(() => _resetPoolState());

const aiEnv = (run) => ({ AI: { run } });

test('resolveSize uses a known aspect ratio', () => {
  assert.deepEqual(resolveSize({ aspect: '16:9' }), [1344, 768]);
  assert.deepEqual(resolveSize({ ratio: '1:1' }), [1024, 1024]);
});

test('resolveSize parses "WxH" strings and snaps to multiples of 16', () => {
  assert.deepEqual(resolveSize({ size: '512x768' }), [512, 768]);
  assert.deepEqual(resolveSize({ size: '1000×1000' }), [1008, 1008]);
});

test('resolveSize defaults to 1024 and mirrors width when height missing', () => {
  assert.deepEqual(resolveSize({}), [1024, 1024]);
  assert.deepEqual(resolveSize({ width: 512 }), [512, 512]);
  assert.deepEqual(resolveSize({ width: 'abc', height: -5 }), [1024, 1024]);
});

test('resolveSize clamps to 256..1920', () => {
  assert.deepEqual(resolveSize({ width: 10, height: 99999 }), [256, 1920]);
});

test('buildImagePayload flux2 returns multipart form fields', () => {
  const model = findImageModel({}, 'flux-2-klein-4b');
  const p = buildImagePayload(model, { prompt: 'a', width: 512, height: 512, steps: 4, seed: 7, guidance: 5 });
  assert.deepEqual(p, { form: { prompt: 'a', width: 512, height: 512, steps: 4, seed: 7, guidance: undefined } });
});

test('buildImagePayload flux2 passes guidance only if the model supports it', () => {
  const dev = findImageModel({}, 'flux-2-dev');
  assert.equal(buildImagePayload(dev, { prompt: 'a', guidance: 5 }).form.guidance, 5);
});

test('buildImagePayload flux1 returns prompt and steps only', () => {
  const model = findImageModel({}, 'flux-schnell');
  assert.deepEqual(buildImagePayload(model, { prompt: 'a', width: 1, height: 1, steps: 4, seed: 9 }), { json: { prompt: 'a', steps: 4 } });
});

test('buildImagePayload other kinds use num_steps and optional guidance/negative', () => {
  const phoenix = findImageModel({}, 'phoenix');
  const p = buildImagePayload(phoenix, { prompt: 'a', width: 512, height: 512, steps: 25, seed: 1, guidance: 3, negative: 'blur' });
  assert.deepEqual(p.json, { prompt: 'a', width: 512, height: 512, num_steps: 25, seed: 1, guidance: 3, negative_prompt: 'blur' });
  const lucid = findImageModel({}, 'lucid-origin');
  const q = buildImagePayload(lucid, { prompt: 'a', width: 512, height: 512, steps: 25, seed: 1, negative: 'blur' });
  assert.ok(!('negative_prompt' in q.json));
  assert.ok(!('guidance' in q.json));
});

test('imageBytes handles null, bytes, buffers, base64, objects and streams', async () => {
  const bytes = pngBytes(10);
  assert.equal(await imageBytes(null), null);
  assert.equal(await imageBytes({}), null);
  assert.deepEqual([...await imageBytes(bytes)], [...bytes]);
  assert.deepEqual([...await imageBytes(bytes.buffer)], [...bytes]);
  assert.deepEqual([...await imageBytes(b64(bytes))], [...bytes]);
  assert.deepEqual([...await imageBytes({ image: b64(bytes) })], [...bytes]);
  assert.deepEqual([...await imageBytes({ images: [b64(bytes)] })], [...bytes]);
  assert.deepEqual([...await imageBytes({ data: [{ b64_json: b64(bytes) }] })], [...bytes]);
  assert.deepEqual([...await imageBytes({ result: { image: b64(bytes) } })], [...bytes]);
  assert.deepEqual([...await imageBytes(new Response(bytes).body)], [...bytes]);
});

test('generateImage returns bytes, metadata and fixed seed from a binding response', async () => {
  let input;
  const env = aiEnv(async (m, i) => { input = [m, i]; return { image: b64(pngBytes()) }; });
  const r = await generateImage(env, null, { prompt: '  a cat ', model: 'flux-schnell', seed: 42 });
  assert.equal(r.mime, 'image/png');
  assert.equal(r.bytes.length, 200);
  assert.equal(r.prompt, 'a cat');
  assert.equal(r.engine, 'Engine 1');
  assert.equal(r.fallback, false);
  assert.equal(r.seed, 42);
  assert.equal(r.width, 1024);
  assert.equal(input[0], '@cf/black-forest-labs/flux-1-schnell');
  assert.deepEqual(input[1], { prompt: 'a cat', steps: 4 });
});

test('generateImage appends style suffix and clamps steps', async () => {
  let input;
  const env = aiEnv(async (m, i) => { input = i; return { image: b64(pngBytes()) }; });
  const r = await generateImage(env, null, { prompt: 'a', model: 'phoenix', style: 'pixel', steps: 9999, aspect: '16:9' });
  assert.match(r.prompt, /^a, 16-bit pixel art/);
  assert.equal(input.num_steps, 50);
  assert.equal(input.width, 1344);
});

test('generateImage rejects missing, overlong prompts and unknown models', async () => {
  const env = aiEnv(async () => ({ image: b64(pngBytes()) }));
  await assert.rejects(generateImage(env, null, {}), (e) => e instanceof HttpError && e.code === 'missing_prompt');
  await assert.rejects(generateImage(env, null, { prompt: 'x'.repeat(MAX_PROMPT + 1) }), (e) => e.code === 'prompt_too_long');
  await assert.rejects(generateImage(env, null, { prompt: 'x', model: 'nope' }), (e) => e.code === 'unknown_model');
});

test('generateImage maps OpenAI model names to the default model', async () => {
  const env = aiEnv(async () => ({ image: b64(pngBytes()) }));
  const r = await generateImage(env, null, { prompt: 'x', model: 'dall-e-3' });
  assert.equal(r.model.id, 'flux-2-klein-4b');
});

test('generateImage throws empty_image for tiny output', async () => {
  const env = aiEnv(async () => ({ image: b64(new Uint8Array(5)) }));
  await assert.rejects(generateImage(env, null, { prompt: 'x' }), (e) => e.code === 'empty_image' && e.status === 502);
});

test('generateImage maps quota exhaustion to 429', async (t) => {
  quietConsole(t);
  const env = aiEnv(async () => { throw Object.assign(new Error('daily free allocation'), { code: 4006 }); });
  await assert.rejects(generateImage(env, null, { prompt: 'x' }), (e) => e.status === 429 && e.code === 'quota_exceeded');
});

test('generateImage maps fatal validation errors to 400', async (t) => {
  quietConsole(t);
  const env = aiEnv(async () => { throw Object.assign(new Error('AiError: validation failed'), { code: 5006 }); });
  await assert.rejects(generateImage(env, null, { prompt: 'x' }), (e) => e.status === 400 && e.code === 'invalid_input');
});

test('generateImage falls back to Azure when the pool is exhausted', async (t) => {
  quietConsole(t);
  const orig = globalThis.fetch;
  t.after(() => { globalThis.fetch = orig; });
  globalThis.fetch = async () => Response.json({ data: [{ b64_json: b64(pngBytes(300)) }] });
  const env = {
    ...aiEnv(async () => { throw Object.assign(new Error('x'), { code: 4006 }); }),
    AZURE_FLUX_URL: 'https://az.test/x', AZURE_FLUX_KEY: 'k', AZURE_DAILY_LIMIT: '1000',
  };
  const r = await generateImage(env, null, { prompt: 'x' });
  assert.equal(r.fallback, true);
  assert.equal(r.model.id, 'flux-2-pro');
  assert.equal(r.engine, 'Azure');
});

test('generateImage does not fall back when AZURE_FALLBACK=false', async (t) => {
  quietConsole(t);
  const env = {
    ...aiEnv(async () => { throw Object.assign(new Error('x'), { code: 4006 }); }),
    AZURE_FLUX_URL: 'https://az.test/x', AZURE_FLUX_KEY: 'k', AZURE_FALLBACK: 'false',
  };
  await assert.rejects(generateImage(env, null, { prompt: 'x' }), (e) => e.status === 429);
});
