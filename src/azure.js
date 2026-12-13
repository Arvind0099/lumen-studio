// FLUX.2 [pro] on Azure AI Foundry (Black Forest Labs). Billed per image to your Azure account,
// so it has its own daily cap (AZURE_DAILY_LIMIT, default 150) on top of the per-IP rate limit.
import { HttpError, fromBase64 } from './http.js';
import { utcDay, nextUtcMidnight } from './pool.js';

const TIMEOUT_MS = 120 * 1000;
const DEFAULT_DAILY_LIMIT = 150;

// This isolate's best-known count for today: max(KV value, our own successful calls). Together with
// `inFlight` it stops a burst of parallel requests from all reading the same KV value and overshooting
// the cap. (An exact cap across isolates would need a Durable Object; this keeps overshoot small.)
let local = { day: '', used: 0 };
let inFlight = 0;

// Test hook: forget this isolate's counters.
export function _resetAzureState() {
  local = { day: '', used: 0 };
  inFlight = 0;
}

const todayLocal = () => {
  const day = utcDay();
  if (local.day !== day) local = { day, used: 0 };
  return local;
};

export const azureConfigured = (env) => Boolean(String(env.AZURE_FLUX_URL || '').trim() && String(env.AZURE_FLUX_KEY || '').trim());

export function azureDailyLimit(env) {
  const n = Number(env.AZURE_DAILY_LIMIT);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_DAILY_LIMIT;
}

// Lenient read for the status pill: a KV hiccup shows the last known count.
export async function azureUsedToday(env) {
  return readUsed(env).catch(() => todayLocal().used);
}

// Strict read used before spending money: throws if the counter cannot be read (fail closed).
async function readUsed(env) {
  const mine = todayLocal();
  if (!env.POOL_STATE) return mine.used;
  const v = await env.POOL_STATE.get(`azure:${mine.day}`);
  local = { day: mine.day, used: Math.max(mine.used, Number(v) || 0) };
  return local.used;
}

export async function azureStatus(env) {
  if (!azureConfigured(env)) return { enabled: false };
  const limit = azureDailyLimit(env);
  const used = await azureUsedToday(env);
  return { enabled: true, limit, remaining: Math.max(0, limit - used) };
}

function countUse(env, ctx) {
  const mine = todayLocal();
  local = { day: mine.day, used: mine.used + 1 };
  if (!env.POOL_STATE) return;
  const ttl = Math.ceil((nextUtcMidnight() - Date.now()) / 1000) + 3600;
  const write = env.POOL_STATE.put(`azure:${local.day}`, String(local.used), { expirationTtl: ttl })
    .catch((err) => console.warn('azure counter write failed:', err?.message));
  if (ctx?.waitUntil) ctx.waitUntil(write);
}

const quotaUsedUp = () => new HttpError(429, 'Today’s FLUX.2 Pro allowance is used up. It resets at 00:00 UTC — the free models still work.', 'quota_exceeded');

export async function azureFlux(env, ctx, { prompt, width, height, seed }) {
  if (!azureConfigured(env)) throw new HttpError(400, 'FLUX.2 Pro is not configured on this server.', 'unknown_model');
  let used;
  try {
    used = await readUsed(env);
  } catch (err) {
    console.error('azure counter read failed:', err?.message);
    throw new HttpError(503, 'FLUX.2 Pro is unavailable right now — try again shortly.', 'model_busy');
  }
  if (used + inFlight >= azureDailyLimit(env)) throw quotaUsedUp();

  inFlight += 1; // reserve a slot before the paid call
  try {
    const bytes = await callAzure(env, { prompt, width, height, seed });
    countUse(env, ctx);
    return bytes;
  } finally {
    inFlight -= 1;
  }
}

async function callAzure(env, { prompt, width, height, seed }) {
  const body = { prompt, width, height, n: 1, model: 'FLUX.2-pro', output_format: 'jpeg' };
  if (Number.isFinite(seed)) body.seed = seed;
  let res;
  try {
    res = await fetch(env.AZURE_FLUX_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'api-key': env.AZURE_FLUX_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    console.error('Azure FLUX request failed:', String(err?.message || err).slice(0, 200));
    throw new HttpError(503, 'FLUX.2 Pro did not respond. Try again in a few seconds.', 'model_busy');
  }

  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) throw azureError(res.status, data?.error?.message || data?.detail || data?.message || text);

  const b64 = data?.data?.[0]?.b64_json;
  if (typeof b64 !== 'string' || b64.length < 100) throw new HttpError(502, 'FLUX.2 Pro returned no image. Try again.', 'empty_image');
  return { bytes: fromBase64(b64), credits: data?.request_meta?.cost ?? null };
}

function azureError(status, detail) {
  const msg = String(detail || '').slice(0, 220);
  console.error(`Azure FLUX error ${status}:`, msg);
  if (/moderat|content (filter|policy)|safety|nsfw|responsible ai/i.test(msg)) {
    return new HttpError(400, 'The prompt was blocked by the model safety filter. Try rephrasing it.', 'content_blocked');
  }
  if (status === 401 || status === 403) return new HttpError(502, 'FLUX.2 Pro rejected the server key. Check AZURE_FLUX_KEY.', 'upstream_error');
  if (status === 429) return new HttpError(503, 'FLUX.2 Pro is busy right now — try again in a few seconds.', 'model_busy');
  // Upstream text can include resource names or request ids: keep it in the logs, not in responses.
  if (status === 400 || status === 422) return new HttpError(400, 'FLUX.2 Pro rejected these settings. Try another size or rephrase the prompt.', 'invalid_input');
  return new HttpError(502, `FLUX.2 Pro failed (HTTP ${status}). Try again.`, 'upstream_error');
}
