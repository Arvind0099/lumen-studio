// Image generation: input building per model family, engine-pool execution with Azure fallback,
// and the /api/image + /v1/images/generations handlers.
import { ASPECTS, STYLES, findImageModel, defaultImageId, isOpenAIName } from './models.js';
import { withEngines, callModel, PoolError } from './pool.js';
import { azureConfigured, azureFlux } from './azure.js';
import { aiError } from './ai-error.js';
import { rateLimit } from './auth.js';
import {
  HttpError, json, readParams, canonicalUrl, stableSeed, clampInt, clampNum, now,
  sniffMime, ext, toBase64, fromBase64,
} from './http.js';

export const MAX_PROMPT = 2000;
const MAX_SEED = 2147483647;
const MIN_IMAGE_BYTES = 100;

export function resolveSize(p) {
  const ratio = String(p.aspect ?? p.ratio ?? p.aspect_ratio ?? '').trim();
  if (Object.hasOwn(ASPECTS, String(ratio))) return ASPECTS[ratio];
  const size = String(p.size ?? '').match(/^(\d{2,4})\s*[x×*]\s*(\d{2,4})$/i);
  const rawW = size ? Number(size[1]) : Number(p.width);
  const rawH = size ? Number(size[2]) : Number(p.height);
  const w = Number.isFinite(rawW) && rawW > 0 ? rawW : 1024;
  const h = Number.isFinite(rawH) && rawH > 0 ? rawH : (Number.isFinite(rawW) && rawW > 0 ? w : 1024);
  const fit = (v) => Math.max(256, Math.min(1920, Math.round(v / 16) * 16));
  return [fit(w), fit(h)];
}

// Builds the Workers AI input for one model family. FLUX.2 needs multipart; FLUX.1 takes no seed or size.
export function buildImagePayload(model, { prompt, width, height, steps, seed, guidance, negative }) {
  if (model.kind === 'flux2') {
    return { form: { prompt, width, height, steps, seed, guidance: model.guidance && guidance ? guidance : undefined } };
  }
  if (model.kind === 'flux1') return { json: { prompt, steps } };
  const input = { prompt, width, height, num_steps: steps, seed };
  return {
    json: {
      ...input,
      ...(model.guidance && guidance ? { guidance } : {}),
      ...(model.negative && negative ? { negative_prompt: negative } : {}),
    },
  };
}

export async function imageBytes(out) {
  if (!out) return null;
  if (out instanceof ReadableStream) return new Uint8Array(await new Response(out).arrayBuffer());
  if (out instanceof ArrayBuffer) return new Uint8Array(out);
  if (ArrayBuffer.isView(out)) return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  const inner = typeof out === 'string' ? out : out.image ?? out.images?.[0] ?? out.data?.[0]?.b64_json ?? out.result?.image;
  if (typeof inner === 'string') return fromBase64(inner);
  if (inner && inner !== out) return imageBytes(inner);
  return null;
}

const azureFallbackOn = (env) => azureConfigured(env) && String(env.AZURE_FALLBACK ?? 'true').toLowerCase() !== 'false';

function readOptions(env, p) {
  const prompt = String(p.prompt ?? p.q ?? '').trim();
  if (!prompt) throw new HttpError(400, 'Missing "prompt".', 'missing_prompt');
  if (prompt.length > MAX_PROMPT) throw new HttpError(400, `Prompt is too long (max ${MAX_PROMPT} characters).`, 'prompt_too_long');

  const model = findImageModel(env, p.model, defaultImageId(env))
    || (isOpenAIName(p.model) ? findImageModel(env, defaultImageId(env)) : null);
  if (!model) throw new HttpError(400, `Unknown image model "${p.model}". See /api/models.`, 'unknown_model');

  const style = Object.hasOwn(STYLES, String(p.style)) ? p.style : 'none';
  const [width, height] = model.kind === 'flux1' ? [1024, 1024] : resolveSize(p);
  const hasSeed = p.seed !== undefined && p.seed !== '' && Number.isFinite(Number(p.seed));
  return {
    model,
    style,
    opts: {
      prompt: style === 'none' ? prompt : `${prompt}, ${STYLES[style].suffix}`,
      width,
      height,
      steps: model.steps ? clampInt(p.steps ?? p.num_steps, 1, model.steps.max, model.steps.def) : undefined,
      seed: hasSeed ? Math.abs(Math.trunc(Number(p.seed))) % MAX_SEED : Math.floor(Math.random() * MAX_SEED),
      guidance: clampNum(p.guidance ?? p.guidance_scale ?? p.cfg, 1, 20, null),
      negative: String(p.negative_prompt ?? p.negativePrompt ?? p.negative ?? '').trim().slice(0, MAX_PROMPT),
    },
  };
}

async function runOnAzure(env, ctx, opts) {
  const { bytes } = await azureFlux(env, ctx, opts);
  return { bytes, engine: 'Azure', neurons: null };
}

async function runOnPool(env, ctx, model, opts) {
  const payload = buildImagePayload(model, opts);
  const { value, engineNo } = await withEngines(env, ctx, (engine) => callModel(env, engine, model.model, payload));
  return { bytes: await imageBytes(value), engine: `Engine ${engineNo}`, neurons: value?.usage?.neurons ?? null };
}

export async function generateImage(env, ctx, p) {
  const { model, style, opts } = readOptions(env, p);
  const started = Date.now();
  let used = model;
  let result;
  if (model.kind === 'azure') {
    result = await runOnAzure(env, ctx, opts);
  } else {
    try {
      result = await runOnPool(env, ctx, model, opts);
    } catch (err) {
      const canFallBack = err instanceof PoolError && err.kind !== 'empty' && azureFallbackOn(env);
      if (!canFallBack) throw aiError(err, model.id);
      try {
        result = await runOnAzure(env, ctx, opts);
        used = findImageModel(env, 'flux-2-pro');
      } catch (fallbackErr) {
        console.warn('Azure fallback failed:', String(fallbackErr?.message || fallbackErr).slice(0, 160));
        throw aiError(err, model.id);
      }
    }
  }

  if (!result.bytes || result.bytes.length < MIN_IMAGE_BYTES) {
    throw new HttpError(502, 'The model returned an empty image. Try again or rephrase the prompt.', 'empty_image');
  }
  return {
    ...result,
    mime: sniffMime(result.bytes),
    seed: opts.seed,
    width: opts.width,
    height: opts.height,
    model: used,
    prompt: opts.prompt,
    style,
    fallback: used !== model,
    ms: Date.now() - started,
  };
}

function resultHeaders(img, cacheable) {
  return {
    'x-seed': String(img.seed),
    'x-model': img.model.id,
    'x-width': String(img.width),
    'x-height': String(img.height),
    'x-engine': img.engine,
    'x-ms': String(img.ms),
    ...(img.fallback ? { 'x-fallback': 'azure' } : {}),
    ...(img.neurons ? { 'x-neurons': String(Math.round(img.neurons)) } : {}),
    'cache-control': cacheable ? 'public, max-age=604800, immutable' : 'no-store',
  };
}

export async function handleImage(request, env, ctx, url, auth, method) {
  const p = await readParams(request, url);
  const isGet = method === 'GET';
  const wantJson = ['json', 'b64_json', 'base64'].includes(String(p.format || p.response_format || '').toLowerCase())
    || (request.headers.get('accept') || '').startsWith('application/json');

  // GET links are deterministic (seed derived from the prompt) so they can be cached and embedded with <img>.
  const randomSeed = String(p.seed ?? '').toLowerCase() === 'random';
  const cacheable = isGet && !randomSeed;
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cacheable ? new Request(canonicalUrl(url, wantJson), { method: 'GET' }) : null;
  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey).catch(() => null);
    if (hit) {
      const out = new Response(hit.body, hit);
      out.headers.set('x-cache', 'HIT');
      return out;
    }
  }

  await rateLimit(env, 'IMAGE_LIMITER', request, auth, 1);
  const params = { ...p };
  if (randomSeed) delete params.seed;
  else if (isGet && (params.seed === undefined || params.seed === '')) {
    params.seed = await stableSeed([p.prompt, p.model, p.style, p.width, p.height, p.size, p.aspect, p.ratio, p.steps].join('|'));
  }

  const img = await generateImage(env, ctx, params);
  // A fallback image is not what this URL's model would draw, so never cache it under that URL.
  const keep = cacheable && !img.fallback;
  const headers = resultHeaders(img, keep);
  const res = wantJson
    ? json({
      image: `data:${img.mime};base64,${toBase64(img.bytes)}`, mime: img.mime, seed: img.seed, width: img.width, height: img.height,
      model: img.model.id, style: img.style, prompt: img.prompt, engine: img.engine, ms: img.ms, fallback: img.fallback || undefined, created: now(),
    }, 200, headers)
    : new Response(img.bytes, {
      headers: { ...headers, 'content-type': img.mime, 'content-disposition': `inline; filename="lumen-${img.seed}.${ext(img.mime)}"` },
    });
  if (cache && cacheKey && keep) ctx.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
  return res;
}

export async function handleImagesGenerations(request, env, ctx, url, auth) {
  const p = await readParams(request, url);
  const n = clampInt(p.n, 1, 4, 1);
  await rateLimit(env, 'IMAGE_LIMITER', request, auth, n);
  const base = { ...p, model: findImageModel(env, p.model) ? p.model : defaultImageId(env) };
  const seed0 = p.seed !== undefined ? Number(p.seed) : null;
  const results = await Promise.all(Array.from({ length: n }, (_, i) => generateImage(env, ctx, {
    ...base,
    seed: seed0 !== null && Number.isFinite(seed0) ? seed0 + i : undefined,
  })));
  const asB64 = String(p.response_format || 'url').toLowerCase() === 'b64_json';
  return json({
    created: now(),
    data: results.map((r) => {
      const b64 = toBase64(r.bytes);
      const item = { revised_prompt: r.prompt, seed: r.seed, width: r.width, height: r.height, model: r.model.id };
      return asB64 ? { ...item, b64_json: b64 } : { ...item, url: `data:${r.mime};base64,${b64}` };
    }),
  });
}
